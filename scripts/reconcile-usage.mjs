// Reconcile a ledger entry against an authoritative provider charge in INR.
// Usage: node --env-file-if-exists=.env.local scripts/reconcile-usage.mjs <ledger-entry-id> <amount>
import path from "node:path"
import { readFileSync } from "node:fs"
import { Client } from "pg"

const [id, rawAmount] = process.argv.slice(2)
const amount = Number(rawAmount)
if (!/^[0-9a-f-]{36}$/i.test(id ?? "") || !/^\d+(?:\.\d{1,6})?$/.test(rawAmount ?? "") || !Number.isFinite(amount) || amount > 1_000_000) {
  throw new Error("Provide a ledger entry UUID and the provider-confirmed INR charge.")
}
if (process.env.OPENER_DATABASE_URL) await reconcilePostgres(process.env.OPENER_DATABASE_URL)
else reconcileSqlite()

async function reconcilePostgres(connectionString) {
  const address = new URL(connectionString)
  if ([...address.searchParams.keys()].some(key => key.startsWith("ssl"))) throw new Error("Configure TLS with OPENER_DATABASE_CA.")
  const root = process.env.OPENER_DATABASE_CA
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname)
  const client = new Client({
    connectionString, connectionTimeoutMillis: 4500,
    ssl: local && !root ? false : { rejectUnauthorized: true, ca: root ? readFileSync(root, "utf8") : undefined },
  })
  try {
    await client.connect()
    await client.query("begin")
    const { rows: [entry] } = await client.query("select period::text from opener.usage where id=$1", [id])
    if (!entry) throw new Error("No such entry.")
    await client.query("select period from opener.budgets where period=$1 for update", [entry.period])
    const { rows: [prior] } = await client.query(`select workflow,reserved,estimate,status from opener.usage where id=$1 and actual is null
      and (status!='pending' or started < now()-interval '2 minutes') for update`, [id])
    if (!prior) throw new Error("No eligible entry was found.")
    const units = Math.round(amount * 1_000_000)
    const unresolved = ["pending", "uncertain"].includes(prior.status)
    const held = unresolved ? Number(prior.reserved) : 0
    const delta = units - (unresolved ? 0 : Number(prior.estimate ?? prior.reserved))
    await client.query("update opener.usage set actual=$2,status=$3,settled=now() where id=$1", [id, units, unresolved ? "reconciled" : prior.status])
    await client.query("update opener.budgets set held=held-$2,spent=spent+$3 where period=$1", [entry.period, held, delta])
    await client.query("update opener.workflows set held=held-$2,spent=spent+$3 where id=$1", [prior.workflow, held, delta])
    await client.query("commit")
    console.log("Recorded the provider-confirmed Postgres charge.")
  } catch {
    await client.query("rollback").catch(() => undefined)
    console.error("Reconciliation failed. Check the database connection, entry ID, reservation age, and existing charge.")
    process.exitCode = 1
  } finally {
    await client.end().catch(() => undefined)
  }
}

function reconcileSqlite() {
const { DatabaseSync } = process.getBuiltinModule("node:sqlite")
const db = new DatabaseSync(process.env.OPENER_USAGE_DB || path.join(process.cwd(), ".opener", "usage.sqlite"))
try {
  db.exec("PRAGMA busy_timeout=3000")
  const result = db.prepare(`UPDATE usage SET actual=?, status=CASE WHEN status IN ('pending','uncertain')
    THEN 'reconciled' ELSE status END WHERE id=? AND actual IS NULL
    AND (status!='pending' OR started < ?)`).run(Math.round(amount * 1_000_000), id, Date.now() - 120_000)
  if (Number(result.changes) !== 1) throw new Error("No eligible entry was updated. Check the ID, current reservation, and existing charge.")
  console.log("Recorded the provider-confirmed charge.")
} finally {
  db.close()
}
}
