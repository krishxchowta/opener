"use client"

import { useEffect, useState } from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { Settings, X } from "lucide-react"
import type { Stage, UsageSummary } from "@/lib/usage"

const stageNames: Record<Stage, string> = {
  website: "Website extraction",
  company: "Company analysis",
  founder: "Founder identification",
  email: "Email discovery and verification",
  revenue: "Revenue qualification",
  opener: "Opener generation and refinement",
}
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 4 })
const integer = new Intl.NumberFormat("en-IN")
const month = new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" })

export function UsageSettings({ publicDemo = false }: { publicDemo?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="icon-text-button settings-trigger" type="button" aria-label="Settings" title="Settings"><Settings size={19} /></Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="settings-backdrop" />
        <Dialog.Content className="settings-panel glass-panel">
          <header className="settings-header">
            <div>
              <Dialog.Title>{publicDemo ? "Settings" : "Budget and usage"}</Dialog.Title>
              <Dialog.Description>{publicDemo ? "Public demo settings" : "Opener’s spending limit and recorded API usage."}</Dialog.Description>
            </div>
            <Dialog.Close className="sources-close" aria-label="Close settings"><X size={18} /></Dialog.Close>
          </header>
          {open && (publicDemo ? <DemoSettings /> : <UsageDetails />)}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function DemoSettings() {
  const [token, setToken] = useState("")
  const [credential, setCredential] = useState("")
  return <div className="settings-content">
    <p className="settings-note">Research and refinements share a demo limit. You can review and copy drafts without sending email from Opener.</p>
    <details>
      <summary>Administrator access</summary>
      <form onSubmit={event => { event.preventDefault(); setCredential(token.trim()); setToken("") }}>
        <label>Administrator token <input type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="off" required minLength={32} maxLength={256} /></label>
        <button type="submit">View usage</button>
      </form>
      {credential && <UsageDetails token={credential} />}
    </details>
  </div>
}

function UsageDetails({ token }: { token?: string } = {}) {
  const [usage, setUsage] = useState<UsageSummary | null>(null)
  const [error, setError] = useState(false)
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    fetch("/api/usage", { signal: controller.signal, cache: "no-store", headers: token ? { Authorization: `Bearer ${token}` } : undefined })
      .then(async response => {
        if (!response.ok) throw new Error("Usage unavailable")
        setUsage(await response.json())
        setError(false)
      })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [version, token])
  if (error) return <div role="alert" className="settings-message">{token ? "Usage access was denied or is unavailable." : "Usage history is unavailable."} <button type="button" onClick={() => { setError(false); setVersion(value => value + 1) }}>Retry</button></div>
  if (!usage) return <p role="status" className="settings-message">Loading recorded usage…</p>
  const percent = usage.budget ? 100 * usage.spent / usage.budget : 0
  const availablePercent = usage.budget ? 100 * usage.remaining / usage.budget : 0
  const amount = (value: number | null) => value == null ? "—" : currency.format(value)
  return (
    <div className="settings-content">
      <div className="settings-period"><span>{month.format(new Date(`${usage.period}-01T00:00:00Z`))} · UTC · INR</span><button type="button" onClick={() => setVersion(value => value + 1)}>Refresh</button></div>
      <div className="settings-budget"><span>{amount(usage.spent)} consumed</span><span>{percent.toFixed(2)}%</span></div>
      <progress value={Math.min(100, percent)} max={100} aria-label="Budget used" />
      {availablePercent <= 15 && <p className="settings-warning" role="status">{usage.exceeded ? "Recorded charges exceed the current budget. Additional paid processing is blocked." : usage.remaining > 0 ? "Available budget is running low." : "No budget is available for additional paid processing."}</p>}
      <dl>
        <div><dt>Allocated budget</dt><dd>{amount(usage.budget)}</dd></div>
        <div><dt>Remaining budget</dt><dd>{amount(usage.remaining)}</dd></div>
        <div><dt>Confirmed charges</dt><dd>{amount(Math.max(0, usage.spent - usage.estimated))}</dd></div>
        <div><dt>Estimated charges</dt><dd>{amount(usage.estimated)}</dd></div>
        <div><dt>Outstanding reservations</dt><dd>{amount(usage.held)}</dd></div>
        <div><dt>Maximum per workflow</dt><dd>{amount(usage.maxWorkflow)}</dd></div>
      </dl>
      <dl>
        <div><dt>Completed research workflows</dt><dd>{integer.format(usage.completed)}</dd></div>
        <div><dt>Input / output tokens</dt><dd>{integer.format(usage.input)} / {integer.format(usage.output)}</dd></div>
        {usage.cached > 0 && <div><dt>Cached input tokens</dt><dd>{integer.format(usage.cached)}</dd></div>}
        <div><dt>Average completed workflow</dt><dd>{amount(usage.average)}</dd></div>
        <div><dt>Most recent completed workflow</dt><dd>{amount(usage.latest)}</dd></div>
        <div><dt>AI inference</dt><dd>{amount(usage.inference)}</dd></div>
        {usage.other > 0 && <div><dt>Other API costs</dt><dd>{amount(usage.other)}</dd></div>}
      </dl>
      {usage.stages.length > 0 && <>
        <h3>Cost by stage</h3>
        <dl>{usage.stages.map(item => <div key={item.stage}><dt>{stageNames[item.stage]}</dt><dd>{amount(item.cost)}</dd></div>)}</dl>
      </>}
      <p className="settings-note">This is an application budget. Provider balances are managed in their own accounts.</p>

    </div>
  )
}
