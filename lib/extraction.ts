import { trustMrrProfile } from "./trustmrr"
import { ycProfile, registeredSource } from "./research-sources"
import * as cheerio from "cheerio"
import { createHash } from "node:crypto"
import { ResearchCache } from "./research-store"
import { selectExcerpt } from "./excerpts"
import { assertPublicUrl, canonicalUrl, fetchPublicPage, normalizeSubmittedUrl, UnsafeUrlError } from "./url-security"
import { firecrawlScrapeOptions, reportPdfPageLimit, requestFirecrawl } from "./firecrawl"
import type { ExtractionProvider, SourcePage } from "./types"

const pageCache = new ResearchCache<RawPage>("page", 350, 6 * 60 * 60_000)
const MAX_HTML_BYTES = 2_500_000
const MAX_CONTENT_CHARS = 18_000
const PAGE_KEYWORDS = ["pricing", "product", "about", "team", "contact", "features", "integrations", "changelog", "updates", "customers", "solutions"]

type RawPage = { url: string; title: string; content: string; links: string[]; companyName?: string; founderCards?: string[]; favicon?: string; publishedAt?: string; provider: ExtractionProvider; extractionCost: number | null }

function cleanText(text: string) {
  return text.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()
}

function nearbyEvidence($: cheerio.CheerioAPI, pattern: RegExp, accept: (text: string) => boolean) {
  const excerpts: string[] = []
  $("h2,h3,h4,p,span,dt,strong,small").each((_, element) => {
    const text = cleanText($(element).text())
    if (text.length > 90 || !pattern.test(text)) return
    let parent = $(element).parent()
    for (let depth = 0; depth < 3 && parent.length; depth++, parent = parent.parent()) {
      const block = cleanText(parent.find("*").filter((_, node) => $(node).children().length === 0).map((_, node) => cleanText($(node).text())).get().filter(Boolean).join(" "))
      if (block.length > 280) break
      if (!accept(block)) continue
      excerpts.push(block)
      break
    }
  })
  return [...new Set(excerpts)].slice(0, 18)
}

function leadershipEvidence($: cheerio.CheerioAPI) {
  return nearbyEvidence($, /\b(?:co[- ]?founder|founder)\b/i, block =>
    /\p{Lu}[\p{L}'’.-]+\s+\p{Lu}[\p{L}'’.-]+(?:\s+(?:CEO|CTO|CPO|COO)\s*&)?\s+[,—–]*\s*(?:co[- ]?founder|founder)\b/iu.test(block))
}

function authorEvidence($: cheerio.CheerioAPI) {
  return $("em, h2, h3, h4, strong").filter((_, el) => /^about the author$/i.test(cleanText($(el).text())))
    .toArray().slice(0, 4).flatMap(el => {
      const box = $(el).parent()
      const name = cleanText(box.find("strong span, [itemprop='name']").first().text() || box.find("strong").first().text())
      const bio = cleanText(box.find("p").first().text()).match(/^.{8,240}?[.!?](?=\s|$)/)?.[0]
      return name && name.length <= 80 && bio ? [`About the author: ${name} | ${bio}`] : []
    })
}

export function isBusinessContactPath(path: string) {
  return /^\/(?:contact(?:-us)?|support|customer-support|help(?:\/contact)?|partners(?:hips)?|affiliate(?:s)?|press)\/?$/i.test(path)
}

function visibleEmailText($: cheerio.CheerioAPI) {
  // Some sites encode the visible email text for their browser-side presentation.
  $(".__cf_email__[data-cfemail]").each((_, element) => {
    const encoded = $(element).attr("data-cfemail") ?? ""
    if (!/^(?:[\da-f]{2}){4,255}$/i.test(encoded)) return
    const bytes = Buffer.from(encoded, "hex")
    const decoded = Buffer.from(bytes.subarray(1).map(value => value ^ bytes[0])).toString("utf8")
    if (/^[^@\s<>]+@[^@\s<>]+\.[a-z]{2,}$/i.test(decoded)) $(element).text(decoded)
  })
}

export function officialResearchLinkScore(path: string) {
  if (/^\/(?:about(?:-us)?|team|company|our-story|leadership|founders?)(?:\/[\w-]+)?\/?$/i.test(path)) return 4
  if (/^\/(?:blog\/)?[^/]*(?:founder|our-story|journey|bootstrapp|company-announcement)[^/]*\/?$/i.test(path)) return 3
  if (isBusinessContactPath(path) || /^\/(?:blog|news|authors?|impressum)\/?$/i.test(path)) return 2
  if (/^\/(?:blog|news|authors?)\/[\w-]+\/?$/i.test(path)) return 1
  return 0
}

function financialEvidence($: cheerio.CheerioAPI) {
  return nearbyEvidence($, /\b(?:ARR|MRR|monthly(?: recurring)? revenue|annual(?: recurring)? revenue|30[- ]day revenue|revenue (?:in |over )?(?:the )?last 30 days)\b/i, block =>
    (block.match(/[$€£₹]\s*\d/g) ?? []).length === 1)
}

function contentHash(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 16)
}

function resolveSiteIcon(value: unknown, page: URL) {
  if (typeof value !== "string" || !value.trim()) return undefined
  try {
    const icon = new URL(value, page)
    if (icon.protocol === page.protocol && icon.origin === page.origin && !icon.username && !icon.password) return icon.href
  } catch {
    return undefined
  }
}

function parkedPage(title: string) {
  return /^(?:domain parked|parked domain|domain for sale|website coming soon|this domain is for sale|buy this domain|[\w.-]+\.[a-z]{2,} is for sale)\b/i.test(title.trim())
}

async function fetchWithSafeRedirects(initial: URL, signal: AbortSignal, stayOnCompany = false) {
  let current = initial
  for (let redirect = 0; redirect <= 4; redirect += 1) {
    const response = await fetchPublicPage(current, signal)
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location")
      if (!location) throw new Error("The website returned an invalid redirect.")
      const destination = new URL(location, current)
      if (stayOnCompany && (destination.hostname.replace(/^www\./, "") !== initial.hostname.replace(/^www\./, "") || !["http:", "https:"].includes(destination.protocol) || destination.username || destination.password)) {
        throw new Error("The contact page redirected outside the company site.")
      }
      current = destination
      continue
    }
    if (response.status === 404 || response.status === 410) throw new UnsafeUrlError("That page does not exist. Try the company homepage.")
    if (!response.ok) throw new Error(`The website returned HTTP ${response.status}.`)
    const contentType = response.headers.get("content-type") || ""
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
      throw new UnsafeUrlError("That link is not a company web page.")
    }
    const declaredLength = Number(response.headers.get("content-length") || 0)
    if (declaredLength > MAX_HTML_BYTES) throw new Error("The page is too large to research safely.")
    const reader = response.body?.getReader()
    if (!reader) throw new Error("The page returned no HTML.")
    const decoder = new TextDecoder()
    let html = ""
    let size = 0
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.byteLength
        if (size > MAX_HTML_BYTES) throw new Error("The page is too large to research safely.")
        html += decoder.decode(chunk.value, { stream: true })
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
    return { html: html + decoder.decode(), finalUrl: current }
  }
  throw new Error("The website redirected too many times.")
}

export async function readOfficialContactPage(url: URL, signal: AbortSignal) {
  const key = `official-contact-v3:${canonicalUrl(url)}`
  const cached = await pageCache.getEntry(key)
  if (cached && new URL(cached.value.url).origin === url.origin) return { ...cached.value, retrievedAt: cached.storedAt, cacheHit: true }
  const { html, finalUrl } = await fetchWithSafeRedirects(url, AbortSignal.any([signal, AbortSignal.timeout(4500)]), true)
  const $ = cheerio.load(html)
  const title = cleanText($("title").first().text()) || finalUrl.hostname
  $("script,style,template,noscript,iframe,[hidden],[aria-hidden='true']").remove()
  const mailLinks = $("a[href^='mailto:']").toArray().slice(0, 30).flatMap(element => {
    const href = $(element).attr("href")
    if (!href) return []
    try {
      const label = cleanText($(element).text()).slice(0, 100)
      const address = decodeURIComponent(href.slice(7).split("?")[0])
      return [`${label} — ${address}`]
    } catch { return [] }
  })
  const body = $("h1,h2,h3,p,li,address,dd,td").toArray().map(element => cleanText($(element).text())).filter(Boolean)
  visibleEmailText($)
  const contactBlocks = $("a, div, span").toArray().flatMap(element => {
    const block = $(element).contents().toArray().map(node => cleanText($(node).text())).filter(Boolean).join(" ")
    if (block.length > 280 || !/(?:@|\bfounder\b)/i.test(block)) return []
    return [block]
  })
  const parsed = parseHtml(html, finalUrl)
  const page = { ...parsed, title, content: [...new Set([...mailLinks, ...authorEvidence($), ...leadershipEvidence($), ...contactBlocks, ...parsed.content.split("\n"), ...body])].join("\n").slice(0, MAX_CONTENT_CHARS) }
  if (new URL(page.url).origin !== url.origin) throw new Error("Contact page left the company site.")
  if (page.content.length >= 120) await pageCache.set(key, page)
  return { ...page, retrievedAt: new Date().toISOString(), cacheHit: false }
}

// Read only a known public profile, never a guessed slug or a login page.
export async function readYcContactProfile(url: string, signal: AbortSignal, onDispatch?: () => void, cacheOnly = false) {
  const profile = ycProfile(url)
  if (!profile) return undefined
  const key = `founder-profile-v1:${profile}`
  const cached = await pageCache.getEntry(key)
  if (cached) return { page: cached.value, cached: true, retrievedAt: cached.storedAt }
  if (cacheOnly) return undefined
  onDispatch?.()
  const { html, finalUrl } = await fetchWithSafeRedirects(new URL(profile), AbortSignal.any([signal, AbortSignal.timeout(4500)]), true)
  if (ycProfile(finalUrl.href) !== profile) return undefined
  const page = extractYcContactProfile(html, finalUrl)
  if (!page) return undefined
  await pageCache.set(key, page)
  return { page, cached: false, retrievedAt: new Date().toISOString() }
}

export function extractYcContactProfile(html: string, url: URL) {
  const $ = cheerio.load(html)
  $("script,style,template,noscript,iframe,[hidden],[aria-hidden='true']").remove()
  const name = cleanText(($('meta[property="og:title"]').attr("content") ?? "").split(":")[0].replace(/\s*\|.*$/, ""))
  const profileNav = $("main nav, section nav, nav").filter((_index, element) =>
    $(element).find("a").toArray().some(link => $(link).attr("href") === url.pathname && cleanText($(link).text()) === "Company")).first()
  const site = profileNav.parent().find('a[target="_blank"][href^="http"]').toArray().flatMap(link => {
    try {
      const outbound = new URL($(link).attr("href") ?? "")
      return ["https:", "http:"].includes(outbound.protocol) && !outbound.username && !outbound.password && !outbound.port &&
        cleanText($(link).text()).includes(outbound.hostname) ? [outbound.href] : []
    } catch { return [] }
  })[0]
  if (!name || !site) return undefined
  const founderHeading = $("main *, section *, div").filter((_index, element) =>
    $(element).children().length === 0 && /^(?:Active )?Founders$/.test(cleanText($(element).text()))).first()
  const cards = founderHeading.next().find('a[href^="/founders/"]').toArray()
  const founders = [...new Set(cards.flatMap(link => {
    const person = cleanText($(link).text())
    const role = $(link).parent().children().toArray().map(child => cleanText($(child).text()))
      .find(value => /^(?:(?:Co[- ]?)?Founder|Former (?:Co[- ]?)?Founder)(?:\s*[/,·&-].{1,45})?$/i.test(value))
    return person && role ? [`${person} — ${role}`] : []
  }))]
  const profileLinks = founderHeading.next().find("a").toArray().flatMap(link => {
    const href = $(link).attr("href")
    if (!href) return []
    try {
      const target = new URL(href, url)
      return target.protocol === "https:" && (registeredSource(target.href)?.category === "professional" ||
        target.origin === url.origin && target.pathname.startsWith("/founders/")) ? [target.href] : []
    } catch { return [] }
  })
  const raw = parseHtml(html, url)
  const page = { ...raw, companyName: name, founderCards: founders, links: [site, ...new Set(profileLinks)].slice(0, 32),
    content: [...founders, raw.content].join("\n").slice(0, MAX_CONTENT_CHARS) }
  return page
}

function parseHtml(html: string, pageUrl: URL): RawPage {
  const $ = cheerio.load(html)
  const title = cleanText($("title").first().text()).slice(0, 350) || pageUrl.hostname
  const metaDescription = cleanText($("meta[name='description'],meta[property='og:description']").first().attr("content") || "")
  let companyName = cleanText($("meta[property='og:site_name']").attr("content") || "").slice(0, 120) || undefined
  const publishedAt = $("meta[property='article:published_time'],meta[itemprop='datePublished']").first().attr("content")?.slice(0, 100)
  const structured: string[] = []
  const mail = $("a[href^='mailto:']").toArray().slice(0, 25).flatMap(element => {
    try {
      const label = cleanText($(element).text()).slice(0, 100)
      return [`${label} — ${decodeURIComponent(($(element).attr("href") ?? "").slice(7).split("?")[0])}`]
    } catch { return [] }
  })
  for (const element of $("script[type='application/ld+json']").toArray().slice(0, 8)) {
    try {
      const raw = $(element).text()
      if (raw.length > 50_000) continue
      const payload = JSON.parse(raw)
      const nodes = Array.isArray(payload) ? payload : [payload, ...(Array.isArray(payload?.["@graph"]) ? payload["@graph"] : [])]
      for (const node of nodes.slice(0, 20)) {
        if (!node || !/Organization|Corporation|LocalBusiness|SoftwareApplication|Product/.test(String(node["@type"]))) continue
        const name = typeof node.name === "string" ? cleanText(node.name).slice(0, 120) : ""
        const organization = /Organization|Corporation|LocalBusiness/.test(String(node["@type"]))
        if (organization && name) companyName ??= name
        if (typeof node.description === "string") structured.push(cleanText(node.description).slice(0, 500))
        const founders = [node.founder, node.founders].flat().filter(Boolean).slice(0, 6)
        if (organization) for (const founder of founders) {
          if (typeof founder.name === "string" && founder.name.length <= 90) structured.push(`${cleanText(founder.name)} — Founder of ${name || pageUrl.hostname}`)
        }
      }
    } catch { /* Malformed structured metadata must not block HTML extraction. */ }
  }
  const favicon = $("link[rel~='icon'], link[rel='apple-touch-icon']").toArray()
    .map(element => resolveSiteIcon($(element).attr("href"), pageUrl))
    .find(Boolean)
  const links = $("a[href]").map((_, element) => {
    try { return new URL($(element).attr("href") || "", pageUrl).toString() } catch { return null }
  }).get().filter(Boolean)

  $("script,style,noscript,svg,canvas,iframe,form,nav,footer,[role='navigation'],[aria-hidden='true']").remove()
  visibleEmailText($)
  const displayedAddresses = $(".__cf_email__[data-cfemail]").map((_, element) => $(element).text()).get().filter(value => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(value))
  const leadership = /\/(?:about|team|company)(?:\/|$)/i.test(pageUrl.pathname) ? leadershipEvidence($) : []
  const financial = /\/(?:metrics|open|transparency|revenue)\/?$/i.test(pageUrl.pathname) ? financialEvidence($) : []
  const root = $("main,article,[role='main']").first().length ? $("main,article,[role='main']").first() : $("body")
  const blocks = root.find("h1,h2,h3,p,li,dt,dd,blockquote,th,td").map((_, element) => cleanText($(element).text())).get()
  const deduped: string[] = []
  const seen = new Set<string>()
  for (const block of [metaDescription, ...structured, ...authorEvidence($), ...leadership, ...financial, ...mail, ...displayedAddresses, ...blocks]) {
    if (block.length < 18 && !displayedAddresses.includes(block)) continue
    const fingerprint = block.toLowerCase().replace(/\W/g, "").slice(0, 180)
    if (seen.has(fingerprint)) continue
    seen.add(fingerprint)
    deduped.push(block)
  }
  return { url: canonicalUrl(pageUrl), title, companyName, publishedAt, content: deduped.join("\n").slice(0, MAX_CONTENT_CHARS), links, favicon, provider: "direct", extractionCost: 0 }
}

async function directExtract(url: URL, signal: AbortSignal, sameCompany = false) {
  const { html, finalUrl } = await fetchWithSafeRedirects(url, AbortSignal.any([signal, AbortSignal.timeout(sameCompany ? 4500 : 12_000)]), sameCompany)
  return parseHtml(html, finalUrl)
}

async function firecrawlExtract(url: URL, signal: AbortSignal, timeoutMs = 20_000, pdf = false, onDispatch?: () => void): Promise<RawPage> {
  await assertPublicUrl(url)
  const { payload, credits } = await requestFirecrawl<{
    success?: boolean
    error?: string
    data?: { markdown?: string; links?: string[]; metadata?: { title?: string; sourceURL?: string; url?: string; favicon?: string; statusCode?: number; ogSiteName?: string; publishedTime?: string; numPages?: number }; scrape_id?: string }
    creditsUsed?: number
  }>({
    onDispatch, operation: pdf ? "revenue_pdf" : "scrape", ceiling: pdf ? reportPdfPageLimit : 1,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    body: firecrawlScrapeOptions(url.href, timeoutMs, pdf),
    tariff: data => pdf
      ? Number.isInteger(data.data?.metadata?.numPages) && data.data!.metadata!.numPages! > 0 ? data.data!.metadata!.numPages : undefined
      : 1,
  })
  if (!payload?.success || !payload.data?.markdown || (payload.data.metadata?.statusCode ?? 200) >= 400) throw new Error("Firecrawl could not retrieve the page.")
  const resolvedUrl = new URL(payload.data.metadata?.url || payload.data.metadata?.sourceURL || url)
  await assertPublicUrl(resolvedUrl)
  return {
    url: canonicalUrl(resolvedUrl),
    title: cleanText(payload.data.metadata?.title || resolvedUrl.hostname).slice(0, 350),
    companyName: payload.data.metadata?.ogSiteName?.slice(0, 120),
    publishedAt: payload.data.metadata?.publishedTime?.slice(0, 100),
    content: (pdf ? payload.data.markdown.split("\n").map(line => cleanText(line)).filter(Boolean).join("\n") : cleanText(payload.data.markdown)).slice(0, MAX_CONTENT_CHARS),
    links: payload.data.links || [],
    favicon: resolveSiteIcon(payload.data.metadata?.favicon, resolvedUrl),
    provider: "firecrawl",
    extractionCost: credits,
  }
}

function rankLinks(home: URL, links: string[]) {
  const unique = new Map<string, { url: URL; score: number }>()
  for (const href of links) {
    let url: URL
    try { url = new URL(href, home) } catch { continue }
    if (url.origin !== home.origin || !["http:", "https:"].includes(url.protocol)) continue
    url.hash = ""
    if (/\.(pdf|jpg|jpeg|png|gif|svg|zip|xml)$/i.test(url.pathname)) continue
    const normalized = canonicalUrl(url)
    if (normalized === canonicalUrl(home)) continue
    const path = `${url.pathname} ${url.search}`.toLowerCase()
    let score = 0
    PAGE_KEYWORDS.forEach((keyword, index) => { if (path.includes(keyword)) score += 20 - index })
    score -= Math.max(0, url.pathname.split("/").filter(Boolean).length - 2) * 3
    if (!unique.has(normalized) || unique.get(normalized)!.score < score) unique.set(normalized, { url, score })
  }
  return [...unique.values()].filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 8).map(item => item.url)
}

function toSource(raw: RawPage, index: number, cacheHit: boolean, homepageFavicon?: string): SourcePage {
  const url = new URL(raw.url)
  const excerpt = selectExcerpt(raw.content)
  return {
    id: `source-${contentHash(raw.url)}`,
    index,
    url: raw.url,
    title: raw.title,
    favicon: raw.favicon || resolveSiteIcon(homepageFavicon, url) || `${url.origin}/favicon.ico`,
    excerpt,
    content: raw.content,
    links: raw.links.filter(link => {
      if (registeredSource(link)) return true
      try {
        const target = new URL(link)
        return target.origin === url.origin && (/^\/(?:metrics|open|transparency|revenue)\/?$/i.test(target.pathname) || isRevenuePdf(target))
      } catch { return false }
    }).slice(0, 32),
    provider: raw.provider,
    cacheHit,
    publishedAt: raw.publishedAt,
  }
}

async function extractCached(url: URL, signal: AbortSignal, options: {
  beforePaid?: () => Promise<void>; onRead?: () => void; directOnly?: boolean
} = {}) {
  signal.throwIfAborted()
  const key = canonicalUrl(url)
  const prior = await pageCache.getEntry(key, 2 * 86_400_000)
  if (prior && !prior.stale) return { raw: prior.value, cacheHit: true, stale: false, retrievedAt: prior.storedAt }
  const fallback = () => prior && { raw: prior.value, cacheHit: true, stale: true, retrievedAt: prior.storedAt }
  options.onRead?.()
  let raw: RawPage | undefined
  try {
    raw = await directExtract(url, signal, options.directOnly)
    if (parkedPage(raw.title)) throw new UnsafeUrlError("That domain appears parked. Paste the company’s active website.")
  } catch (error) {
    if (error instanceof UnsafeUrlError) throw error
    signal.throwIfAborted()
    if (options.directOnly || !process.env.FIRECRAWL_API_KEY) {
      const previous = fallback()
      if (previous) return previous
      throw error
    }
  }
  if (!options.directOnly && process.env.FIRECRAWL_API_KEY && (!raw || raw.content.length < 480)) {
    const rendered = await (async () => {
      await options.beforePaid?.()
      return firecrawlExtract(url, signal, 10_000)
    })().catch(error => {
      if (prior && !signal.aborted && (!raw || raw.content.length < 480)) return undefined
      if (!raw || raw.content.length < 120) throw error
      return undefined
    })
    if (rendered && (!raw || rendered.content.length > raw.content.length)) raw = { ...rendered, links: [...new Set([...rendered.links, ...(raw?.links ?? [])])] }
  }
  if (!raw || raw.content.length < 480) {
    signal.throwIfAborted()
    const previous = fallback()
    if (previous) return previous
  }
  if (!raw) throw new Error("The website could not be read.")
  if (raw.content.length >= 120) await pageCache.set(key, raw)
  return { raw, cacheHit: false, stale: false, retrievedAt: new Date().toISOString() }
}

export async function researchWebsite(input: string, signal: AbortSignal, onSource?: (source: SourcePage) => void,
  options: { beforePaid?: () => Promise<void>; onRead?: () => void } = {}) {
  const home = normalizeSubmittedUrl(input)
  const homePage = await extractCached(home, signal, options)
  const discovery = homePage.raw
  const homepage = new URL(discovery.url)
  const ranked = rankLinks(homepage, discovery.links)
  const priority = [/pricing|product|features/i, /about|team|company/i, /contact/i]
  const picked = priority.map(pattern => ranked.find(url => pattern.test(url.pathname))).filter((url): url is URL => Boolean(url))
  const urls = [...new Map([...picked, ...ranked].map(url => [url.href, url])).values()].slice(0, 4)
  const pages: SourcePage[] = []
  let extractionCost = 0
  let failedPages = 0
  const contentSeen = new Set<string>()
  const retrievedLinks = new Set(discovery.links)

  function add({ raw, cacheHit, stale, retrievedAt }: typeof homePage) {
    if (!cacheHit) extractionCost += raw.extractionCost || 0
    if (new URL(raw.url).origin !== homepage.origin || raw.content.length < 120) return
    const fingerprint = contentHash(raw.content.replace(/\W/g, "").toLowerCase().slice(0, 5000))
    if (contentSeen.has(fingerprint)) return
    contentSeen.add(fingerprint)
    raw.links.forEach(link => retrievedLinks.add(link))
    const page: SourcePage = { ...toSource(raw, pages.length + 1, cacheHit, discovery.favicon), retrievedAt,
      freshness: stale ? "stale" : cacheHit ? "cached" : "fresh" }
    pages.push(page)
    onSource?.(page)
  }
  add(homePage)
  for (let offset = 0; offset < urls.length; offset += 2) {
    const batch = await Promise.all(urls.slice(offset, offset + 2).map(async url => {
      try { return await extractCached(url, signal, options) } catch { signal.throwIfAborted(); return null }
    }))
    for (const fetched of batch) {
      if (fetched) add(fetched)
      else failedPages++
    }
  }
  if (!pages.length) throw new Error("We could not retrieve enough reliable information from this website.")
  const contactLinks = [...retrievedLinks].flatMap(href => {
    try {
      const url = new URL(href)
      return url.origin === homepage.origin && officialResearchLinkScore(url.pathname) > 0
        ? [canonicalUrl(url)] : []
    } catch { return [] }
  })
  const revenueLinks = discovery.links.flatMap(href => {
    const profile = trustMrrProfile(href)
    if (profile) return [profile]
    try {
      const url = new URL(href)
      return url.origin === homepage.origin && (/^\/(metrics|open|transparency|revenue)\/?$/i.test(url.pathname) || isRevenuePdf(url))
        ? [canonicalUrl(url)] : []
    } catch { return [] }
  }).sort((a, b) => Number(b.endsWith("/metrics")) - Number(a.endsWith("/metrics")))
  return { pages, extractionCost, failedPages, companyName: discovery.companyName, normalizedUrl: canonicalUrl(home), homepage: homepage.origin,
    contactLinks: [...new Set(contactLinks)], revenueLinks: [...new Set(revenueLinks)] }
}

export async function readRevenuePage(url: string, signal: AbortSignal, onRead?: () => void): Promise<SourcePage> {
  const parsed = new URL(url)
  if (isRevenuePdf(parsed)) {
    const key = `revenue-pdf:${canonicalUrl(parsed)}`
    const cached = await pageCache.getEntry(key)
    const raw = cached?.value ?? await firecrawlExtract(parsed, signal, 10_000, true, onRead)
    if (parsed.origin !== new URL(raw.url).origin) throw new Error("Revenue document left the company website.")
    if (!cached && raw.content.length >= 120) await pageCache.set(key, raw)
    return { ...toSource(raw, 0, Boolean(cached)), retrievedAt: cached?.storedAt ?? new Date().toISOString(), freshness: cached ? "cached" : "fresh" }
  }
  const { raw, cacheHit, stale, retrievedAt } = await extractCached(parsed, signal, { directOnly: true, onRead })
  if (new URL(url).origin !== new URL(raw.url).origin) throw new Error("Revenue dashboard left the company website.")
  return { ...toSource(raw, 0, cacheHit), retrievedAt, freshness: stale ? "stale" : cacheHit ? "cached" : "fresh" }
}

export function isRevenuePdf(url: URL) {
  return /\.pdf$/i.test(url.pathname) && /annual[-_ ]?report|financial|revenue|earnings|investor[-_ ]?report/i.test(url.pathname)
}

export { rankLinks, cleanText, parseHtml }
