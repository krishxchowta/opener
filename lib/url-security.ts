import dns from "node:dns/promises"
import net from "node:net"
import { request as requestHttp } from "node:http"
import { request as requestHttps } from "node:https"
import { Readable } from "node:stream"

const BLOCKED_HOSTS = new Set(["localhost", "localhost.localdomain", "metadata.google.internal"])

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UnsafeUrlError"
  }
}

export function isPrivateIp(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b, c] = address.split(".").map(Number)
    return a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2) || b === 88 && c === 99)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) ||
      (a === 203 && b === 0 && c === 113) ||
      (a >= 224)
  }

  if (net.isIPv6(address)) {
    if (address.includes("%")) return true
    const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1).toLowerCase()
    if (normalized.startsWith("64:ff9b::")) {
      const chunks = normalized.slice("64:ff9b::".length).split(":")
      const [high, low] = chunks.length === 1 ? [0, parseInt(chunks[0], 16)] : chunks.map(chunk => parseInt(chunk, 16))
      return !Number.isFinite(high + low) || isPrivateIp([high >> 8, high & 255, low >> 8, low & 255].join("."))
    }
    return !/^[23][0-9a-f]{3}:/i.test(normalized) ||
      /^2001:(?:db8|0|2|10|20):|^2002:|^3fff:/i.test(normalized)
  }
  return true
}

export function normalizeSubmittedUrl(input: string) {
  const raw = input.trim()
  if (!raw) throw new UnsafeUrlError("Enter a company website URL.")
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
  let url: URL
  try {
    url = new URL(withProtocol)
  } catch {
    throw new UnsafeUrlError("That does not look like a valid website address.")
  }

  if (!['http:', 'https:'].includes(url.protocol)) throw new UnsafeUrlError("Only http and https websites are supported.")
  if (url.username || url.password) throw new UnsafeUrlError("Website URLs cannot include credentials.")
  url.hash = ""
  url.hostname = url.hostname.toLowerCase()
  if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) url.port = ""
  return url
}

export async function assertPublicUrl(url: URL) {
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) {
    throw new UnsafeUrlError("Use a public HTTP or HTTPS URL on a standard port without credentials.")
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase()
  if (BLOCKED_HOSTS.has(hostname) || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new UnsafeUrlError("Private or local network addresses are not allowed.")
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) throw new UnsafeUrlError("Private or reserved IP addresses are not allowed.")
    return { address: hostname, family: net.isIP(hostname) }
  }
  let records: { address: string; family: number }[]
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true })
  } catch {
    throw new UnsafeUrlError("The website hostname could not be resolved.")
  }
  if (!records.length || records.some(record => isPrivateIp(record.address))) {
    throw new UnsafeUrlError("The website resolves to a private or reserved network address.")
  }
  return records[0]
}

export async function fetchPublicPage(url: URL, signal: AbortSignal) {
  const target = await assertPublicUrl(url)
  signal.throwIfAborted()
  return new Promise<Response>((resolve, reject) => {
    const request = (url.protocol === "https:" ? requestHttps : requestHttp)(url, {
      signal,
      agent: false,
      family: target.family,
      lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "OpenerResearch/1.0" },
    }, incoming => {
      const status = incoming.statusCode ?? 502
      const headers = new Headers()
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (value != null) headers.set(key, Array.isArray(value) ? value.join(", ") : value)
      }
      if (status < 200 || [204, 205, 304].includes(status) || status >= 300) {
        incoming.destroy()
        resolve(new Response(null, { status, headers }))
      } else {
        resolve(new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, headers }))
      }
    })
    request.once("error", reject)
    request.end()
  })
}

export function canonicalUrl(url: URL) {
  url.hash = ""
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_.+|gclid|fbclid|msclkid)$/i.test(key)) url.searchParams.delete(key)
  }
  url.searchParams.sort()
  if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "")
  return url.toString()
}
