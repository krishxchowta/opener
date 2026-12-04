import { expect, it } from "vitest"
import { preserveContactEvidence, preserveRevenueEvidence } from "../lib/evidence-preservation"
import type { ContactDiscovery } from "../lib/contact-types"
import type { RevenueResult } from "../lib/revenue"

const proof = { url: "https://example.com/about", title: "About", quote: "Maya Patel, co-founder" }
const prior: ContactDiscovery = {
  founder: { name: "Maya Patel", confidence: "corroborated", sources: [proof] },
  recipient: { email: "maya@example.com", kind: "founder", origin: "published", verification: "unverified", sources: [proof], mailboxChecked: false },
  retrievedAt: "2026-12-01T00:00:00.000Z",
}

it("retains sourced contact evidence after a failed refresh and records conflicting founder evidence", () => {
  expect(preserveContactEvidence(prior, { founder: null, recipient: null })).toMatchObject({
    founder: prior.founder, recipient: prior.recipient, retrievedAt: prior.retrievedAt, freshness: "stale",
  })
  const incoming: ContactDiscovery = { founder: { name: "Alex Benton", confidence: "official", sources: [{ ...proof, quote: "Alex Benton, co-founder" }] }, recipient: null }
  expect(preserveContactEvidence(prior, incoming)).toMatchObject({
    founder: prior.founder, conflicts: [{ kind: "founder", previous: prior.founder, incoming: incoming.founder }],
  })
})

it("preserves an official disclosure over an unavailable lookup and records same-period contradictions", () => {
  const prior: RevenueResult = {
    qualification: "within", retrievedAt: "2026-12-01T00:00:00.000Z",
    evidence: { ...proof, quote: "Monthly revenue is $25,000.", amount: 25000, currency: "USD", period: "monthly",
      metric: "total", basis: "company disclosure", monthlyUsd: 25000, reportedAt: "2026-11-30" },
  }
  expect(preserveRevenueEvidence(prior, { qualification: "insufficient", evidence: null })).toMatchObject({
    qualification: "within", evidence: prior.evidence, freshness: "stale",
  })
  const contradictory = { ...prior.evidence!, amount: 80000, monthlyUsd: 80000, quote: "Monthly revenue is $80,000." }
  expect(preserveRevenueEvidence(prior, { qualification: "above", evidence: contradictory })).toMatchObject({
    qualification: "within", evidence: prior.evidence, conflicts: [{ kind: "revenue", incoming: contradictory }],
  })
})
