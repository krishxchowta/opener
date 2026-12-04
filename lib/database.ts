import { readFileSync } from "node:fs"
import { Pool, type PoolClient } from "pg"

let pool: Pool | undefined
export function database() {
  const connectionString = process.env.OPENER_DATABASE_URL?.trim()
  if (!connectionString) return undefined
  if (pool) return pool
  const url = new URL(connectionString)
  if ([...url.searchParams.keys()].some(key => key.startsWith("ssl"))) throw new Error("Use OPENER_DATABASE_CA to configure database TLS.")
  const root = process.env.OPENER_DATABASE_CA
  const encodedCa = process.env.OPENER_DATABASE_CA_BASE64?.trim()
  const ca = encodedCa ? Buffer.from(encodedCa, "base64").toString("utf8") : root ? readFileSync(root, "utf8") : undefined
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  pool = new Pool({
    connectionString, max: process.env.VERCEL === "1" ? 2 : 4, connectionTimeoutMillis: 4500, idleTimeoutMillis: 20_000,
    statement_timeout: 8000,
    ssl: local && !ca ? false : { rejectUnauthorized: true, ca },
  })
  pool.on("error", () => console.warn("An idle Opener database connection closed unexpectedly."))
  return pool
}

export async function transaction<T>(pool: Pool, run: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect()
  try {
    await client.query("begin")
    const result = await run(client)
    await client.query("commit")
    return result
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
