import type { EvidenceStamp } from "./types"

export type FounderClassification = "confirmed" | "corroborated" | "unconfirmed" | "unresolved"
export type ProfessionalRole = "founder" | "co-founder" | "current-founder-ceo" | "former-founder" |
  "non-founder-ceo" | "employee" | "investor" | "advisor"
export type ContactSource = { url: string; title: string; quote: string; retrievedAt?: string; publishedAt?: string; role?: ProfessionalRole }
export type FounderCandidate = {
  name: string
  role: ProfessionalRole
  classification: Exclude<FounderClassification, "unresolved">
  current: boolean
  conflict: boolean
  sources: ContactSource[]
}
export type SourceDecision = {
  source: string
  reason: string
  external: boolean
  cached: boolean
  outcome: "completed" | "skipped" | "unavailable" | "failed"
  estimatedInr: number | null
}
export type FounderResearch = {
  domain: string
  classification: FounderClassification
  candidates: FounderCandidate[]
  affiliations: { source: string; url: string; retrievedAt?: string; quote?: string; verification?: "company-reported" | "verified-profile" }[]
  profiles: string[]
  decisions: SourceDecision[]
}
export type MailboxStatus = "valid" | "invalid" | "catch_all" | "unknown"
export type ContactPolicy = "standard" | "enhanced" | "direct-email"
export type MailboxVerdict = {
  provider: "hunter"
  status: MailboxStatus
  providerStatus: string
  checkedAt: string
  expiresAt: string
  catchAll: boolean | null
}

export type FounderIdentity = {
  name: string
  role?: string
  confidence: "corroborated" | "official"
  classification?: "confirmed" | "corroborated"
  retrievedAt?: string
  sources: ContactSource[]
}

export type Recipient = {
  email: string
  kind: "founder" | "company"
  origin: "published" | "inferred"
  verification: "verified" | "probable" | "catch_all" | "unverified"
  sources: ContactSource[]
  mailboxChecked: boolean
}

export type ContactDiscovery = EvidenceStamp & {
  founder: FounderIdentity | null
  founderResearch?: FounderResearch
  recipient: Recipient | null
  companyFallback?: Recipient | null
  verificationToken?: string
  hunterResult?: MailboxStatus
  mailbox?: MailboxVerdict
}
