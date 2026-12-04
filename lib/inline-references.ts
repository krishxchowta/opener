type TextPart = { kind: "text" | "company"; text: string }
type LinkPart = { kind: "link"; text: string; href: string }
type Part = TextPart | LinkPart

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const webPrefix = String.raw`(?:https?:\/\/|www\.)`
const markdown = String.raw`\[([^\[\]\r\n]{1,160})\]\((https?:\/\/(?:[^\s<>()]+|\([^\s<>()]*\))+)\)`

function trimLink(value: string) {
  let text = value.replace(/[.,!?;:]+$/, "")
  for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]] as const) {
    while (text.endsWith(close) && text.split(close).length > text.split(open).length) text = text.slice(0, -1)
  }
  return text.replace(/[.,!?;:]+$/, "")
}

function httpUrl(value: string) {
  try {
    const parsed = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
    if (!parsed.hostname.includes(".") || parsed.username || parsed.password) return undefined
    return parsed.href
  } catch { return undefined }
}

export function inlineReferences(text: string, company: string, website: string, formatMarkdown = true): Part[] {
  const companyName = company.trim()
  let host = ""
  try { host = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).hostname.replace(/^www\./i, "") } catch {}
  const boundary = String.raw`(?<![\p{L}\p{N}@._-])`
  const knownHost = host.includes(".")
    ? `|${escape(host)}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])(?:[/?#][^\\s<>"'\\x60]*)?`
    : ""
  const urls = `${boundary}(?:${webPrefix}[^\\s<>"'\\x60]+${knownHost})`
  const companyPattern = companyName ? `|${boundary}${escape(companyName)}(?![\\p{L}\\p{N}@_-])` : ""
  const code = "`[^`\r\n]*`"
  const pattern = new RegExp(`${code}|${formatMarkdown ? `${markdown}|` : ""}${urls}${companyPattern}`, "giu")
  const parts: Part[] = []
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    const raw = match[0]
    if (raw.startsWith("`")) continue
    const namedCompany = raw === companyName && !/^https?:\/\/|^www\./i.test(raw) && raw.toLowerCase() !== host.toLowerCase()
    const value = match[2] ?? trimLink(raw)
    // A case-insensitive match for a company name is still ordinary prose unless the spelling matches.
    const possibleUrl = match[2] || /^https?:\/\/|^www\./i.test(value) ||
      (host && value.split(/[/?#]/)[0].toLowerCase() === host.toLowerCase())
    const href = possibleUrl ? httpUrl(value) : undefined
    if (!href && !namedCompany) continue
    if (match.index > cursor) parts.push({ kind: "text", text: text.slice(cursor, match.index) })
    if (href) parts.push({ kind: "link", text: match[1] ?? value, href })
    else parts.push({ kind: "company", text: raw })
    cursor = match.index + (match[2] || namedCompany ? raw.length : value.length)
  }
  if (cursor < text.length) parts.push({ kind: "text", text: text.slice(cursor) })
  return parts
}
