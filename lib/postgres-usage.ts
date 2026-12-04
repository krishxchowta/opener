import { demoSetting, isPublicDemo } from "./public-demo"
import type { Pool } from "pg"
import { transaction } from "./database"
import { BudgetError, ResearchBusyError, type RequestInfo, type UsageDetails, type UsageSummary } from "./usage"

const scale = 1_000_000
const inr = (value: unknown) => Number(value ?? 0) / scale
const periodOf = (time: number) => new Date(time).toISOString().slice(0, 7)
const charged = "coalesce(actual,estimate,0)"

export class PostgresUsageLedger {
  constructor(private pool: Pool, private limits: { period: number; workflow: number; calls: number }) {}

  private async ensurePeriod(period: string) {
    await this.pool.query(`insert into opener.budgets(period,allocated,workflow_limit,model_call_limit)
      values ($1,$2,$3,$4) on conflict do nothing`, [period, Math.round(this.limits.period * scale), Math.round(this.limits.workflow * scale), this.limits.calls])
  }

  async start(kind: "research" | "refine" | "verification", paid: boolean, activeKey?: string) {
    const period = `${periodOf(Date.now())}-01`
    await this.ensurePeriod(period)
    return transaction(this.pool, async client => {
      const { rows: [budget] } = await client.query("select * from opener.budgets where period=$1 for update", [period])
      if (paid && (Number(budget.workflow_limit) <= 0 || Number(budget.spent) + Number(budget.held) >= Number(budget.allocated))) {
        throw new BudgetError("The Opener budget is exhausted for this period. Local inference is still available.")
      }
      if (activeKey) {
        await client.query(`update opener.workflows set status='cancelled', finished=now()
          where active_key=$1 and status='running' and started < now() - interval '2 minutes'`, [activeKey])
        if ((await client.query("select id from opener.workflows where active_key=$1 and status='running'", [activeKey])).rowCount) {
          throw new ResearchBusyError()
        }
      }
      if (isPublicDemo() && kind !== "verification") {
        const { rows: [running] } = await client.query(`select count(*)::int as count from opener.workflows
          where status='running' and started > now() - interval '2 minutes'`)
        if (Number(running.count) >= 4) throw new ResearchBusyError("The demo is busy. Try again shortly.")
      }
      const { rows: [workflow] } = await client.query<{ id: string }>(`insert into opener.workflows(kind,period,active_key)
        values ($1,$2,$3) returning id`, [kind, period, activeKey ?? null])
      return workflow.id
    })
  }

  async finish(workflow: string, status: "completed" | "failed" | "cancelled") {
    await this.pool.query("update opener.workflows set status=$2, finished=now() where id=$1 and status='running'", [workflow, status])
  }

  async reserve(workflow: string, request: RequestInfo) {
    if (!Number.isFinite(request.ceiling) || request.ceiling < 0) throw new BudgetError("The provider rate is unavailable.")
    const reserved = Math.ceil(request.ceiling * scale)
    const period = `${periodOf(Date.now())}-01`
    await this.ensurePeriod(period)
    const entry = await transaction(this.pool, async client => {
      const { rows: [budget] } = await client.query("select * from opener.budgets where period=$1 for update", [period])
      const { rows: [run] } = await client.query(`select w.*,b.workflow_limit,b.model_call_limit from opener.workflows w
        join opener.budgets b on b.period=w.period where w.id=$1 and w.status='running' for update of w`, [workflow])
      if (!run) throw new BudgetError("This workflow has ended.")
      if (request.ai && run.model_calls >= run.model_call_limit) throw new BudgetError("This workflow reached its model call limit.")
      const periodCap = isPublicDemo() ? Math.min(Number(budget.allocated), demoSetting("OPENER_DEMO_MONTHLY_INR", 150, 500) * scale) : Number(budget.allocated)
      const workflowCap = isPublicDemo() ? Math.min(Number(run.workflow_limit), demoSetting("OPENER_DEMO_WORKFLOW_INR", 3, 5) * scale) : Number(run.workflow_limit)
      if (reserved > 0 && (Number(budget.spent) + Number(budget.held) + reserved > periodCap ||
        Number(run.spent) + Number(run.held) + reserved > workflowCap)) {
        throw new BudgetError("The remaining Opener budget cannot cover this request.")
      }
      const { rows: [entry] } = await client.query<{ id: string }>(`insert into opener.usage(workflow,stage,provider,model,ai,period,reserved,operation)
        values($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [workflow, request.stage, request.provider, request.model ?? null, Boolean(request.ai), period, reserved, request.operation ?? null])
      await client.query("update opener.budgets set held=held+$2 where period=$1", [period, reserved])
      await client.query("update opener.workflows set held=held+$2, model_calls=model_calls+$3 where id=$1", [workflow, reserved, Number(Boolean(request.ai))])
      return entry.id
    })

    return async (details: UsageDetails) => {
      const status = details.status ?? "completed"
      const actual = details.actual == null ? null : Math.round(details.actual * scale)
      const estimate = details.estimate == null
        ? actual == null && status !== "uncertain" ? reserved : null
        : Math.round(details.estimate * scale)
      await transaction(this.pool, async client => {
        await client.query("select period from opener.budgets where period=$1 for update", [period])
        const updated = await client.query(`update opener.usage set status=$2, settled=now(), model=coalesce($3,model),
          actual=$4, estimate=$5, input=$6, output=$7, cached=$8, credits=$9, provider_id=$10, billing_basis=$11, http_status=$12
          where id=$1 and status='pending'`, [
          entry, status, details.model ?? null, actual, estimate, details.input ?? null, details.output ?? null,
          details.cached ?? null, details.credits ?? null, details.providerId ?? null, details.billingBasis ?? null, details.httpStatus ?? null,
        ])
        if (!updated.rowCount || status === "uncertain") return
        const cost = actual ?? estimate ?? reserved
        await client.query("update opener.budgets set held=held-$2, spent=spent+$3 where period=$1", [period, reserved, cost])
        await client.query("update opener.workflows set held=held-$2, spent=spent+$3 where id=$1", [workflow, reserved, cost])
      })
    }
  }

  async summary(now = Date.now()): Promise<UsageSummary> {
    const period = periodOf(now)
    const date = `${period}-01`
    await this.ensurePeriod(date)
    const { rows: [row] } = await this.pool.query(`
      with meter as (
        select coalesce(sum(${charged}) filter (where actual is null),0) estimated,
          coalesce(sum(${charged}) filter (where ai),0) inference,
          coalesce(sum(input),0) input, coalesce(sum(output),0) output, coalesce(sum(cached),0) cached,
          count(*) filter (where status='uncertain') uncertain, coalesce(sum(credits),0) credits
        from opener.usage where period=$1
      ), runs as (
        select count(*) attempted,count(*) filter (where status='completed') completed,
          avg(spent) filter (where status='completed') average
        from opener.workflows where period=$1 and kind='research'
      ), breakdown as (
        select stage,sum(${charged}) cost from opener.usage where period=$1
        group by stage having sum(${charged}) > 0
      )
      select b.*,m.*,r.*,
        (select spent from opener.workflows where period=$1 and kind='research' and status='completed' order by finished desc limit 1) latest,
        coalesce((select jsonb_agg(jsonb_build_object('stage',stage,'cost',cost) order by cost desc) from breakdown),'[]') stages
      from opener.budgets b cross join meter m cross join runs r where b.period=$1`, [date])
    return {
      period, currency: "INR", budget: inr(row.allocated), maxWorkflow: inr(row.workflow_limit),
      spent: inr(row.spent), held: inr(row.held), estimated: inr(row.estimated),
      remaining: Math.max(0, inr(row.allocated) - inr(row.spent) - inr(row.held)),
      inference: inr(row.inference), other: inr(row.spent) - inr(row.inference),
      input: Number(row.input), output: Number(row.output), cached: Number(row.cached),
      uncertain: Number(row.uncertain), credits: Number(row.credits), exceeded: Number(row.spent) > Number(row.allocated),
      completed: Number(row.completed), attempted: Number(row.attempted),
      average: row.average == null ? null : inr(row.average), latest: row.latest == null ? null : inr(row.latest),
      stages: row.stages.map((item: { stage: RequestInfo["stage"]; cost: number }) => ({ stage: item.stage, cost: inr(item.cost) })),
    }
  }
}
