export type ResearchTrait = "bootstrap" | "india" | "developer" | "startup" | "limited"
type Category = "accelerator" | "directory" | "bootstrap" | "india" | "professional"
type EvidenceKind = "founder" | "role" | "affiliation" | "positioning" | "contact" | "revenue"

export type ResearchSource = {
  id: string
  url: string | null
  domain: string | null
  category: Category
  evidence: readonly EvidenceKind[]
  traits: readonly ResearchTrait[]
  access: "public-profile" | "indexed-public-pages" | "public-link-only" | "disabled"
  restriction: string
  reliability: "primary" | "editorial" | "self-reported" | "directory"
  paidSearch: boolean
}

function source(id: string, url: string | null, category: Category, traits: ResearchTrait[],
  reliability: ResearchSource["reliability"], access: ResearchSource["access"], restriction: string,
  evidence: EvidenceKind[] = ["founder", "role", "positioning"]): ResearchSource {
  return { id, url, domain: url ? sourceHost(url) : null, category, evidence, traits, reliability,
    access, restriction, paidSearch: access === "indexed-public-pages" || access === "public-profile" }
}

export function sourceHost(url: string) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "") } catch { return "" }
}

const indexed = "indexed-public-pages"
const publicOnly = "public-link-only"
const portfolio = ["founder", "role", "affiliation", "positioning", "contact"] as const
const accelerator = (id: string, url: string, traits: ResearchTrait[] = [], access: ResearchSource["access"] = indexed, restriction = "Public portfolio entries only") =>
  source(id, url, "accelerator", traits, "primary", access, restriction, [...portfolio])

export const RESEARCH_SOURCES: readonly ResearchSource[] = [
  accelerator("yc", "https://www.ycombinator.com/companies", [], "public-profile"),
  accelerator("techstars", "https://www.techstars.com/portfolio"),
  accelerator("500-global", "https://500.co/"),
  accelerator("antler", "https://www.antler.co/"),
  accelerator("entrepreneur-first", "https://www.joinef.com/"),
  accelerator("seedcamp", "https://seedcamp.com/"),
  accelerator("startup-india", "https://www.startupindia.gov.in/", ["india"], "disabled", "Directory access can require registration"),
  accelerator("nsrcel", "https://nsrcel.org/", ["india"]),
  accelerator("sine", "https://sineiitb.org/", ["india"], "disabled", "Official domain confirmed via IIT Bombay; public profiles not verified"),
  source("crunchbase", "https://www.crunchbase.com/", "directory", ["startup", "limited"], "directory", indexed, "Public index only; subscription and blocking may apply"),
  source("wellfound", "https://wellfound.com/", "directory", ["startup"], "directory", indexed, "Public company pages only; account-gated pages excluded"),
  source("dealroom", "https://dealroom.co/", "directory", ["startup"], "directory", indexed, "Public index only; premium data excluded"),
  source("tracxn", "https://tracxn.com/", "directory", ["startup"], "directory", indexed, "Public profiles only; premium data excluded"),
  source("f6s", "https://www.f6s.com/", "directory", ["startup"], "directory", indexed, "Public profiles only; no sign-in"),
  source("product-hunt", "https://www.producthunt.com/", "directory", ["developer", "startup"], "self-reported", indexed, "Maker status does not prove founding"),
  source("betalist", "https://betalist.com/", "directory", ["startup"], "self-reported", indexed, "Launch listings are self-reported"),
  source("indie-hackers", "https://www.indiehackers.com/", "bootstrap", ["bootstrap"], "self-reported", indexed, "Public index only; crawler access can be blocked", ["founder", "positioning", "revenue"]),
  source("starter-story", "https://www.starterstory.com/", "bootstrap", ["bootstrap"], "editorial", indexed, "Public interviews only; paid articles excluded", ["founder", "role", "revenue"]),
  source("getlatka", "https://getlatka.com/", "bootstrap", ["bootstrap"], "editorial", indexed, "Public interviews only; separate reported amounts from estimates", ["founder", "role", "revenue"]),
  source("trustmrr", "https://trustmrr.com/", "bootstrap", ["bootstrap"], "directory", publicOnly, "Public reference links only in Opener; provider terms restrict founder targeting", ["revenue"]),
  source("acquire", "https://acquire.com/", "bootstrap", ["bootstrap"], "self-reported", indexed, "Public articles only; private marketplace listings excluded", ["founder", "positioning", "revenue"]),
  source("microconf", "https://microconf.com/", "bootstrap", ["bootstrap"], "editorial", indexed, "Public speaker biographies and interviews"),
  source("yourstory", "https://yourstory.com/", "india", ["india"], "editorial", indexed, "Public articles only", ["founder", "role", "revenue"]),
  source("inc42", "https://inc42.com/", "india", ["india"], "editorial", indexed, "Public articles only; premium articles excluded", ["founder", "role", "revenue"]),
  source("entrackr", "https://entrackr.com/", "india", ["india"], "editorial", indexed, "Public articles only", ["founder", "role", "revenue"]),
  source("et-startups", "https://economictimes.indiatimes.com/tech/startups", "india", ["india"], "editorial", indexed, "Startup articles only; subscriber content excluded", ["founder", "role", "revenue"]),
  source("nasscom", "https://nasscom.in/", "india", ["india"], "directory", "disabled", "Public directory access not verified"),
  source("linkedin", "https://www.linkedin.com/", "professional", ["limited"], "self-reported", publicOnly, "Login-gated profiles excluded; public evidence only"),
  source("github", "https://github.com/", "professional", ["developer"], "self-reported", indexed, "Public organization and profile pages only; repository ownership does not prove founding"),
  source("x", "https://x.com/", "professional", ["limited"], "self-reported", "disabled", "Anonymous content access not verified"),
  source("medium", "https://medium.com/", "professional", ["limited"], "self-reported", indexed, "Public articles only"),
  source("substack", "https://substack.com/", "professional", ["limited"], "self-reported", indexed, "Public articles only"),
  source("founder-site", null, "professional", [], "self-reported", publicOnly, "Only a positively attributed public URL"),
  source("interview", null, "professional", ["limited"], "editorial", publicOnly, "Use public articles already retrieved"),
  source("speaker-bio", null, "professional", ["limited"], "editorial", publicOnly, "Use public conference biographies already retrieved"),
  source("podcast", null, "professional", ["limited"], "editorial", publicOnly, "Use public show notes and transcripts already retrieved"),
]

const affiliations: Record<string, RegExp> = {
  yc: /\b(?:Y Combinator|YC\s+[WS]\d{2})\b/i, techstars: /\bTechstars\b/i,
  "500-global": /\b500 (?:Global|Startups)\b/i, antler: /\bAntler\b/i,
  "entrepreneur-first": /\bEntrepreneurs? First\b/i, seedcamp: /\bSeedcamp\b/i,
  nsrcel: /\bNSRCEL\b/i,
}

export function registeredSource(url: string, registry = RESEARCH_SOURCES) {
  const host = sourceHost(url)
  return registry.find(source => source.domain && (host === source.domain || host.endsWith(`.${source.domain}`)))
}

export function ycProfile(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
      sourceHost(value) === "ycombinator.com" && /^\/companies\/[a-z\d-]+\/?$/i.test(url.pathname)) {
      return `https://www.ycombinator.com${url.pathname.replace(/\/$/, "")}`
    }
  } catch { /* Ignore unrelated links. */ }
}

export function researchSourceDisabled(id: string) {
  return process.env.OPENER_DISABLED_RESEARCH_SOURCES?.split(",").some(value => value.trim() === id) ?? false
}

export function routeFounderSources(pages: { content: string; links?: string[]; url?: string; retrievedAt?: string }[], domain: string, registry = RESEARCH_SOURCES) {
  const text = pages.flatMap(page => page.content.split("\n")).slice(0, 1000)
  const links = [...new Set(pages.flatMap(page => page.links ?? []))]
  const traits = new Set<ResearchTrait>(["limited"])
  if (/\.in$/.test(domain) || text.some(line => /\b(?:based in India|headquartered in India|Bengaluru|Bangalore|Mumbai|Hyderabad|New Delhi|Chennai|Pune)\b/i.test(line))) traits.add("india")
  if (text.some(line => /\b(?:bootstrapped|self-funded|independently funded)\b/i.test(line))) traits.add("bootstrap")
  if (text.some(line => /\b(?:for developers|developer tools|SDKs?|API documentation|open.source)\b/i.test(line))) traits.add("developer")
  if (text.some(line => /\b(?:venture.backed|seed funding|series [A-C] round|startup)\b/i.test(line))) traits.add("startup")
  const choices = registry.flatMap(source => {
    if (!source.paidSearch || researchSourceDisabled(source.id)) return []
    const profile = source.id === "yc" ? links.map(ycProfile).find(Boolean) : undefined
    const pattern = affiliations[source.id]
    const declaration = pattern && pages.flatMap(page => page.content.split("\n").slice(0, 1000).map(line => ({ page, line }))).find(({ line }) =>
      line.length <= 340 && pattern.test(line) &&
      /\b(?:backed|funded|portfolio|accelerator|alum|cohort|batch|invested|YC\s+[WS]\d{2})/i.test(line))
    const affiliation = declaration && { source: source.id, url: declaration.page.url ?? "", quote: declaration.line.trim(),
      retrievedAt: declaration.page.retrievedAt, verification: "company-reported" as const }
    const trait = source.traits.find(value => traits.has(value) && value !== "limited")
    if (!profile && !affiliation && !trait) return []
    return [{ source, profile, affiliation, reason: profile ? "official profile link" : affiliation ? "official website affiliation signal" : `${trait} company signal`,
      priority: profile ? 100 : affiliation ? 90 : (source.reliability === "editorial" ? 15 : 10) + (trait === "startup" ? 0 : 10) }]
  }).sort((a, b) => b.priority - a.priority)
  return { choices, traits: [...traits] }
}

export const EDITORIAL_PUBLISHERS = new Set(["techcrunch.com", "forbes.com", "reuters.com", "sifted.eu", "venturebeat.com", "tech.eu", "ft.com", "businesswire.com", "prnewswire.com", "firstround.com", "sequoiacap.com", "accel.com"])
