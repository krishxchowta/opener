import { describe, expect, it } from "vitest"
import { collectCandidates, deterministicFounderClaims, mentionsCompanyDomain, rankRecipients, resolveFounder, type EvidencePage } from "../lib/contact-evidence"

const domain = "acme.test"
const official = (content: string): EvidencePage => ({ url: "https://acme.test/team", title: "Acme", content, official: true })
const interview: EvidencePage = { url: "https://techcrunch.com/interview", title: "Interview with Acme", content: "Maya Patel, co-founder of Acme, discussed its pricing.", official: false }
const team = official("Maya Patel — Co-founder of Acme\nJamie Quinn — jamie.quinn@acme.test\nLeah Santos — leah.santos@acme.test\nContact us: hello@acme.test")
const founder = resolveFounder([team, interview], deterministicFounderClaims([team, interview]), "Acme", domain)!

describe("founder and recipient evidence", () => {
  it("cross-checks an official founder against an independent publication", () => {
    expect(founder?.name).toBe("Maya Patel")
    expect(founder?.confidence).toBe("corroborated")
  })

  it("splits a role label joined to the founder name by site markup", () => {
    const pages = [official("Maya PatelCo-founder, CEO")]
    expect(resolveFounder(pages, deterministicFounderClaims(pages), "Acme", domain)?.name).toBe("Maya Patel")
  })

  it("rejects claims with a fabricated quote, a different employer, or no company anchor", () => {
    const pages = [official("Lina Shah, founder of Another Company, advises Acme."), interview]
    const claims = [...deterministicFounderClaims(pages), { name: "Jacob White", page: 0, quote: "Jacob White, founder of Acme" }]
    expect(resolveFounder(pages, claims, "Acme", domain)).toBeNull()
    expect(mentionsCompanyDomain("https://acme.test.example.net/", domain)).toBe(false)
  })

  it("keeps historical third-party mentions from becoming a current founder", () => {
    const oldArticles = [
      { ...interview, content: "Maya Patel, co-founder of Acme, discussed pricing. https://acme.test" },
      { ...interview, url: "https://press.test/interview", content: "Maya Patel — Founder of Acme. https://acme.test" },
    ]
    expect(resolveFounder(oldArticles, deterministicFounderClaims(oldArticles), "Acme", domain)).toBeNull()
  })

  it("does not select someone described as a former founder", () => {
    const departure = official("Maya Patel, former co-founder of Acme, stepped down.")
    const pages = [team, interview, departure]
    const claims = [...deterministicFounderClaims(pages), { name: "Maya Patel", page: 2, quote: departure.content }]
    expect(resolveFounder(pages, claims, "Acme", domain)).toBeNull()
  })

  it("never generates an address from observed naming patterns", () => {
    expect(collectCandidates([team], founder, domain).map(item => item.email)).toEqual(["hello@acme.test"])
  })

  it("prefers an official company inbox to a published catch-all and ignores other domains", () => {
    const candidates = collectCandidates([team, official("Maya Patel — maya.patel@similar.test\nMaya Patel — maya.patel@acme.test")], founder, domain)
    expect(candidates.some(item => item.email.endsWith("@similar.test"))).toBe(false)
    const checked = candidates.map(candidate => ({ candidate, mailbox: candidate.kind === "founder" ? "catch_all" as const : "unknown" as const }))
    expect(rankRecipients(checked)).toMatchObject({ email: "hello@acme.test", kind: "company", verification: "unverified" })
  })

  it("requires publication and positive verification for a verified founder address", () => {
    const oneExample = official("Jamie Quinn — jamie.quinn@acme.test")
    expect(collectCandidates([oneExample], founder, domain)).toEqual([])
    const [published] = collectCandidates([official("Maya Patel — maya.patel@acme.test")], founder, domain)
    expect(rankRecipients([{ candidate: published, mailbox: "unknown" }])?.verification).toBe("unverified")
    expect(rankRecipients([{ candidate: published, mailbox: "valid" }])?.verification).toBe("verified")
    expect(rankRecipients([{ candidate: published, mailbox: "invalid" }])).toBeNull()
  })
})
