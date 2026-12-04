import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import type { MailboxStatus } from "./contact-types"
import { BudgetError } from "./usage"
import { database, transaction } from "./database"

const grantSchema = z.object({ email: z.string().email().max(254), expires: z.number().int() })
const attemptSchema = z.object({
  addressHash: z.string(),
  status: z.enum(["pending", "valid", "invalid", "catch_all", "unknown"]),
})

function sign(key: string, purpose: string, input: string) {
  return createHmac("sha256", key).update(purpose).update("\0").update(input).digest("base64url")
}

export function issueHunterGrant(email: string, key: string | undefined, now = Date.now()) {
  if (!key || !z.string().email().max(254).safeParse(email).success) return undefined
  const payload = Buffer.from(JSON.stringify({ email, expires: now + 24 * 60 * 60_000 })).toString("base64url")
  return `${payload}.${sign(key, "hunter-grant-v1", payload)}`
}

export function resolveHunterGrant(token: string, key: string, now = Date.now()) {
  const [payload, signature, extra] = token.split(".")
  if (!payload || !signature || extra !== undefined || !/^[\w-]+$/.test(payload) || !/^[\w-]{43}$/.test(signature)) return null
  const expected = sign(key, "hunter-grant-v1", payload)
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null
  try {
    const grant = grantSchema.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")))
    return grant.success && grant.data.expires > now ? grant.data.email : null
  } catch { return null }
}

export type HunterOutcome =
  | { status: MailboxStatus; cached: boolean }
  | { blocked: "daily_limit" | "in_progress" | "storage_unavailable" }

export async function runBudgetedHunterCheck(options: {
  email: string
  key: string
  directory: string
  check: () => Promise<MailboxStatus>
  now?: Date
}): Promise<HunterOutcome> {
  const day = (options.now ?? new Date()).toISOString().slice(0, 10)
  const directory = path.join(options.directory, day)
  const filename = path.join(directory, "attempt.json")
  const addressHash = sign(options.key, "hunter-budget-v1", options.email.toLowerCase())
  const pool = database()
  if (pool) {
    let inserted
    try {
      inserted = await pool.query(`insert into opener.mailbox_checks(day,address_hash,status) values($1,$2,'pending')
        on conflict do nothing returning day`, [day, addressHash])
      if (!inserted.rowCount) {
        const { rows: [prior] } = await pool.query<{ address_hash: string; status: MailboxStatus | "pending" }>(
          "select address_hash,status from opener.mailbox_checks where day=$1", [day])
        if (prior?.address_hash !== addressHash) return { blocked: "daily_limit" }
        return prior.status === "pending" ? { blocked: "in_progress" } : { status: prior.status, cached: true }
      }
    } catch { return { blocked: "storage_unavailable" } }
    let status: MailboxStatus
    try { status = await options.check() } catch (error) {
      if (error instanceof BudgetError) {
        await pool.query("delete from opener.mailbox_checks where day=$1 and address_hash=$2 and status='pending'", [day, addressHash])
        throw error
      }
      status = "unknown"
    }
    await pool.query("update opener.mailbox_checks set status=$3,checked_at=now() where day=$1 and address_hash=$2 and status='pending'",
      [day, addressHash, status])
    return { status, cached: false }
  }
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(filename, JSON.stringify({ addressHash, status: "pending" }), { flag: "wx", mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return { blocked: "storage_unavailable" }
    try {
      const stored = attemptSchema.parse(JSON.parse(await readFile(filename, "utf8")))
      if (stored.addressHash !== addressHash) return { blocked: "daily_limit" }
      if (stored.status === "pending") return { blocked: "in_progress" }
      return { status: stored.status, cached: true }
    } catch { return { blocked: "daily_limit" } }
  }

  let status: MailboxStatus
  try {
    status = await options.check()
  } catch (error) {
    if (error instanceof BudgetError) {
      await unlink(filename).catch(() => undefined)
      throw error
    }
    status = "unknown"
  }
  try {
    const temporary = path.join(directory, "completed.json")
    await writeFile(temporary, JSON.stringify({ addressHash, status }), { mode: 0o600 })
    await rename(temporary, filename)
  } catch {
    // The existing reservation still blocks a second paid attempt.
  }
  return { status, cached: false }
}

export function hunterBudgetDirectory() {
  return process.env.OPENER_HUNTER_BUDGET_DIR || path.join(process.cwd(), ".opener", "hunter")
}


export function hunterConfigured() {
  return Boolean(process.env.HUNTER_API_KEY && process.env.HUNTER_CREDIT_INR?.trim())
}

export async function reservePublicHunterCredits(credits: number) {
  const pool = database()
  if (!pool) throw new Error("Verification is temporarily unavailable.")
  const cacheKey = createHash("sha256").update("opener:public-hunter-allowance:v1").digest("hex")
  // Count the maximum cost of every dispatched attempt, including unknown billing outcomes.
  const units = Math.ceil(Math.max(credits, 0.5) * 1000)
  const reserved = await transaction(pool, async db => {
    await db.query("select pg_advisory_xact_lock(103276215, 10)")
    const { rows: [prior] } = await db.query<{ payload: { units: number } }>(
      "select payload from opener.research_cache where kind='search' and cache_key=$1", [cacheKey])
    const used = (prior?.payload.units ?? 0) + units
    if (used > 10_000) return false
    await db.query(`insert into opener.research_cache(kind,cache_key,payload,expires_at)
      values('search',$1,$2,'9999-01-01T00:00:00Z')
      on conflict(kind,cache_key) do update set payload=excluded.payload`,
    [cacheKey, JSON.stringify({ units: used })])
    return true
  })
  if (!reserved) throw new BudgetError("The public demo has reached its 10-credit Hunter allowance.")
  let released = false
  return async () => {
    if (released) return
    released = true
    await transaction(pool, async db => {
      await db.query("select pg_advisory_xact_lock(103276215, 10)")
      await db.query(`update opener.research_cache set payload=jsonb_build_object('units', greatest(0, (payload->>'units')::int - $2::int))
        where kind='search' and cache_key=$1`, [cacheKey, units])
    })
  }
}
