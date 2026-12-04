import { BoundedTtlCache } from "./cache"
import { database } from "./database"
import { hunterBudgetDirectory, reservePublicHunterCredits, runBudgetedHunterCheck } from "./hunter"
import { creditRate, hunterCreditsPerVerification, reserveUsage, usageLedger, withUsage } from "./usage"
import type { MailboxStatus, MailboxVerdict } from "./contact-types"

const localVerdicts = new BoundedTtlCache<MailboxVerdict>(200, 90 * 86_400_000)
const normalEmail = (email: string) => email.trim().toLowerCase()

export async function readMailboxVerdict(email: string): Promise<MailboxVerdict | undefined> {
  const pool = database()
  const address = normalEmail(email)
  if (!pool) return localVerdicts.get(address)
  const { rows: [verdict] } = await pool.query<MailboxVerdict>(`select provider,verdict as status,provider_status as "providerStatus",
    checked_at as "checkedAt",expires_at as "expiresAt",catch_all as "catchAll" from opener.mailbox_verdicts
    where email=$1 and provider='hunter'`, [address])
  return verdict ? { ...verdict, checkedAt: new Date(verdict.checkedAt).toISOString(), expiresAt: new Date(verdict.expiresAt).toISOString() } : undefined
}

export function freshMailbox(verdict: MailboxVerdict | undefined, now = Date.now()) {
  return verdict !== undefined && Date.parse(verdict.expiresAt) > now
}

async function checkAndPersist(email: string, key: string, workflow: string, signal: AbortSignal | undefined, now: () => number, onDispatch?: () => void, publicDemo = false): Promise<MailboxVerdict> {
  const endpoint = new URL("https://api.hunter.io/v2/email-verifier")
  endpoint.searchParams.set("email", email)
  const charged = hunterCreditsPerVerification()
  const rate = creditRate("hunter")
  signal?.throwIfAborted()
  const settle = await reserveUsage({ provider: "hunter", operation: "email_verifier", ceiling: charged * rate })
  if (signal?.aborted) {
    await settle({ status: "failed", credits: 0, estimate: 0, billingBasis: "rejected" })
    signal.throwIfAborted()
  }
  let release: (() => Promise<void>) | undefined
  if (publicDemo) {
    try { release = await reservePublicHunterCredits(charged) }
    catch (error) {
      await settle({ status: "failed", credits: 0, estimate: 0, billingBasis: "rejected" })
      throw error
    }
  }
  onDispatch?.()
  let response: Response
  let result
  try {
    response = await fetch(endpoint, {
      headers: { "X-API-KEY": key },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(22_000)]) : AbortSignal.timeout(22_000),
      redirect: "error", cache: "no-store",
    })
    result = await response.json().catch(() => null)
  } catch (error) {
    await settle({ status: "uncertain", billingBasis: "unresolved" })
    throw error
  }
  const http = { httpStatus: response.status, providerId: response.headers.get("x-request-id") ?? undefined }
  const data = result?.data
  if (!response.ok || typeof data?.email !== "string" || normalEmail(data.email) !== email || typeof data.status !== "string") {
    if ([400, 401, 403, 422, 429, 451].includes(response.status)) {
      await settle({ ...http, status: "failed", estimate: 0, credits: 0, billingBasis: "rejected" })
    } else {
      await settle({ ...http, status: "uncertain", billingBasis: "unresolved" })
    }
    throw new Error("Hunter verification is temporarily unavailable.")
  }
  const providerStatus = data.status.slice(0, 80) || "unknown"
  const catchAll = typeof data.accept_all === "boolean" ? data.accept_all : providerStatus === "accept_all" ? true : null
  const status: MailboxStatus = providerStatus === "invalid" || providerStatus === "disposable" || data.disposable === true ? "invalid"
    : catchAll ? "catch_all" : providerStatus === "valid" && data.smtp_check === true && data.block === false && catchAll === false ? "valid" : "unknown"
  const creditHeader = response.headers.get("x-credits-used")
  const creditUnit = response.headers.get("x-credits-unit")
  const rawCredits = creditHeader?.trim() ? Number(creditHeader) : NaN
  const converted = creditUnit === "verification" ? rawCredits * charged : creditUnit === "credit" ? rawCredits : NaN
  const reported = Number.isFinite(converted) && converted >= 0 && converted <= charged
  const credits = reported ? converted : ["valid", "invalid", "accept_all"].includes(providerStatus) ? charged : 0
  if (reported && credits === 0) await release?.().catch(() => undefined)
  const timestamp = now()
  const verdict: MailboxVerdict = {
    provider: "hunter", status, providerStatus, catchAll,
    checkedAt: new Date(timestamp).toISOString(),
    expiresAt: new Date(timestamp + (status === "unknown" ? 1 : 30) * 86_400_000).toISOString(),
  }
  await settle({ ...http, credits, estimate: credits * rate, billingBasis: reported ? "reported_credits" : "tariff_estimate" })
  const pool = database()
  if (!pool) localVerdicts.set(email, verdict)
  else await pool.query(`insert into opener.mailbox_verdicts
    (email,provider,verdict,provider_status,checked_at,expires_at,catch_all,metadata,workflow,credits,estimated_inr)
    values($1,'hunter',$2,$3,$4,$5,$6,$7,$8,$9,$10)
    on conflict(email,provider) do update set verdict=excluded.verdict, provider_status=excluded.provider_status,
      checked_at=excluded.checked_at, expires_at=excluded.expires_at, catch_all=excluded.catch_all, metadata=excluded.metadata,
      workflow=excluded.workflow, credits=excluded.credits, estimated_inr=excluded.estimated_inr
    where excluded.checked_at >= opener.mailbox_verdicts.checked_at`,
  [email, status, providerStatus, verdict.checkedAt, verdict.expiresAt, catchAll,
    JSON.stringify({ smtpCheck: data.smtp_check === true, blocked: data.block === true, disposable: data.disposable === true }),
    workflow, credits, credits * rate])
  return verdict
}

export async function verifyHunterMailbox(address: string, key: string, options: {
  publicDemo?: boolean; refresh?: boolean; workflow?: string; signal?: AbortSignal; directory?: string; now?: () => number; onDispatch?: () => void
} = {}) {
  const email = normalEmail(address)
  const now = options.now ?? Date.now
  const previous = await readMailboxVerdict(email)
  if (!options.refresh && previous && freshMailbox(previous, now())) return { verdict: previous, cached: true }
  if (options.publicDemo) {
    const ledger = usageLedger()
    const workflow = await ledger.start("verification", false)
    try {
      const verdict = await withUsage(workflow, "email", () => checkAndPersist(email, key, workflow, options.signal, now, undefined, true))
      await ledger.finish(workflow, "completed")
      return { verdict, cached: false }
    } catch (error) {
      await ledger.finish(workflow, "failed")
      throw error
    }
  }
  let verdict: MailboxVerdict | undefined
  const outcome = await runBudgetedHunterCheck({
    email, key, directory: options.directory ?? hunterBudgetDirectory(), now: new Date(now()),
    check: async () => {
      const ledger = usageLedger()
      const workflow = options.workflow ?? await ledger.start("verification", false)
      const run = () => checkAndPersist(email, key, workflow, options.signal, now, options.onDispatch)
      try {
        verdict = options.workflow ? await run() : await withUsage(workflow, "email", run)
        if (!options.workflow) await ledger.finish(workflow, "completed")
        return verdict.status
      } catch (error) {
        if (!options.workflow) await ledger.finish(workflow, "failed")
        throw error
      }
    },
  })
  if (verdict) return { verdict, cached: false }
  if ("blocked" in outcome) return { blocked: outcome.blocked, verdict: previous, cached: Boolean(previous), refreshFailed: true }
  const latest = outcome.cached ? await readMailboxVerdict(email) : undefined
  if (latest && latest.checkedAt !== previous?.checkedAt) return { verdict: latest, cached: true }
  return { verdict: previous, cached: Boolean(previous), refreshFailed: true }
}
