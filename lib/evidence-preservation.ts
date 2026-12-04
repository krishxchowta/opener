import { findRevenueConflicts, revenueObservationKey } from "./revenue-evidence"
import { companyKey, normalizedHost } from "./contact-evidence"
import type { ContactDiscovery, ContactSource, FounderIdentity, Recipient } from "./contact-types"
import type { RevenueResult } from "./revenue"
import { trustMrrProfile } from "./trustmrr"
import type { EvidenceConflict } from "./types"

const recipientRank = (item: Recipient | null | undefined) => (item?.sources.length ?? 0) + (item?.kind === "founder" ? 10 : 0)

function keepConflicts(prior: EvidenceConflict[] = [], incoming: EvidenceConflict[] = []) {
  const evidence = [...prior]
  for (const item of incoming) {
    if (!evidence.some(existing => existing.kind === item.kind && JSON.stringify(existing.previous) === JSON.stringify(item.previous)
      && JSON.stringify(existing.incoming) === JSON.stringify(item.incoming))) evidence.push(item)
  }
  return evidence.slice(-4)
}

function joinProof(current: ContactSource[], previous: ContactSource[], limit = 6) {
  const keys = new Set(current.map(source => `${source.url}:${source.quote}`))
  return [...current, ...previous.filter(source => !keys.has(`${source.url}:${source.quote}`))].slice(0, limit)
}

function founderStrength(founder: FounderIdentity) {
  return founder.classification === "confirmed" || founder.confidence === "official" ? 2 : 1
}

export function preserveContactEvidence(prior: ContactDiscovery | null | undefined, incoming: ContactDiscovery): ContactDiscovery {
  if (!prior) return incoming
  const detectedAt = new Date().toISOString()
  const previousName = companyKey(prior.founder?.name ?? "")
  const samePerson = Boolean(previousName && previousName === companyKey(incoming.founder?.name ?? ""))
  const previousCandidate = incoming.founderResearch?.candidates.find(item => companyKey(item.name) === previousName)
  const departure = previousCandidate?.sources.some(source => source.role === "former-founder" &&
    normalizedHost(source.url) === incoming.founderResearch?.domain)
  const bothSupported = previousCandidate?.current && previousCandidate.classification !== "unconfirmed"
  const founderConflict = Boolean(prior.founder && (departure || incoming.founder && !samePerson && !bothSupported))
  const emailConflict = Boolean(!departure && (samePerson || !incoming.founder || !prior.founder) &&
    prior.recipient?.kind === "founder" && incoming.recipient?.kind === "founder" &&
    prior.recipient.email !== incoming.recipient.email)
  const keepFounder = !departure && prior.founder && (!incoming.founder || founderConflict ||
    (samePerson && (founderStrength(prior.founder) > founderStrength(incoming.founder) ||
      !incoming.founder.classification && prior.founder.confidence === "corroborated" && incoming.founder.confidence !== "corroborated")))
  const departingAddress = departure && prior.recipient?.kind === "founder"
  const keepRecipient = !departingAddress && prior.recipient && (emailConflict || founderConflict ||
    (!incoming.founder || samePerson || !prior.founder) && recipientRank(prior.recipient) > recipientRank(incoming.recipient))
  const recipient = keepRecipient ? prior.recipient : founderConflict && !departure && incoming.recipient?.kind === "founder"
    ? incoming.companyFallback ?? null : incoming.recipient
  const previousResearch = prior.founderResearch
  const currentResearch = incoming.founderResearch
  const founderResearch = currentResearch ? {
    ...currentResearch,
    classification: keepFounder ? (prior.founder?.classification ?? previousResearch?.classification ?? currentResearch.classification) : currentResearch.classification,
    candidates: [...currentResearch.candidates.map(candidate => {
      const previous = previousResearch?.candidates.find(item => companyKey(item.name) === companyKey(candidate.name))
      if (!previous) return candidate
      const stronger = !candidate.conflict && candidate.role !== "former-founder" && (
        previous.classification === "confirmed" && candidate.classification !== "confirmed" ||
        previous.classification === "corroborated" && candidate.classification === "unconfirmed")
      return { ...(stronger ? previous : candidate), sources: joinProof(candidate.sources, previous.sources), conflict: candidate.conflict || previous.conflict }
    }), ...(previousResearch?.candidates ?? []).filter(candidate =>
      !currentResearch.candidates.some(item => companyKey(item.name) === companyKey(candidate.name)))].slice(0, 20),
    affiliations: [...new Map([...(previousResearch?.affiliations ?? []), ...currentResearch.affiliations].map(item => [item.url, item])).values()].slice(0, 8),
    profiles: [...new Set([...currentResearch.profiles, ...(previousResearch?.profiles ?? [])])].slice(0, 32),
  } : previousResearch
  const mailbox = (recipient?.email === incoming.recipient?.email ? incoming.mailbox : undefined)
    ?? (recipient?.email === prior.recipient?.email ? prior.mailbox : undefined)
  const selected = keepFounder ? prior.founder : incoming.founder
  const founder = samePerson && selected && prior.founder && incoming.founder
    ? { ...selected, sources: joinProof(selected.sources, keepFounder ? incoming.founder.sources : prior.founder.sources) }
    : selected
  return {
    ...incoming, founder,
    recipient, founderResearch,
    companyFallback: incoming.companyFallback ?? prior.companyFallback, mailbox,
    freshness: keepFounder || keepRecipient ? "stale" : incoming.freshness,
    retrievedAt: keepFounder || keepRecipient ? prior.retrievedAt : incoming.retrievedAt,
    conflicts: keepConflicts(prior.conflicts, [
      ...(founderConflict ? [{ kind: "founder" as const, previous: prior.founder, incoming: departure ? previousCandidate : incoming.founder, detectedAt }] : []),
      ...(emailConflict ? [{ kind: "email" as const, previous: prior.recipient, incoming: incoming.recipient, detectedAt }] : []),
    ]),
  }
}

export function preserveRevenueEvidence(prior: RevenueResult | null | undefined, incoming: RevenueResult): RevenueResult {
  if (incoming.observations || prior?.observations) {
    const old = prior?.observations ?? (prior?.evidence ? [prior.evidence] : [])
    const next = incoming.observations ?? (incoming.evidence ? [incoming.evidence] : [])
    const observations = [...new Map([...old, ...next].map(item => [revenueObservationKey(item), item])).values()]
    const active = incoming.evidence?.eligibility === "current"
    const conflicts = findRevenueConflicts([...old.map(item => ({ ...item,
      eligibility: item.eligibility === "current" ? "refresh-required" as const : item.eligibility,
    })), ...next], Date.now())
    const fallback = !incoming.evidence && prior?.evidence && !trustMrrProfile(prior.evidence.url) && prior.evidence.identity?.match !== "ambiguous"
      ? { ...prior.evidence, eligibility: "refresh-required" as const, sourceState: "earlier" as const } : null
    return {
      ...incoming,
      ...(active && conflicts.length ? { qualification: "insufficient" as const, uncertainty: "conflicting-observations" as const } : {}),
      ...(fallback ? { evidence: fallback, freshness: "stale" as const, retrievedAt: prior?.retrievedAt } : {}),
      observations: observations.slice(-16),
      conflicts: keepConflicts(prior?.conflicts, [...incoming.conflicts ?? [], ...conflicts]),
    }
  }
  if (!prior?.evidence) return incoming
  const a = prior.evidence
  const b = incoming.evidence
  const contradictory = b && a.metric === b.metric && a.currency === b.currency && a.period === b.period &&
    a.amount !== b.amount && (!a.reportedAt || !b.reportedAt || a.reportedAt === b.reportedAt) &&
    !(a.url === b.url && a.observedAt && b.observedAt && b.observedAt > a.observedAt)
  const lowerQuality = !b || prior.qualification !== "insufficient" && incoming.qualification === "insufficient" ||
    a.basis !== "third-party estimate" && b.basis === "third-party estimate"
  return {
    ...(lowerQuality || contradictory ? { ...prior, freshness: "stale" as const } : incoming),
    conflicts: keepConflicts(prior.conflicts, contradictory
      ? [{ kind: "revenue", previous: a, incoming: b, detectedAt: new Date().toISOString() }] : []),
  }
}
