import { createHash } from "node:crypto"
import { BoundedTtlCache } from "./cache"
import { database, transaction } from "./database"
import type { WorkflowResult } from "./types"
import type { ContactDiscovery } from "./contact-types"
import type { RevenueResult } from "./revenue"
import { preserveContactEvidence, preserveRevenueEvidence } from "./evidence-preservation"

type CacheKind = "page" | "search" | "contact" | "revenue" | "opener"
type CacheEntry<T> = { value: T; storedAt: string; expiresAt: string }
export class ResearchCache<T> {
  private memory: BoundedTtlCache<CacheEntry<T>>
  constructor(private kind: CacheKind, size: number, private ttl: number) {
    this.memory = new BoundedTtlCache<CacheEntry<T>>(size, ttl)
  }

  private digest(key: string) {
    return createHash("sha256").update(`v1:${key}`).digest("hex")
  }

  async get(key: string): Promise<T | undefined> {
    return (await this.getEntry(key))?.value
  }

  async getEntry(key: string, maxStaleMs = 0): Promise<(CacheEntry<T> & { stale: boolean }) | undefined> {
    const pool = database()
    const entry = pool ? (await pool.query<CacheEntry<T>>(`select payload as value,stored_at as "storedAt",expires_at as "expiresAt"
      from opener.research_cache where kind=$1 and cache_key=$2 and expires_at > now()-($3::bigint * interval '1 millisecond')`,
    [this.kind, this.digest(key), maxStaleMs])).rows[0] : this.memory.get(key)
    if (!entry || new Date(entry.expiresAt).getTime() + maxStaleMs <= Date.now()) return undefined
    return { value: entry.value, storedAt: new Date(entry.storedAt).toISOString(), expiresAt: new Date(entry.expiresAt).toISOString(),
      stale: new Date(entry.expiresAt).getTime() <= Date.now() }
  }

  async set(key: string, value: T, ttl = this.ttl) {
    const pool = database()
    if (!pool) {
      const now = Date.now()
      this.memory.set(key, { value, storedAt: new Date(now).toISOString(), expiresAt: new Date(now + ttl).toISOString() }, ttl + (this.kind === "page" ? 2 * 86_400_000 : 0))
      return
    }
    const payload = JSON.stringify(value)
    if (Buffer.byteLength(payload) > 100_000) return
    await pool.query(`insert into opener.research_cache(kind,cache_key,payload,expires_at)
      values ($1,$2,$3,now()+($4::bigint * interval '1 millisecond'))
      on conflict (kind,cache_key) do update set payload=excluded.payload,stored_at=excluded.stored_at,expires_at=excluded.expires_at`,
    [this.kind, this.digest(key), payload, ttl])
  }
}

export async function cachedOrGenerate<T>(cache: Pick<ResearchCache<T>, "get" | "set">, digest: string, generate: () => Promise<T>, reuseOnly = false) {
  const existing = await cache.get(digest)
  if (existing !== undefined) return { value: existing, cached: true }
  if (reuseOnly) return undefined
  const value = await generate()
  await cache.set(digest, value)
  return { value, cached: false }
}

export async function saveResearch(workflow: string, origin: string, result: WorkflowResult) {
  const pool = database()
  if (!pool) return
  const { companyName, opener: _opener, citations: _citations, angle: _angle, ...profile } = result.research
  const sources = result.sources.map(({ content: _content, ...source }) => source)
  await transaction(pool, async client => {
    await client.query(`insert into opener.companies(origin,name,profile) values($1,$2,$3)
      on conflict(origin) do update set name=excluded.name,profile=excluded.profile,updated_at=now()
      where not $4::boolean and (opener.companies.profile->>'confidence' is distinct from 'high' or excluded.profile->>'confidence'='high')`,
    [origin, companyName, JSON.stringify(profile), Boolean(result.cached)])
    await client.query("update opener.workflows set company_origin=$2,result=$3 where id=$1",
      [workflow, origin, JSON.stringify({ ...result, sources })])
  })
}

export async function readCompanyContact(origin: string): Promise<ContactDiscovery | undefined> {
  const pool = database()
  if (!pool) return undefined
  return (await pool.query<{ contact: ContactDiscovery | null }>("select contact from opener.companies where origin=$1", [origin])).rows[0]?.contact ?? undefined
}

export async function readCompanyRevenue(origin: string): Promise<RevenueResult | undefined> {
  const pool = database()
  if (!pool) return undefined
  return (await pool.query<{ revenue: RevenueResult | null }>("select revenue from opener.companies where origin=$1", [origin])).rows[0]?.revenue ?? undefined
}

export async function saveSupplement<T extends ContactDiscovery | RevenueResult>(workflow: string, origin: string, kind: "contact" | "revenue", incoming: T): Promise<T> {
  const pool = database()
  if (!pool) return incoming
  return transaction(pool, async client => {
    const { rows: [prior] } = await client.query(`select ${kind} as evidence from opener.companies where origin=$1 for update`, [origin])
    let evidence
    if (kind === "contact") {
      const { verificationToken: _token, ...contact } = incoming as ContactDiscovery
      evidence = preserveContactEvidence(prior?.evidence, contact)
    } else {
      evidence = preserveRevenueEvidence(prior?.evidence, incoming as RevenueResult)
    }
    await client.query(`update opener.companies set ${kind}=$2 where origin=$1`, [origin, JSON.stringify(evidence)])
    await client.query(`update opener.workflows set result=result||jsonb_build_object($2::text,$3::jsonb) where id=$1 and result is not null`,
      [workflow, kind, JSON.stringify(evidence)])
    return evidence as T
  })
}

export async function saveWorkflowStages(workflow: string, stages: Record<string, string>) {
  const pool = database()
  if (pool) await pool.query(`update opener.workflows set result=coalesce(result,'{}')||jsonb_build_object('stages',$2::jsonb)
    where id=$1`, [workflow, JSON.stringify(stages)])
}

export async function saveRefinement(workflow: string, result: unknown) {
  const pool = database()
  if (pool) await pool.query("update opener.workflows set result=$2 where id=$1", [workflow, JSON.stringify(result)])
}

let lastCleanup = 0
export async function pruneResearchData() {
  const pool = database()
  if (!pool || Date.now() - lastCleanup < 30 * 60_000) return
  lastCleanup = Date.now()
  try {
    await transaction(pool, async client => {
      const { rows: [lock] } = await client.query("select pg_try_advisory_xact_lock(10752543) locked")
      if (!lock.locked) return
      await client.query(`delete from opener.research_cache where ctid in
        (select ctid from opener.research_cache where expires_at <= now()
          and (kind!='page' or expires_at <= now()-interval '2 days') order by expires_at limit 5000)`)
      await client.query(`update opener.workflows set result=null where id in
        (select id from opener.workflows where finished < now()-interval '14 days' and result is not null order by finished limit 2500)`)
      await client.query(`delete from opener.companies where origin in
        (select origin from opener.companies where updated_at < now()-interval '30 days' order by updated_at limit 2500)`)
      await client.query("delete from opener.mailbox_checks where day < current_date - 90")
      await client.query("delete from opener.mailbox_verdicts where checked_at < now()-interval '90 days'")
    })
  } catch { console.warn("Opener research retention cleanup could not finish.") }
}
