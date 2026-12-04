const nonCompanyHosts = [
  "linkedin.com", "facebook.com", "instagram.com", "tiktok.com", "youtube.com", "youtu.be",
  "x.com", "twitter.com", "bit.ly", "tinyurl.com", "t.co", "linktr.ee", "maps.app.goo.gl",
  "docs.google.com", "drive.google.com", "forms.gle",
]
const documentPath = /\.(?:pdf|docx?|xlsx?|pptx?|csv|zip|rar|exe|dmg|png|jpe?g|gif|svg|webp|mp[34])\/?$/i

export function companyWebsiteInput(input: string): { url: URL; error?: never } | { error: string; url?: never } {
  const raw = input.trim()
  if (!raw) return { error: "Enter a company website." }
  if (/\s|[\\<>]/u.test(raw) || raw.startsWith("//")) {
    return { error: "Paste one company website address." }
  }
  let url: URL
  try { url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`) }
  catch { return { error: "Enter a valid company website, such as bannerbear.com." } }
  if (/^[a-z][a-z\d+.-]*:/i.test(raw) && !/^https?:\/\//i.test(raw)) {
    return { error: "Use a public HTTP or HTTPS company website." }
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "")
  if (url.username || url.password || url.port ||
      !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+(?:xn--[a-z\d-]+|[a-z]{2,63})$/i.test(host) ||
      /\.(?:local|internal|test|invalid|localhost|example|lan|home)$/i.test(host)) {
    return { error: "Use a public company domain without credentials or a custom port." }
  }
  if (nonCompanyHosts.some(domain => host === domain || host.endsWith(`.${domain}`)) ||
      /^(?:www\.)?google\.[a-z.]+$/i.test(host) && /^\/(?:search|url|maps)(?:\/|$)/i.test(url.pathname)) {
    return { error: "Paste the company’s own website instead of a social, search, shared document, or shortened link." }
  }
  if (documentPath.test(url.pathname)) return { error: "Paste a company web page instead of a file link." }
  url.hash = ""
  return { url }
}
