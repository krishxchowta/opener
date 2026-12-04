import type { SearchProvenance } from "./research-search"
import { EDITORIAL_PUBLISHERS, registeredSource, ycProfile } from "./research-sources"
import type { ContactSource, FounderCandidate, FounderIdentity, ProfessionalRole, MailboxStatus, Recipient } from "./contact-types"

export type EvidencePage = { url: string; title: string; content: string; official: boolean; publishedAt?: string; retrievedAt?: string; freshness?: "fresh" | "cached" | "stale"; links?: string[]; verifiedAccelerator?: "yc"; founderCards?: string[]; categories?: ("founder" | "contact" | "revenue" | "company")[]; identityAnchors?: string[]; provenance?: SearchProvenance[] }
export type FounderClaim = { name: string; page: number; quote: string }
export type Candidate = { email: string; kind: Recipient["kind"]; origin: "published"; sources: ContactSource[]; official: boolean }

const founderRole = /\b(?:co[ -]?founder|founder|co[ -]?founded|founded)\b/i
const departed = /\b(?:former|previously|stepped down|left the company|departed|resigned|sold (?:the company|his company|her company|[A-Z][\w-]+))\b/i
const namePart = String.raw`\p{Lu}[\p{L}\p{M}'’.-]+`
const namePattern = String.raw`${namePart}(?:[ \t]+${namePart}){1,3}`
const emailPattern = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}/gi
const sharedInboxes = ["partnerships", "partners", "business", "hello", "contact", "info", "hey", "team", "sales", "support", "press", "media"]

function plain(text: string) {
  return text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(?<=\p{Ll})(?=(?:Co[- ]?founder|Founder)\b)/gu, " ")
    .replace(/[*_#]/g, "").replace(/\s+/g, " ").trim()
}

function fold(text: string) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
}

function contains(value: string, word: string) {
  return ` ${fold(value)} `.includes(` ${fold(word)} `)
}

export function normalizedHost(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, "").replace(/\.$/, "").toLowerCase() } catch { return "" }
}

export function mentionsCompanyDomain(content: string, domain: string) {
  return [...content.matchAll(/https?:\/\/[^\s\]\[()"'<>]+/gi)].some(match => {
    try {
      const url = new URL(match[0].replace(/[.,;:!?]+$/, ""))
      return !url.username && !url.password && !url.port && normalizedHost(url.href) === domain
    } catch { return false }
  })
}

const nameOnly = new RegExp(`^${namePattern}$`, "u")
const roleText = String.raw`(?:[Cc]o[ -]?[Ff]ounder|[Ff]ounder|CEO|CTO|COO|[Cc]hief [Ee]xecutive(?: [Oo]fficer)?|[Ee]mployee|[Ii]nvestor|[Aa]dvis[oe]r)`
const nameBefore = new RegExp(`^(${namePattern}?)(?:[ \\t]*[,–—:|/-][ \\t]*|[ \\t]+)(?:(?:is|was|the|a|an|current|former|our) +){0,4}(?:CEO[ &/]+|CTO[ &/]+)?${roleText}\\b`, "u")
const nameAfter = new RegExp(`^(?:[Ff]ounded by |(?:[Cc]o[ -]?)?[Ff]ounders?\\s*[:–—]\\s*)(.+)`, "u")
const foundedByName = new RegExp(`^(${namePattern}) +(?:co[ -]?)?founded\\b`, "u")
const departureName = new RegExp(`^(${namePattern})(?:, [^,]{1,35},)? +(?:has )?(?:stepped down|left the company|departed|resigned)\\b`, "u")

export function companyKey(value: string) {
  return fold(value).replace(/\s+(?:inc|incorporated|ltd|limited|llc|corp|pvt ltd)$/, "")
}

const firstPersonFounder = new RegExp(`^(?:I['’]m|I am) (?<name>${namePattern}?) (?:the |a )?(?:co[ -]?)?founder of `, "u")
const currentAuthor = new RegExp(`^About the author: (?<name>${namePattern}) \\| (?<first>${namePart}) is (?:the |a )?(?:co[ -]?)?founder of `, "u")

function explicitAuthorName(quote: string) {
  const match = currentAuthor.exec(quote)?.groups
  return match && match.name.split(/ +/)[0] === match.first ? match.name : undefined
}

export function deterministicFounderClaims(pages: EvidencePage[]): FounderClaim[] {
  return pages.flatMap((page, index) => page.content.split("\n").flatMap(line => {
    const quote = plain(line)
    if (quote.length < 12 || quote.length > 340) return []
    const direct = (page.official && (firstPersonFounder.exec(quote)?.groups?.name || explicitAuthorName(quote))) || nameBefore.exec(quote)?.[1] || foundedByName.exec(quote)?.[1] || departureName.exec(quote)?.[1]
    if (direct) return [{ name: direct, page: index, quote }]
    const names = nameAfter.exec(quote)?.[1].split(/(?:,?\s+and\s+|,\s+|\s+&\s+)/i) ?? []
    return names.map(value => new RegExp(`^(${namePattern})\\b`, "u").exec(value)?.[1])
      .flatMap(name => name ? [{ name, page: index, quote }] : [])
  }))
}

function roleFor(quote: string, founder: boolean): ProfessionalRole {
  if (departed.test(quote) && (founder || /stepped down|left the company|departed|resigned/i.test(quote))) return "former-founder"
  if (founder && /\b(?:CEO|chief executive)\b/i.test(quote)) return "current-founder-ceo"
  if (founder) return /\bco[ -]?found/i.test(quote) ? "co-founder" : "founder"
  if (/\b(?:CEO|chief executive)\b/i.test(quote)) return "non-founder-ceo"
  if (/\binvestor\b/i.test(quote)) return "investor"
  if (/\badvis[oe]r\b/i.test(quote)) return "advisor"
  return "employee"
}

type Assertion = { source: ContactSource; role: ProfessionalRole; primary: boolean; anchored: boolean; current: boolean; publisher: string; trustworthy: boolean }

export function analyzeFounderEvidence(pages: EvidencePage[], claims: FounderClaim[], company: string, domain: string) {
  const assertions = new Map<string, { name: string; items: Assertion[] }>()
  const lines = pages.map(page => new Set(page.content.split("\n").map(plain)))
  for (const claim of claims) {
    const page = pages[claim.page]
    const name = claim.name.trim()
    const quote = plain(claim.quote)
    if (!page || !nameOnly.test(name) || /\b(?:company|founder|team|read|meet|ceo)\b/i.test(name)) continue
    // The quoted text must occur on the retrieved page and link the role to this individual.
    const match = quote.indexOf(name)
    if (match < 0 || quote.length > 340 || !lines[claim.page].has(quote)) continue
    const directlyParsed = deterministicFounderClaims([{ ...page, content: quote }]).some(person => fold(person.name) === fold(name))
    const nearbyRole = quote.slice(match + name.length).match(/^\s*,?\s+(?:is|was|serves as)\s+(?:the |a )?(?:co[ -]?)?founder\b/i)
    if (!directlyParsed && !nearbyRole) continue
    const namedEmployer = /\b(?:[Ff]ounders?|CEO) (?:of|at) ([\p{Lu}\d][\p{L}\p{M}\d&'’-]*(?: +[\p{Lu}\d][\p{L}\p{M}\d&'’-]*){0,3})/u.exec(quote)?.[1]
    if (namedEmployer && companyKey(namedEmployer) !== companyKey(company) && companyKey(namedEmployer) !== companyKey(domain)) continue
    const host = normalizedHost(page.url)
    if (!host || (ycProfile(page.url) && page.verifiedAccelerator !== "yc")) continue
    const sourceInfo = registeredSource(page.url)
    const primary = page.official && host === domain || Boolean(page.verifiedAccelerator)
    const anchored = primary || page.identityAnchors?.includes(domain) || mentionsCompanyDomain(page.content, domain) || page.links?.some(url => normalizedHost(url) === domain) === true
    if (!primary && (!contains(quote, company) && !contains(page.title, company) || !anchored && !namedEmployer)) continue
    const otherCompanyLinks = page.links?.length && !anchored
    if (otherCompanyLinks && sourceInfo?.category === "accelerator") continue
    const permanentBio = primary && explicitAuthorName(quote) === name
    const selfIdentification = primary && firstPersonFounder.exec(quote)?.groups?.name === name
    const founderLinked = founderRole.test(quote) && (permanentBio || selfIdentification || foundedByName.test(quote) || nameAfter.test(quote) ||
      /^[\s,–—:|/-]*(?:(?:is|was|the|a|an|current|former|our|serves as) +){0,4}(?:(?:CEO|CTO)[ &/]+)?(?:co[ -]?)?founder\b/i
        .test(quote.slice(match + name.length)))
    if (page.verifiedAccelerator && !page.founderCards?.some(line => plain(line) === quote)) continue
    const role = roleFor(quote, founderLinked)
    const date = Date.parse(page.publishedAt ?? "")
    const recent = Number.isFinite(date) && Date.now() - date >= 0 && Date.now() - date < 730 * 86_400_000
    const historical = /\b(?:was (?:a |the )?(?:co[ -]?)?founder|previously|before the acquisition)\b/i.test(quote)
    const current = !historical && (!Number.isFinite(date) || recent || permanentBio) && role !== "former-founder" && page.freshness !== "stale" &&
      (primary && (permanentBio || selfIdentification || role === "current-founder-ceo" || /\b(?:co[ -]?)?founder\b/i.test(quote) &&
        (Boolean(page.verifiedAccelerator) || /\/(?:about|team|company|leadership)(?:\/|$)/i.test(new URL(page.url).pathname) || !page.publishedAt)) ||
        recent && /\b(?:is|serves|current|leads)\b/i.test(quote))
    const recognizedEditorial = sourceInfo?.reliability === "editorial" || EDITORIAL_PUBLISHERS.has(host)
    const publisher = sourceInfo?.domain || host
    const source = { url: page.url, title: page.title, quote, retrievedAt: page.retrievedAt, publishedAt: page.publishedAt, role }
    const key = fold(name)
    const entry = assertions.get(key) ?? { name, items: [] }
    if (!entry.items.some(item => item.source.url === source.url && item.source.quote === source.quote)) {
      entry.items.push({ source, role, primary, anchored, current, publisher,
        trustworthy: primary || recognizedEditorial && sourceInfo?.access !== "disabled" })
    }
    assertions.set(key, entry)
  }
  const results = [...assertions.values()].map(({ name, items }) => {
    const positive = items.filter(item => ["founder", "co-founder", "current-founder-ceo"].includes(item.role))
    const negative = items.filter(item => item.role === "former-founder" && item.anchored && item.trustworthy)
    const verifiedPrimary = positive.some(item => item.primary)
    const publishers = new Set<string>()
    const quotes = new Set<string>()
    for (const item of positive.filter(item => item.trustworthy)) {
      const key = fold(item.source.quote)
      if (!quotes.has(key)) publishers.add(item.publisher)
      quotes.add(key)
    }
    const corroborated = publishers.size > 1 && positive.some(item => item.anchored && item.trustworthy)
    const classification = verifiedPrimary ? "confirmed" : corroborated ? "corroborated" : "unconfirmed"
    const current = positive.some(item => item.current && item.trustworthy) && !negative.length
    const role = negative.length ? "former-founder" : positive.find(item => item.role === "current-founder-ceo" && item.current && item.trustworthy)?.role
      ?? positive.find(item => item.role === "co-founder")?.role ?? positive[0]?.role ?? items[0].role
    const ordered = [...negative, ...items.filter(item => !negative.includes(item)).sort((a, b) => Number(b.primary) - Number(a.primary))]
    const sources = ordered.slice(0, 6).map(item => item.source)
    const candidate: FounderCandidate = { name, role, current, classification, conflict: positive.length > 0 && negative.length > 0, sources }
    const identity: FounderIdentity | null = !current || classification === "unconfirmed" ? null : {
      name, role: role === "current-founder-ceo" ? (positive.some(item => /\bco[ -]?found/i.test(item.source.quote)) ? "Co-founder and CEO" : "Founder and CEO")
        : role === "co-founder" ? "Co-founder" : "Founder",
      confidence: corroborated ? "corroborated" : "official",
      classification, sources, retrievedAt: positive.filter(item => item.current && item.trustworthy)
        .map(item => item.source.retrievedAt).filter((date): date is string => Boolean(date)).sort().at(-1),
    }
    return { candidate, identity, rank: (role === "current-founder-ceo" ? 10 : 0) + (verifiedPrimary ? 5 : 0) + Number(corroborated) }
  }).sort((a, b) => b.rank - a.rank || a.candidate.name.localeCompare(b.candidate.name))
  return {
    ranked: results.flatMap(item => item.identity ? [item.identity] : []),
    candidates: results.slice(0, 20).map(item => item.candidate),
  }
}

export function rankFounders(pages: EvidencePage[], claims: FounderClaim[], company: string, domain: string) {
  return analyzeFounderEvidence(pages, claims, company, domain).ranked
}

export function resolveFounder(pages: EvidencePage[], claims: FounderClaim[], company: string, domain: string): FounderIdentity | null {
  return rankFounders(pages, claims, company, domain)[0] ?? null
}

function emailNames(name: string) {
  const parts = fold(name).split(" ").map(part => part.replace(/[^a-z]/g, "")).filter(Boolean)
  const first = parts[0]
  const last = parts.at(-1)
  if (!first || !last || parts.length < 2) return {}
  return {
    first, last, firstDotLast: `${first}.${last}`, firstUnderscoreLast: `${first}_${last}`,
    firstLast: first + last, initialLast: first[0] + last, firstLastInitial: first + last[0],
  }
}

export function collectCandidates(pages: EvidencePage[], founder: FounderIdentity | null, domain: string) {
  const candidates = new Map<string, Candidate>()
  const founderLocals = new Set(Object.values(emailNames(founder?.name ?? "")))
  for (const page of pages) {
    for (const line of page.content.split("\n")) {
      const quote = line.trim().slice(0, 420)
      for (const match of quote.matchAll(emailPattern)) {
        const email = match[0].toLowerCase()
        const [local, emailDomain] = email.split("@")
        if (emailDomain !== domain || !local || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) continue
        const source = { url: page.url, title: page.title, quote }
        const nearby = quote.slice(Math.max(0, match.index - 115), match.index + email.length + 70)
        const explicitAcceleratorContact = Boolean(page.verifiedAccelerator && founder &&
          founderLocals.has(local) && contains(nearby, founder.name) && !sharedInboxes.includes(local))
        const company = page.official && sharedInboxes.includes(local)
        const named = founder && contains(nearby, founder.name) && !departed.test(nearby) && (founderLocals.has(local) || explicitAcceleratorContact || page.official && founderRole.test(nearby))
        if (company || named) {
          const kind = company ? "company" : "founder"
          const existing = candidates.get(email)
          if (existing) {
            if (!existing.sources.some(item => item.url === source.url)) existing.sources.push(source)
            existing.official ||= page.official || explicitAcceleratorContact
          } else {
            candidates.set(email, { email, kind, origin: "published", sources: [source], official: page.official || explicitAcceleratorContact })
          }
        }
      }
    }
  }
  return [...candidates.values()].sort((a, b) => candidatePriority(b) - candidatePriority(a))
}

function candidatePriority(candidate: Candidate) {
  if (candidate.kind === "company") return 20 - sharedInboxes.indexOf(candidate.email.split("@")[0])
  return candidate.official ? 50 : 40
}

export function rankRecipients(candidates: { candidate: Candidate; mailbox: MailboxStatus }[]): Recipient | null {
  const ranked = candidates.flatMap(({ candidate, mailbox }) => {
    if (mailbox === "invalid") return []
    const { official, ...profile } = candidate
    const company = candidate.kind === "company"
    const independentlyPublished = new Set(candidate.sources.map(source => normalizedHost(source.url))).size > 1
    if (!official && !independentlyPublished) return []
    const verifiedOwnership = official || independentlyPublished
    const verification: Recipient["verification"] = mailbox === "catch_all" ? "catch_all"
      : mailbox === "valid" && verifiedOwnership ? "verified" : "unverified"
    const score = company ? 45 + (mailbox === "valid" ? 5 : 0)
      : mailbox === "valid" ? 100 : mailbox === "catch_all" ? 40 : 75
    return [{ recipient: { ...profile, verification, mailboxChecked: mailbox === "valid" }, score }]
  })
  ranked.sort((a, b) => b.score - a.score)
  return ranked[0]?.recipient ?? null
}
