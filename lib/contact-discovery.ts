import { mergeEvidencePages, planResearchSearch, readLegacyFounderEvidence, readSharedSearchEvidence, searchIdentity, searchResearchEvidence } from "./research-search"
import { Resolver } from "node:dns/promises"
import { BoundedTtlCache } from "./cache"
import { readCompanyContact, ResearchCache } from "./research-store"
import { analyzeFounderEvidence, collectCandidates, companyKey, deterministicFounderClaims, mentionsCompanyDomain, normalizedHost, rankRecipients, type EvidencePage } from "./contact-evidence"
import type { ContactDiscovery, ContactPolicy, FounderIdentity, FounderResearch, SourceDecision } from "./contact-types"
import { isBusinessContactPath, officialResearchLinkScore, readOfficialContactPage, readYcContactProfile } from "./extraction"
import { extractFounderClaims } from "./inference"
import type { ResearchState, SourcePage } from "./types"
import { canonicalUrl } from "./url-security"
import { findPublishedFounderEmail, HunterPrivacyRestriction } from "./hunter-finder"
import { issueHunterGrant } from "./hunter"
import { freshMailbox, readMailboxVerdict, verifyHunterMailbox } from "./mailbox"
import { BudgetError, inStage } from "./usage"
import { researchSourceDisabled, routeFounderSources, ycProfile } from "./research-sources"

const contactCache = new ResearchCache<ContactDiscovery & { alternatives: FounderIdentity[] }>("contact", 120, 12 * 60 * 60_000)
const mxCache = new BoundedTtlCache<boolean>(300, 60 * 60_000)

async function hasMailRouting(domain: string, signal: AbortSignal) {
  const cached = mxCache.get(domain)
  if (cached !== undefined) return cached
  const resolver = new Resolver({ timeout: 1700, tries: 1 })
  const cancel = () => resolver.cancel()
  if (signal.aborted) return false
  signal.addEventListener("abort", cancel, { once: true })
  try {
    const records = await resolver.resolveMx(domain)
    const valid = records.some(record => record.exchange && record.exchange !== ".")
    mxCache.set(domain, valid)
    return valid
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENODATA" || code === "ENOTFOUND") mxCache.set(domain, false)
    return false
  } finally { signal.removeEventListener("abort", cancel) }
}

export async function attachVerification(contact: ContactDiscovery, workflow: string | undefined, signal: AbortSignal, onDispatch?: () => void): Promise<ContactDiscovery> {
  if (!contact.recipient) return contact
  const email = contact.recipient.email
  const key = process.env.HUNTER_CREDIT_INR?.trim() ? process.env.HUNTER_API_KEY : undefined
  const mailbox = await readMailboxVerdict(email).catch(() => undefined)
  const checked = workflow && key && contact.recipient.kind === "founder" && !freshMailbox(mailbox) && !signal.aborted
    ? await inStage("email", () => verifyHunterMailbox(email, key, { workflow, signal, onDispatch })).catch(() => undefined)
    : undefined
  const verdict = checked?.verdict ?? mailbox
  return { ...contact, mailbox: verdict ?? contact.mailbox, hunterResult: undefined, verificationToken: issueHunterGrant(email, key) }
}

export async function discoverRecipient(options: {
  homepage: string; contactLinks: string[]; company: string; pages: SourcePage[]
  signal: AbortSignal; provider: "aicredits" | "ollama"
  policy?: ContactPolicy
  prioritizeFounderEmail?: boolean
  workflow?: string
  onEvidence?: (pages: EvidencePage[]) => void
  onStage?: (stage: "founder" | "email", state: ResearchState, message?: string) => void
}): Promise<ContactDiscovery> {
  const { homepage, provider } = options
  const policy = options.policy ?? "standard"
  const verificationWorkflow = policy === "direct-email" ? options.workflow : undefined
  const domain = normalizedHost(homepage)
  if (!domain || !/^[a-z][a-z\d.-]+\.[a-z]{2,}$/.test(domain)) return { founder: null, recipient: null }
  const cacheKey = `${homepage}:${provider}:${policy}${options.prioritizeFounderEmail ? ":founder-first" : ""}:identity-v4`
  const company = searchIdentity(options.company) || domain
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(29_000)])
  const decisions: SourceDecision[] = []
  let incomplete = false
  let budgetMessage: string | undefined
  const flagFailure = (error: unknown) => {
    incomplete = true
    if (error instanceof BudgetError) budgetMessage = error.message
  }
  let pages: EvidencePage[] = options.pages.filter(page => normalizedHost(page.url) === domain).map(page => ({ ...page, official: true }))
  const analyze = () => analyzeFounderEvidence(pages, deterministicFounderClaims(pages), company, domain)
  pages = mergeEvidencePages([...pages, ...await readSharedSearchEvidence(domain)])
  let analysis = analyze()
  const failedRefresh = (founder: FounderIdentity) => analysis.candidates.some(candidate =>
    companyKey(candidate.name) === companyKey(founder.name) && candidate.role === "former-founder")
  const staticDecision = (source: string, reason: string, cached = false): SourceDecision =>
    ({ source, reason, cached, external: false, outcome: "skipped", estimatedInr: 0 })
  const persisted = await readCompanyContact(homepage).catch(() => undefined)
  const cached = await contactCache.getEntry(cacheKey)
  const matchesProfile = (page: { companyName?: string; links: string[] }) => {
    const profileName = companyKey(page.companyName ?? "")
    if (!profileName || normalizedHost(page.links[0] ?? "") !== domain) return false
    return profileName === companyKey(company) || pages.some(source => source.official &&
      source.content.split("\n").some(line => {
        const name = /\b(?:formerly known as|previously known as)\s+([^.,;()]{2,85})/i.exec(line)?.[1]
        return name && companyKey(name) === profileName
      }))
  }
  const reuseProfileEvidence = async (research?: FounderResearch) => {
    const affinity = research?.affiliations.find(item => item.source === "yc" && ycProfile(item.url))
    if (!affinity) return
    const shared = await readYcContactProfile(affinity.url, signal, undefined, true).catch(() => undefined)
    if (shared && matchesProfile(shared.page)) pages = mergeEvidencePages([...pages, { ...shared.page, official: false,
      verifiedAccelerator: "yc", retrievedAt: shared.retrievedAt }])
  }
  const cacheFounder = cached?.value.founder
  const preferred = analysis.ranked[0]
  const cacheAgrees = !preferred || cacheFounder && companyKey(preferred.name) === companyKey(cacheFounder.name) &&
    analysis.candidates.filter(item => item.current).every(item => cached?.value.founderResearch?.candidates.some(candidate => companyKey(candidate.name) === companyKey(item.name)))
  const cachedConflict = cacheFounder && (failedRefresh(cacheFounder) || persisted?.founderResearch?.candidates.some(candidate =>
    companyKey(candidate.name) === companyKey(cacheFounder.name) && candidate.role === "former-founder"))
  if (cached && cacheAgrees && !cachedConflict) {
    const { alternatives: _alternatives, ...contact } = cached.value
    const reusedResearch = contact.founderResearch && { ...contact.founderResearch,
      decisions: [staticDecision("founder-cache", "Reused a current contact result; directory research skipped", true)] }
    await reuseProfileEvidence(contact.founderResearch)
    options.onEvidence?.(pages)
    options.onStage?.("founder", contact.founder ? "cached" : "unavailable")
    let dispatched = false
    const result = await attachVerification({ ...contact, founderResearch: reusedResearch, freshness: "cached", retrievedAt: contact.retrievedAt ?? cached.storedAt }, verificationWorkflow, options.signal, () => {
      dispatched = true
      options.onStage?.("email", "processing")
    })
    options.onStage?.("email", dispatched ? freshMailbox(result.mailbox) ? "completed" : "partial" : contact.recipient ? "cached" : "unavailable")
    return result
  }
  const prior = persisted?.founder
  const priorAge = Date.now() - Date.parse(prior?.retrievedAt ?? persisted?.retrievedAt ?? "")
  const canReuse = Boolean(prior && priorAge >= 0 && priorAge < 7 * 86_400_000 &&
    (persisted.founderResearch?.domain === domain || prior.sources.some(source => normalizedHost(source.url) === domain)) &&
    !persisted.conflicts?.some(conflict => conflict.kind === "founder") && !failedRefresh(prior) &&
    !persisted.founderResearch?.candidates.some(candidate => companyKey(candidate.name) === companyKey(prior.name) && candidate.role === "former-founder"))
  let founder = preferred ?? (canReuse ? prior ?? null : null)
  let founderReused = !preferred && Boolean(founder)
  if (founderReused) {
    decisions.push(staticDecision("company-evidence", "Reused a recent stored founder; directory research skipped", true))
    options.onStage?.("founder", "cached")
    await reuseProfileEvidence(persisted?.founderResearch)
  } else if (!founder) options.onStage?.("founder", "processing", "Checking existing founder evidence")
  const alreadyRead = new Set(pages.map(page => canonicalUrl(new URL(page.url))))
  const firstRecipient = rankRecipients(collectCandidates(pages, founder, domain).map(candidate => ({ candidate, mailbox: "unknown" })))
  const savedRecipient = (founderReused || canReuse && founder?.name === prior?.name) &&
    persisted?.recipient?.kind === "founder" && persisted.recipient.origin === "published" ? persisted.recipient : null
  const officialUrls = (links: string[]) => [...new Set(links)].flatMap(link => {
    try {
      const url = new URL(link)
      const key = canonicalUrl(url)
      const score = officialResearchLinkScore(url.pathname)
      if (url.origin !== new URL(homepage).origin || alreadyRead.has(key) || !score) return []
      return [{ key, score: founder && isBusinessContactPath(url.pathname) ? 5 : score }]
    } catch { return [] }
  }).sort((a, b) => b.score - a.score)
  const needsOfficial = !founder || !savedRecipient && (!firstRecipient || (policy === "direct-email" || options.prioritizeFounderEmail) && firstRecipient.kind !== "founder")
  const mxPromise = hasMailRouting(domain, signal)
  let officialReadFailed = false
  if (needsOfficial) {
    let links = [...options.contactLinks, ...pages.filter(page => page.official).flatMap(page => page.links ?? [])]
    for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
      const next = officialUrls(links)[0]
      if (!next) break
      alreadyRead.add(next.key)
      const decision = staticDecision(next.key, "Linked official company evidence")
      decisions.push(decision)
      try {
        const page = await readOfficialContactPage(new URL(next.key), signal)
        Object.assign(decision, { external: !page.cacheHit, cached: page.cacheHit, outcome: "completed" })
        pages = mergeEvidencePages([...pages, { ...page, official: true }])
        links = [...links, ...page.links]
        const found = analyze().ranked[0]
        if (found && !founder) founder = found
        if (founder) {
          const contact = rankRecipients(collectCandidates(pages, founder, domain).map(candidate => ({ candidate, mailbox: "unknown" })))
          if (contact?.kind === "founder" || contact && policy === "standard" && !options.prioritizeFounderEmail) break
        }
      } catch { officialReadFailed = true; decision.outcome = "failed" }
    }
  }
  analysis = analyze()
  if (analysis.ranked[0] && (!founderReused || pages.some(page => page.official && analysis.ranked[0].sources.some(source => source.url === page.url))) || founder && failedRefresh(founder)) {
    founder = analysis.ranked[0] ?? null
    founderReused = false
  }

  const route = routeFounderSources(pages.filter(page => page.official), domain)
  const choice = route.choices[0]
  const readProfile = async (url: string, reason: string) => {
    const decision = staticDecision("yc", reason)
    decisions.push(decision)
    try {
      const result = await readYcContactProfile(url, signal, () => {
        decision.external = true
        options.onStage?.("founder", "processing", "Checking accelerator profile")
      })
      if (result) decision.cached = result.cached
      const page = result?.page
      if (page && matchesProfile(page)) {
        pages = mergeEvidencePages([...pages, { ...page, official: false, verifiedAccelerator: "yc", retrievedAt: result.retrievedAt }])
        decision.outcome = "completed"
      } else decision.outcome = "unavailable"
    } catch (error) {
      decision.outcome = "failed"
      flagFailure(error)
    }
  }
  if (!founder && choice?.profile && !signal.aborted) {
    await readProfile(choice.profile, choice.reason)
    analysis = analyze()
    founder = analysis.ranked[0] ?? null
  }
  if (!founder && !signal.aborted) {
    const legacy = staticDecision("previous-search", "Check previously collected founder search evidence")
    const previous = await readLegacyFounderEvidence(company, domain)
    if (previous.length) {
      legacy.cached = true
      legacy.outcome = "completed"
      decisions.push(legacy)
      pages = mergeEvidencePages([...pages, ...previous.filter(page => !ycProfile(page.url))])
      analysis = analyze()
      founder = analysis.ranked[0] ?? null
    }
  }
  if (!founder && !signal.aborted) {
    const target = choice?.source
    const decision = staticDecision(target?.id ?? "public-publications", choice?.reason ?? "No specific affiliation; check public interviews and profiles")
    decisions.push(decision)
    const ycLookup = target?.id === "yc"
    const peers = route.choices.flatMap(({ source }) => source.domain && source.reliability === "editorial" ? [source.domain] : [])
    const domains = target?.domain && target.reliability === "editorial" && !ycLookup ? [...new Set([target.domain, ...peers, "techcrunch.com", "reuters.com"])].slice(0, 3) : []
    const plan = planResearchSearch("founder", company, domain, { includeDomains: domains, ycLookup })
    let external = await inStage("founder", () => searchResearchEvidence(plan, signal, { allowPaid: true, decision,
      onRequest: () => options.onStage?.("founder", "processing", "Checking public sources") }))
      .catch(error => { decision.outcome = error instanceof BudgetError ? "skipped" : "failed"; flagFailure(error); return [] })
    const profiles = external.map(page => ycProfile(page.url)).filter((value): value is string => Boolean(value))
    const linked = profiles.find(url => url !== choice?.profile)
    if (linked && !researchSourceDisabled("yc")) await readProfile(linked, "Official profile returned by bounded founder search")
    external = external.filter(page => !ycProfile(page.url))
    pages = mergeEvidencePages([...pages, ...external])
    analysis = analyze()
    founder = analysis.ranked[0] ?? null
  }
  const ambiguous = pages.map(page => {
    const excerpts = (page.official || mentionsCompanyDomain(page.content, domain)) ? page.content.split("\n").filter(line =>
      line.length <= 340 &&
      /[\p{Lu}][\p{L}'’-]+ [\p{Lu}][\p{L}'’-]+,? (?:is|was|serves as) (?:the |a )?(?:co[ -]?)?founder\b/u.test(line) &&
      !deterministicFounderClaims([{ ...page, content: line }]).length
    ) : []
    return { ...page, content: [...new Set(excerpts)].slice(0, 4).join("\n") }
  })
  if (!founder && ambiguous.some(page => page.content) && policy !== "standard" && !signal.aborted) {
    try {
      options.onStage?.("founder", "processing", "Resolving founder identity")
      const extra = await inStage("founder", () => extractFounderClaims(company, domain, ambiguous, provider, AbortSignal.any([signal, AbortSignal.timeout(8000)])))
      analysis = analyzeFounderEvidence(pages, [...deterministicFounderClaims(pages), ...extra], company, domain)
      founder = analysis.ranked[0] ?? null
    } catch (error) { flagFailure(error) }
  }
  if (founder && !decisions.some(decision => decision.outcome === "skipped" && decision.cached)) {
    decisions.push(staticDecision("further-founder-search", "Sufficient founder evidence established"))
  }
  const stamp = new Date().toISOString()
  const research = (): FounderResearch => ({
    domain, classification: founder?.classification ?? (founder ? founder.confidence === "official" ? "confirmed" : "corroborated"
      : analysis.candidates.some(candidate => ["founder", "co-founder", "current-founder-ceo", "former-founder"].includes(candidate.role)) ? "unconfirmed" : "unresolved"),
    candidates: analysis.candidates.length ? analysis.candidates : founderReused ? persisted?.founderResearch?.candidates ?? [] : [],
    affiliations: [...new Map([
      ...(founderReused ? persisted?.founderResearch?.affiliations ?? [] : []),
      ...route.choices.flatMap(({ affiliation }) => affiliation && affiliation.url ? [affiliation] : []),
      ...pages.flatMap(page => page.verifiedAccelerator ? [{ source: page.verifiedAccelerator, url: page.url,
        retrievedAt: page.retrievedAt, verification: "verified-profile" as const }] : []),
    ].map(item => [`${item.source}:${item.url}`, item])).values()].slice(0, 8),
    profiles: [...new Set([...pages.filter(page => page.verifiedAccelerator).flatMap(page =>
      (page.links ?? []).filter(url => normalizedHost(url) !== domain)), ...(founderReused ? persisted?.founderResearch?.profiles ?? [] : [])])].slice(0, 32),
    decisions,
  })
  const contact = () => ({ founder, founderResearch: research(), freshness: founderReused ? "cached" as const : "fresh" as const,
    retrievedAt: founderReused ? founder?.retrievedAt ?? persisted?.retrievedAt : stamp })
  const founderIncomplete = incomplete || !founder && officialReadFailed
  if (!founderReused) options.onStage?.("founder", founder ? "completed" : budgetMessage ? "skipped" : incomplete ? "failed" : "unavailable", budgetMessage)
  incomplete = false
  budgetMessage = undefined
  options.onStage?.("email", "processing")
  if (!await mxPromise) {
    options.onEvidence?.(pages)
    options.onStage?.("email", "unavailable")
    return { ...contact(), recipient: null }
  }
  const originalFounder = founder
  let candidates = collectCandidates(pages, founder, domain)
  let hunterRestricted = false
  let initialRecipient = rankRecipients(candidates.map(candidate => ({ candidate, mailbox: "unknown" })))
  if (founder && initialRecipient?.kind !== "founder" && !savedRecipient &&
      (policy === "direct-email" || options.prioritizeFounderEmail) && !signal.aborted) {
    const hit = await inStage("email", () => findPublishedFounderEmail(founder.name, domain, signal,
      () => options.onStage?.("email", "processing", "Checking Hunter for a published work address")))
      .catch(error => { hunterRestricted = error instanceof HunterPrivacyRestriction; flagFailure(error); return null })
    for (const link of hit?.links ?? []) {
      try {
        const url = new URL(link)
        if (url.origin !== new URL(homepage).origin || signal.aborted) continue
        const key = canonicalUrl(url)
        let page = pages.find(evidence => evidence.official && canonicalUrl(new URL(evidence.url)) === key)
        if (!page) page = { ...await readOfficialContactPage(url, signal), official: true }
        const supported = collectCandidates([page], founder, domain).filter(candidate =>
          candidate.kind === "founder" && candidate.email === hit?.email)
        if (!supported.length) continue
        pages = mergeEvidencePages([...pages, page])
        candidates = collectCandidates(pages, founder, domain)
        initialRecipient = rankRecipients(candidates.map(candidate => ({ candidate, mailbox: "unknown" })))
        break
      } catch { /* Continue with the next public source or existing contact fallback. */ }
    }
  }
  if (!hunterRestricted && initialRecipient?.kind !== "founder" && !savedRecipient && !signal.aborted) {
    const pay = Boolean(options.prioritizeFounderEmail) || policy === "direct-email" && Boolean(founder) || policy === "enhanced" && !initialRecipient
    const plan = planResearchSearch("contact", company, domain, { founder: founder?.name, companyInbox: !initialRecipient })
    const more = await inStage("email", () => searchResearchEvidence(plan, signal, { allowPaid: pay }))
      .catch(error => { flagFailure(error); return [] })
    pages = mergeEvidencePages([...pages, ...more])
    analysis = analyze()
    if (!founder || failedRefresh(founder)) {
      founder = analysis.ranked[0] ?? null
      founderReused = false
    }
    candidates = collectCandidates(pages, founder, domain)
  }
  options.onEvidence?.(pages)
  const discoveredRecipient = rankRecipients(candidates.map(candidate => ({ candidate, mailbox: "unknown" })))
  const recipient = discoveredRecipient?.kind === "founder" ? discoveredRecipient : savedRecipient && founder?.name === originalFounder?.name ? savedRecipient : discoveredRecipient
  const companyFallback = rankRecipients(candidates.filter(candidate => candidate.kind === "company").map(candidate => ({ candidate, mailbox: "unknown" })))
  const result: ContactDiscovery = { ...contact(), recipient, companyFallback }
  if (founder !== originalFounder) options.onStage?.("founder", founder ? "completed" : "unavailable")
  let dispatched = false
  const verified = await attachVerification(result, verificationWorkflow, signal, () => { dispatched = true })
  if (dispatched && !freshMailbox(verified.mailbox)) incomplete = true
  options.onStage?.("email", recipient ? incomplete ? "partial" : "completed" : incomplete ? budgetMessage ? "skipped" : "failed" : policy === "standard" && !options.prioritizeFounderEmail ? "skipped" : "unavailable", budgetMessage)
  if (!signal.aborted && !founderIncomplete && !incomplete) await contactCache.set(cacheKey, { ...result, alternatives: analysis.ranked.slice(1) },
    founder ? undefined : 10 * 60_000)
  return verified
}
