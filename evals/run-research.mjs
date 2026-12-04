// Run against a dedicated Opener instance. This calls configured research providers.
const base = process.env.OPENER_EVAL_URL || "http://127.0.0.1:3011"
const urls = process.argv.slice(2)
for (const url of urls) {
  const started = Date.now()
  const response = await fetch(`${base}/api/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(65_000),
  })
  if (!response.ok) {
    console.log(JSON.stringify({ url, status: response.status, error: await response.json() }))
    continue
  }
  const events = (await response.text()).split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)))
  const result = events.find(event => event.type === "complete")?.result
  const contact = events.find(event => event.type === "contact")?.contact
  console.log(JSON.stringify({
    url, status: response.status, elapsedMs: Date.now() - started,
    workflow: result?.workflowId,
    opener: result?.research.opener, company: result?.research.companyName,
    citations: result?.research.citations,
    pages: result?.sources.map(page => ({ url: page.url, provider: page.provider, cacheHit: page.cacheHit })),
    usage: result?.metrics,
    founder: contact?.founder?.name ?? null, founderSources: contact?.founder?.sources.map(source => source.url),
    recipient: contact?.recipient?.kind ?? null, verification: contact?.recipient?.verification,
    revenue: events.find(event => event.type === "revenue")?.result,
    stages: events.filter(event => event.type === "stage").map(({ stage, state }) => [stage, state]),
    error: events.find(event => event.type === "error"),
  }))
}
console.log(JSON.stringify({ usage: await (await fetch(`${base}/api/usage`)).json() }))
