import { randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { closeSync, mkdirSync, openSync } from "node:fs"
import path from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { database } from "./database"
import { PostgresUsageLedger } from "./postgres-usage"

export type Stage = "website" | "company" | "founder" | "email" | "revenue" | "opener"
export class BudgetError extends Error {
  readonly code = "budget_limit"
}
export class ResearchBusyError extends Error {
  constructor(message = "Research for this website and model is already running.") { super(message) }
}

const scale = 1_000_000
const units = (value: number) => Math.ceil(value * scale)
const inr = (value: number) => value / scale
function setting(name: string, fallback: number) {
  const raw = process.env[name]
  const value = raw?.trim() ? Number(raw) : fallback
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000) throw new BudgetError("The server budget configuration is invalid.")
  return value
}

export type UsageDetails = {
  status?: "completed" | "failed" | "uncertain"
  model?: string
  input?: number
  output?: number
  cached?: number
  actual?: number
  estimate?: number
  credits?: number
  providerId?: string
  billingBasis?: "reported_credits" | "tariff_estimate" | "rejected" | "unresolved"
  httpStatus?: number
}

export type RequestInfo = { provider: string; model?: string; stage: Stage; ceiling: number; ai?: boolean; operation?: string }
const periodOf = (time: number) => new Date(time).toISOString().slice(0, 7)

export class UsageLedger {
  private db: DatabaseSync

  constructor(filename: string, private limits: { period: number; workflow: number; calls: number }) {
    if (filename !== ":memory:") {
      mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 })
      closeSync(openSync(filename, "a", 0o600))
    }
    const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
    this.db = new sqlite.DatabaseSync(filename)
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, started INTEGER NOT NULL, period TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running', finished INTEGER
      );
      CREATE TABLE IF NOT EXISTS usage (
        id TEXT PRIMARY KEY, workflow TEXT NOT NULL, stage TEXT NOT NULL, provider TEXT NOT NULL,
        model TEXT, ai INTEGER NOT NULL, period TEXT NOT NULL, started INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', reserved INTEGER NOT NULL,
        actual INTEGER, estimate INTEGER, input INTEGER, output INTEGER, cached INTEGER,
        credits REAL, provider_id TEXT
      );
      CREATE INDEX IF NOT EXISTS usage_period ON usage(period);
      CREATE INDEX IF NOT EXISTS usage_workflow ON usage(workflow);
      CREATE INDEX IF NOT EXISTS workflow_period ON workflows(period, kind, status);
    `)
  }

  close() { this.db.close() }

  private total(where: string, value: string) {
    return this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN status IN ('pending','uncertain')
      THEN reserved ELSE COALESCE(actual, estimate, reserved) END),0) amount
      FROM usage WHERE ${where}`).get(value) as { amount: number }
  }

  start(kind: "research" | "refine" | "verification", paid: boolean, _activeKey?: string) {
    const now = Date.now()
    const period = periodOf(now)
    if (paid && (this.limits.workflow <= 0 || this.total("period = ?", period).amount >= units(this.limits.period))) {
      throw new BudgetError("The Opener budget is exhausted for this period. Local inference is still available.")
    }
    const id = randomUUID()
    this.db.prepare("INSERT INTO workflows(id,kind,started,period) VALUES(?,?,?,?)").run(id, kind, now, period)
    return id
  }

  finish(id: string, status: "completed" | "failed" | "cancelled") {
    this.db.prepare("UPDATE workflows SET status=?,finished=? WHERE id=? AND status='running'").run(status, Date.now(), id)
  }

  reserve(workflow: string, request: RequestInfo) {
    if (!Number.isFinite(request.ceiling) || request.ceiling < 0) throw new BudgetError("The provider rate is unavailable.")
    const reserved = units(request.ceiling)
    const now = Date.now()
    const period = periodOf(now)
    const id = randomUUID()
    this.db.exec("BEGIN IMMEDIATE")
    try {
      if (!this.db.prepare("SELECT id FROM workflows WHERE id=? AND status='running'").get(workflow)) throw new BudgetError("This workflow has ended.")
      const { calls } = this.db.prepare("SELECT COUNT(*) calls FROM usage WHERE workflow=? AND ai=1").get(workflow) as { calls: number }
      if (request.ai && calls >= this.limits.calls) throw new BudgetError("This workflow reached its model call limit.")
      if (reserved > 0 && (
        this.total("period = ?", period).amount + reserved > units(this.limits.period) ||
        this.total("workflow = ?", workflow).amount + reserved > units(this.limits.workflow)
      )) throw new BudgetError("The remaining Opener budget cannot cover this request.")
      this.db.prepare(`INSERT INTO usage(id,workflow,stage,provider,model,ai,period,started,reserved)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(id, workflow, request.stage, request.provider, request.model ?? null, Number(Boolean(request.ai)), period, now, reserved)
      this.db.exec("COMMIT")
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
    return (details: UsageDetails) => {
      const status = details.status ?? "completed"
      this.db.prepare(`UPDATE usage SET status=?, model=COALESCE(?,model), actual=?, estimate=?,
        input=?, output=?, cached=?, credits=?, provider_id=? WHERE id=? AND status='pending'`).run(
        status, details.model ?? null, details.actual == null ? null : Math.round(details.actual * scale),
        details.estimate == null ? null : Math.round(details.estimate * scale), details.input ?? null, details.output ?? null,
        details.cached ?? null, details.credits ?? null, details.providerId ?? null, id,
      )
    }
  }

  summary(now = Date.now()) {
    const period = periodOf(now)
    const cost = "COALESCE(actual,estimate,0)"
    const row = this.db.prepare(`SELECT COALESCE(SUM(${cost}),0) spent,
      COALESCE(SUM(CASE WHEN status IN ('pending','uncertain') THEN reserved ELSE 0 END),0) held,
      COALESCE(SUM(CASE WHEN actual IS NULL THEN ${cost} ELSE 0 END),0) estimated,
      COALESCE(SUM(CASE WHEN ai=1 THEN ${cost} ELSE 0 END),0) inference,
      COALESCE(SUM(input),0) input, COALESCE(SUM(output),0) output, COALESCE(SUM(cached),0) cached,
      SUM(CASE WHEN status='uncertain' THEN 1 ELSE 0 END) uncertain,
      SUM(CASE WHEN ai=0 AND status='completed' THEN COALESCE(credits,0) ELSE 0 END) credits
      FROM usage WHERE period=?`).get(period) as Record<string, number>
    const { completed, attempted } = this.db.prepare(`SELECT COUNT(*) attempted,
      COUNT(CASE WHEN status='completed' THEN 1 END) completed FROM workflows WHERE period=? AND kind='research'`).get(period) as { completed: number; attempted: number }
    const workflowCosts = this.db.prepare(`SELECT COALESCE(SUM(COALESCE(u.actual,u.estimate,0)),0) cost
      FROM workflows w LEFT JOIN usage u ON u.workflow=w.id WHERE w.period=? AND w.kind='research' AND w.status='completed'`).get(period) as { cost: number }
    const last = this.db.prepare(`SELECT COALESCE(SUM(${cost}),0) cost FROM usage
      WHERE workflow=(SELECT id FROM workflows WHERE period=? AND kind='research' AND status='completed'
      ORDER BY finished DESC LIMIT 1)`).get(period) as { cost: number }
    const stages = this.db.prepare(`SELECT stage, SUM(${cost}) cost FROM usage WHERE period=?
      GROUP BY stage HAVING SUM(${cost}) > 0 ORDER BY SUM(${cost}) DESC`).all(period) as { stage: Stage; cost: number }[]
    return {
      period, currency: "INR" as const, budget: this.limits.period, maxWorkflow: this.limits.workflow,
      spent: inr(row.spent), held: inr(row.held), estimated: inr(row.estimated),
      remaining: Math.max(0, this.limits.period - inr(row.spent + row.held)),
      inference: inr(row.inference), other: inr(row.spent - row.inference),
      input: row.input, output: row.output, cached: row.cached,
      uncertain: row.uncertain || 0, credits: row.credits || 0,
      exceeded: row.spent > units(this.limits.period),
      completed, attempted, average: completed ? inr(workflowCosts.cost / completed) : null,
      latest: completed ? inr(last.cost) : null,
      stages: stages.map(item => ({ stage: item.stage, cost: inr(item.cost) })),
    }
  }
}

let ledger: UsageLedger | PostgresUsageLedger | undefined
export function usageLedger() {
  if (ledger) return ledger
  const limits = {
    period: setting("OPENER_MONTHLY_BUDGET_INR", 500),
    workflow: setting("OPENER_MAX_WORKFLOW_INR", 5),
    calls: Math.floor(setting("OPENER_MAX_MODEL_CALLS", 3)),
  }
  const pool = database()
  return ledger = pool ? new PostgresUsageLedger(pool, limits) : new UsageLedger(process.env.OPENER_USAGE_DB || path.join(process.cwd(), ".opener", "usage.sqlite"), limits)
}

export function creditRate(provider: "firecrawl" | "hunter") {
  const name = provider.toUpperCase() + "_CREDIT_INR"
  if (!process.env[name]?.trim()) throw new BudgetError(`Set ${name} to enable budgeted ${provider} requests.`)
  return setting(name, 0)
}

export function hunterCreditsPerVerification() {
  return setting("HUNTER_CREDITS_PER_VERIFICATION", 0.5)
}

export type UsageSummary = ReturnType<UsageLedger["summary"]>

const context = new AsyncLocalStorage<{ workflow: string; stage: Stage; allowance?: { remaining: number } }>()
export function withUsage<T>(workflow: string, stage: Stage, run: () => T) {
  return context.run({ workflow, stage }, run)
}
export function inStage<T>(stage: Stage, run: () => T) {
  const parent = context.getStore()
  if (!parent) throw new BudgetError("Usage tracking is unavailable.")
  return context.run({ ...parent, stage }, run)
}
export function withContactBudget<T>(maximum: number | undefined, run: () => T) {
  const parent = context.getStore()
  if (!parent) throw new BudgetError("Usage tracking is unavailable.")
  const limit = Math.min(maximum ?? Infinity, setting("OPENER_CONTACT_MAX_INR", 4))
  return context.run({ ...parent, allowance: { remaining: Math.floor(limit * scale) } }, run)
}
export async function reserveUsage(request: Omit<RequestInfo, "stage">) {
  const current = context.getStore()
  if (!current) throw new BudgetError("Usage tracking is unavailable.")
  const ceiling = units(request.ceiling)
  if (current.allowance) {
    if (current.allowance.remaining <= 0 || ceiling > current.allowance.remaining) throw new BudgetError("The supplementary contact budget cannot cover this request.")
    current.allowance.remaining -= ceiling
  }
  try {
    const settle = await usageLedger().reserve(current.workflow, { ...request, stage: current.stage })
    const allowance = current.allowance
    if (!allowance) return settle
    let released = false
    return async (details: UsageDetails) => {
      await settle(details)
      const cost = details.actual ?? details.estimate
      if (!released && cost != null && details.status !== "uncertain") {
        released = true
        allowance.remaining += Math.max(0, ceiling - units(cost))
      }
    }
  } catch (error) {
    if (current.allowance) current.allowance.remaining += ceiling
    throw error
  }
}

