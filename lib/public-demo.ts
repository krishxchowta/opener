import { createHmac, timingSafeEqual, createHash } from "node:crypto"
import { isIP } from "node:net"
import { database, transaction } from "./database"

export function isPublicDemo() {
  return process.env.VERCEL === "1" || process.env.OPENER_PUBLIC_DEMO === "1"
}

export function mayReadOperations(request?: Request) {
  if (!isPublicDemo()) return true
  const expected = process.env.OPENER_ADMIN_TOKEN
  const actual = request?.headers.get("authorization")?.match(/^Bearer (\S{1,256})$/)?.[1]
  if (!expected || expected.length < 32 || !actual) return false
  const digest = (value: string) => createHash("sha256").update(value).digest()
  return timingSafeEqual(digest(expected), digest(actual))
}

export class RequestBodyError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw new RequestBodyError(415, "Send this request as JSON.")
  }
  if (Number(request.headers.get("content-length")) > maxBytes) throw new RequestBodyError(413, "This request is too large.")
  const reader = request.body?.getReader()
  if (!reader) throw new RequestBodyError(400, "Invalid JSON request.")
  try {
    const decoder = new TextDecoder()
    let count = 0
    let text = ""
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      count += chunk.value.byteLength
      if (count > maxBytes) {
        void reader.cancel().catch(() => undefined)
        throw new RequestBodyError(413, "This request is too large.")
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } catch (error) {
    if (error instanceof RequestBodyError) throw error
    throw new RequestBodyError(400, "Invalid JSON request.")
  } finally { reader.releaseLock() }
}

export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin")
  return (!origin || origin === new URL(request.url).origin) && request.headers.get("sec-fetch-site") !== "cross-site"
}

export function demoSetting(name: string, fallback: number, maximum: number) {
  const value = process.env[name]?.trim()
  const amount = value ? Number(value) : fallback
  return Number.isFinite(amount) && amount >= 0 ? Math.min(amount, maximum) : fallback
}

const windowMs = 15 * 60_000
const dayMs = 86_400_000
export async function checkDemoQuota(request: Request): Promise<Response | undefined> {
  if (!isPublicDemo()) return
  const secret = process.env.OPENER_DEMO_SECRET
  if (!secret || secret.length < 32) return Response.json({ error: "The public demo is temporarily unavailable." }, { status: 503 })
  const forwarded = process.env.VERCEL === "1" ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() : undefined
  const client = forwarded && isIP(forwarded) ? forwarded : "shared"
  const now = Date.now()
  const limits = [
    [`demo-client:${Math.floor(now / windowMs)}:${client}`, Math.floor(demoSetting("OPENER_DEMO_CLIENT_LIMIT", 4, 20)), (Math.floor(now / windowMs) + 1) * windowMs],
    [`demo-day:${Math.floor(now / dayMs)}`, Math.floor(demoSetting("OPENER_DEMO_DAILY_LIMIT", 20, 100)), (Math.floor(now / dayMs) + 1) * dayMs],
  ] as const
  try {
    const pool = database()
    if (!pool) throw new Error("Demo storage unavailable")
    const retry = await transaction(pool, async db => {
      // Serialise the two small counters across instances. Existing cache retention removes expired windows.
      await db.query("select pg_advisory_xact_lock(103276215, 6)")
      const keys = limits.map(([key]) => createHmac("sha256", secret).update(key).digest("hex"))
      const { rows } = await db.query<{ cache_key: string; payload: { count: number } }>(
        "select cache_key, payload from opener.research_cache where kind='search' and cache_key = any($1::text[])", [keys],
      )
      const counts = limits.map((_, index) => rows.find(row => row.cache_key === keys[index])?.payload.count ?? 0)
      const blocked = limits.filter(([, cap], index) => counts[index] >= cap)
      if (blocked.length) return Math.ceil((Math.max(...blocked.map(([, , end]) => end)) - now) / 1000)
      for (const [index, [, , end]] of limits.entries()) {
        await db.query(`insert into opener.research_cache(kind,cache_key,payload,expires_at) values('search',$1,$2,$3)
          on conflict(kind,cache_key) do update set payload=excluded.payload,expires_at=excluded.expires_at`,
        [keys[index], JSON.stringify({ count: counts[index] + 1 }), new Date(end)])
      }
      return 0
    })
    if (retry) return Response.json({ error: retry > 15 * 60 ? "The demo has reached today’s research limit. Try tomorrow." : "You’ve reached the demo limit. Try again in a few minutes." },
      { status: 429, headers: { "Retry-After": String(retry), "Cache-Control": "no-store" } })
  } catch {
    return Response.json({ error: "The public demo is temporarily unavailable. Try again shortly." }, { status: 503 })
  }
}

type SignedSource = { id: string; url: string; content: string }
function refineSignature(secret: string, expires: number, sources: SignedSource[]) {
  return createHmac("sha256", secret).update(JSON.stringify(["refine-v1", expires, sources.map(source => [source.id, source.url, source.content])])).digest("base64url")
}

export function issueDemoRefineGrant(sources: SignedSource[]) {
  const secret = process.env.OPENER_DEMO_SECRET
  if (!isPublicDemo() || !secret || secret.length < 32) return undefined
  const expires = Date.now() + 2 * 60 * 60_000
  return `${expires}.${refineSignature(secret, expires, sources)}`
}

export function acceptsDemoRefineGrant(grant: string | undefined, sources: SignedSource[]) {
  if (!isPublicDemo()) return true
  const secret = process.env.OPENER_DEMO_SECRET
  if (!secret || secret.length < 32 || !grant) return false
  const match = /^(\d{13})\.([\w-]{43})$/.exec(grant)
  if (!match || Number(match[1]) <= Date.now()) return false
  return timingSafeEqual(Buffer.from(match[2]), Buffer.from(refineSignature(secret, Number(match[1]), sources)))
}
