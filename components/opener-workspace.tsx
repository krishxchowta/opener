"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import Image from "next/image"
import {
  ArrowRight, ArrowUp, ChartNoAxesColumnIncreasing, Check, ChevronDown, CircleStop, Clipboard, ExternalLink,
  Globe2, LoaderCircle, Mail, PencilLine, Plus, RefreshCw, Search,
  Sparkles, UserRound, X,
} from "lucide-react"
import * as ModelMenu from "@radix-ui/react-dropdown-menu"
import * as Dialog from "@radix-ui/react-dialog"
import type { ModelOption, ResearchStage, ResearchState, SourcePage, StreamEvent, WorkflowResult } from "@/lib/types"
import type { RevenueResult } from "@/lib/revenue"
import { UsageSettings } from "./usage-settings"
import { selectExcerpt } from "@/lib/excerpts"
import { stripCitationMarkers } from "@/lib/citation-markers"
import { inlineReferences } from "@/lib/inline-references"
import { companyWebsiteInput } from "@/lib/company-website"
import { composeEmailDraft } from "@/lib/email-draft"
import { CHAT_SESSION_KEY, type ChatMessage, type ChatSession, type OpenerLines } from "@/lib/chat-session"
import type { ContactDiscovery, MailboxVerdict } from "@/lib/contact-types"

type Phase = "idle" | "researching" | "result"
type EmailDraft = { subject: string; body: string }
type DisplaySource = Omit<SourcePage, "content"> & { content?: string }
type IntegrationStatus = { hunter: boolean; firecrawl: boolean; aicredits: boolean }
const stageLabels: Record<ResearchStage, string> = {
  website: "Analysing website", company: "Understanding company", founder: "Identifying founder",
  email: "Finding professional email", revenue: "Qualifying revenue",
  opener: "Crafting your opener", final: "Finalising results",
}
type StageActivity = Partial<Record<ResearchStage, { state: ResearchState; message?: string }>>

export default function OpenerWorkspace({ publicDemo = false }: { publicDemo?: boolean }) {
  const [phase, setPhase] = useState<Phase>("idle")
  const [url, setUrl] = useState("")
  const [modelChoice, setModelChoice] = useState("auto")
  const [models, setModels] = useState<ModelOption[]>([])
  const [cloudConfigured, setCloudConfigured] = useState(true)
  const [integrations, setIntegrations] = useState<IntegrationStatus | null>(null)
  const [researchStatus, setResearchStatus] = useState("")
  const [activity, setActivity] = useState<StageActivity>({})
  const [revenue, setRevenue] = useState<RevenueResult | null>(null)
  const [liveSources, setLiveSources] = useState<DisplaySource[]>([])
  const [result, setResult] = useState<WorkflowResult | null>(null)
  const [lines, setLines] = useState<OpenerLines>(["", "", ""])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [pendingRequest, setPendingRequest] = useState("")
  const [restored, setRestored] = useState(false)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [instruction, setInstruction] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [refining, setRefining] = useState(false)
  const [emailDraft, setEmailDraft] = useState<EmailDraft | null>(null)
  const [contact, setContact] = useState<ContactDiscovery | null>(null)
  const [contactPending, setContactPending] = useState(false)
  const researchAbortRef = useRef<AbortController | null>(null)
  const [showLocal, setShowLocal] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const feedEnd = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(CHAT_SESSION_KEY)
      if (raw) {
        const saved = JSON.parse(raw) as ChatSession
        if (saved.result?.research && Array.isArray(saved.lines) && Array.isArray(saved.messages)) {
          setUrl(saved.url)
          setResult(saved.result)
          setLines(saved.lines)
          setMessages(saved.messages)
          setContact(saved.contact ?? null)
          setRevenue(saved.revenue ?? null)
          setPhase("result")
        }
      }
    } catch {
      // The workspace still works when storage is unavailable.
    }
    setRestored(true)
  }, [])

  useEffect(() => {
    if (!restored) return
    try {
      if (phase === "result" && result) {
        const session: ChatSession = { url, result, lines, messages, contact: contact ?? undefined, revenue: revenue ?? undefined }
        sessionStorage.setItem(CHAT_SESSION_KEY, JSON.stringify(session))
      } else {
        sessionStorage.removeItem(CHAT_SESSION_KEY)
      }
    } catch {
      // Keep the current conversation in memory.
    }
  }, [restored, phase, result, url, lines, messages, contact, revenue])

  useEffect(() => {
    if (messages.length > 1 || pendingRequest) feedEnd.current?.scrollIntoView({ block: "end" })
  }, [messages.length, pendingRequest])

  const loadedMenus = useRef({ models: false, integrations: false })
  function loadModels(open: boolean) {
    if (!open || loadedMenus.current.models) return
    loadedMenus.current.models = true
    void fetch("/api/models").then(async response => {
      if (!response.ok) throw new Error("Models unavailable")
      const payload = await response.json()
      setModels(payload.models || [])
      setCloudConfigured(payload.configured !== false)
    }).catch(() => { loadedMenus.current.models = false })
  }

  function loadIntegrations(open: boolean) {
    if (!open || loadedMenus.current.integrations) return
    loadedMenus.current.integrations = true
    void fetch("/api/integrations").then(async response => {
      if (!response.ok) throw new Error("Integrations unavailable")
      setIntegrations(await response.json())
    }).catch(() => { loadedMenus.current.integrations = false })
  }

  const selected = useMemo(() => {
    if (modelChoice === "local") return { provider: "ollama" as const, model: undefined }
    if (modelChoice === "auto") return { provider: "auto" as const, model: undefined }
    return { provider: "aicredits" as const, model: modelChoice }
  }, [modelChoice])

  async function startResearch() {
    if (!url.trim() || phase === "researching" || !companyWebsiteInput(url).url) return
    setError(null)
    setResult(null)
    setEmailDraft(null)
    setContact(null)
    setRevenue(null)
    setActivity({})
    setContactPending(true)
    setResearchStatus("Checking what’s already available")
    setLiveSources([])
    setPhase("researching")
    const controller = new AbortController()
    researchAbortRef.current = controller
    let receivedOpener = false
    try {
      const response = await fetch("/api/research", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, provider: selected.provider, model: selected.model, prioritizeFounderEmail: true }),
      })
      if (!response.ok || !response.body) {
        const payload = await response.json().catch(() => ({}))
        throw new Error(payload.error || "Research could not start.")
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      while (true) {
        const { done, value } = await reader.read()
        if (researchAbortRef.current !== controller) return
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split("\n\n")
        buffer = parts.pop() || ""
        for (const part of parts) {
          const dataLine = part.split("\n").find(line => line.startsWith("data: "))
          if (!dataLine) continue
          const event = JSON.parse(dataLine.slice(6)) as StreamEvent
          if (event.type === "status") setResearchStatus(event.message)
          if (event.type === "stage") {
            setActivity(current => ({ ...current, [event.stage]: { state: event.state, message: event.message } }))
            if (event.state === "processing") setResearchStatus(event.message ?? stageLabels[event.stage])
          }
          if (event.type === "revenue") setRevenue(event.result)
          if (event.type === "source") {
            const source = event.source
            setLiveSources(current => current.some(item => item.id === source.id) ? current : [...current, source])
          }
          if (event.type === "error") throw new Error(event.message)
          if (event.type === "contact") {
            setContact(event.contact)
            setContactPending(false)
          }
          if (event.type === "complete") {
            receivedOpener = true
            setResult(event.result)
            setLines(event.result.research.opener)
            setMessages([{ id: crypto.randomUUID(), kind: "opener", lines: event.result.research.opener }])
            setPhase("result")
          }
        }
      }
      if (!receivedOpener) throw new Error("The research connection ended early. Try again.")
    } catch (caught) {
      if (researchAbortRef.current !== controller || receivedOpener) return
      if (controller.signal.aborted) setError("Research stopped. Nothing was generated.")
      else setError(requestErrorMessage(caught, "Research"))
      setPhase("idle")
      setSourcesOpen(false)
    } finally {
      if (researchAbortRef.current === controller) {
        researchAbortRef.current = null
        setContactPending(false)
        setActivity(current => Object.fromEntries(Object.entries(current).map(([stage, item]) =>
          [stage, item?.state === "processing" ? { ...item, state: "failed" } : item])))
      }
    }
  }

  async function refine(mode: "refine" | "explain" | "email" = "refine", directInstruction?: string) {
    if (!result || refining) return
    if (mode === "email") {
      setEmailDraft(composeEmailDraft(lines))
      setInstruction("")
      return
    }
    const requested = directInstruction || instruction.trim() || "Give me a different conversation angle."
    const controller = new AbortController()
    abortRef.current = controller
    setRefining(true)
    setPendingRequest(requested)
    setError(null)
    try {
      const response = await fetch("/api/refine", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instruction: requested,
          mode,
          provider: selected.provider,
          model: selected.model,
          currentOpener: lines,
          demoRefineGrant: result.demoRefineGrant,
          research: result.research,
          sources: result.sources,
          previousRefinements: messages.flatMap(message => message.kind === "request" && message.mode === "refine" ? [message.text] : []).slice(-6),
        }),
      })
      const payload = await response.json()
      if (abortRef.current !== controller) return
      if (!response.ok) throw new Error(payload.error || "Refinement failed.")
      const request: ChatMessage = { id: crypto.randomUUID(), kind: "request", mode, text: requested }
      if (mode === "explain") {
        const reply: ChatMessage = { id: crypto.randomUUID(), kind: "explanation", text: payload.data.explanation }
        setMessages(current => [...current, request, reply])
      } else {
        const updated = payload.data as WorkflowResult["research"]
        const reply: ChatMessage = { id: crypto.randomUUID(), kind: "opener", lines: updated.opener }
        setMessages(current => {
          const previousOpener = current.findLastIndex(message => message.kind === "opener")
          return [...current.map((message, index) => index === previousOpener ? { ...message, lines } : message), request, reply]
        })
        setResult(current => current ? { ...current, research: updated, cached: false } : current)
        setLines(updated.opener)
      }
      setInstruction("")
    } catch (caught) {
      if (!controller.signal.aborted && abortRef.current === controller) {
        setError(requestErrorMessage(caught, "Refinement", " Your opener is still here."))
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setRefining(false)
        setPendingRequest("")
      }
    }
  }

  function reset() {
    researchAbortRef.current?.abort()
    researchAbortRef.current = null
    abortRef.current?.abort()
    abortRef.current = null
    setPhase("idle")
    setResult(null)
    setResearchStatus("")
    setActivity({})
    setRevenue(null)
    setLiveSources([])
    setLines(["", "", ""])
    setError(null)
    setMessages([])
    setPendingRequest("")
    setSourcesOpen(false)
    setEmailDraft(null)
    setContact(null)
    setContactPending(false)
    setInstruction("")
    setRefining(false)
    setUrl("")
  }

  async function copyOpener() {
    try {
      await navigator.clipboard.writeText(lines.map(stripCitationMarkers).join("\n"))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      setError("Clipboard access is unavailable. Select the opener text to copy it.")
    }
  }

  function submitComposer() {
    if (phase === "result") {
      if (!instruction.trim()) return
      const lower = instruction.toLowerCase()
      if (/compose|complete email|full email/.test(lower)) void refine("email")
      else if (/explain|why.*relevant/.test(lower)) void refine("explain")
      else void refine("refine")
    } else void startResearch()
  }

  const latestOpenerId = messages.findLast(message => message.kind === "opener")?.id
  const availableSources = result?.sources ?? liveSources

  return (
    <Dialog.Root open={sourcesOpen} onOpenChange={setSourcesOpen}>
    <main className={`opener-shell${phase === "idle" ? "" : " active"}`}>
      <AmbientField />
      <header className="topbar">
        <button className="wordmark" onClick={reset} aria-label="Opener home">
          <span className="wordmark-mark" aria-hidden="true"><span /></span>
          Opener
        </button>
        <div className="topbar-actions">
          {phase !== "idle" && <button className="icon-text-button" onClick={reset}><Plus size={15} /> New chat</button>}
          <UsageSettings publicDemo={publicDemo} />
        </div>
      </header>

      <section className={`workspace ${phase}`}>
        {phase === "idle" && (
          <div className="hero-copy">
            <p className="eyebrow">Founder outreach</p>
            <h1>Make the first line <em>count.</em></h1>
            <p className="hero-subtitle">Enter a company website. Get a three-line cold email opener grounded in what the company actually says.</p>
          </div>
        )}

        {phase !== "idle" && (
          <div className="workspace-feed">
            {phase === "researching" && (
              <div className="research-stage">
                <div className="research-indicator" aria-hidden="true"><LoaderCircle size={23} className="spin" /></div>
                <p className="eyebrow">Researching {displayHost(url)}</p>
                <h2 role="status">{researchStatus}</h2>
                <ResearchActivity activity={activity} />
              </div>
            )}
            {phase === "result" && result && (
              <div className="chat-thread">
                <div className="chat-user"><p><HighlightedReferences text={url} company="" website={url} /></p></div>
                {messages.map(message => {
                  if (message.kind === "request") return <div className="chat-user" key={message.id}><p><HighlightedReferences text={message.text} company={result.research.companyName} website={url} /></p></div>
                  if (message.kind === "explanation") return <p className="chat-explanation glass-panel" key={message.id}><HighlightedReferences text={message.text} company={result.research.companyName} website={url} /></p>
                  if (message.id !== latestOpenerId) return (
                    <div className="chat-prior glass-panel" key={message.id}>
                      <p className="chat-prior-label">Earlier opener</p>
                      {message.lines.map((line, index) => <p className="chat-prior-line" key={index}><HighlightedReferences text={line} company={result.research.companyName} website={url} /></p>)}
                    </div>
                  )
                  return (
                    <ResultView
                      key={message.id}
                      result={result}
                      website={url}
                      lines={lines}
                      onLineChange={(index, value) => setLines(current => current.map((line, lineIndex) => lineIndex === index ? value.replace(/[\r\n]+/g, " ") : line) as OpenerLines)}
                      onCopy={copyOpener}
                      copied={copied}
                      onRefine={(text) => void refine("refine", text)}
                      onExplain={() => void refine("explain", "Explain why this company and angle are relevant.")}
                      onEmail={() => void refine("email")}
                      refining={refining}
                    />
                  )
                })}
                {pendingRequest && <>
                  <div className="chat-user"><p>{pendingRequest}</p></div>
                  <p className="chat-pending" role="status"><LoaderCircle size={15} className="spin" /> Working on your follow-up</p>
                </>}
                <div ref={feedEnd} />
                {(contact || contactPending || revenue) && <section className="company-research" aria-label="Company research">
                  <h2>Company research</h2>
                  <ContactEvidence contact={contact} pending={contactPending} />
                  {revenue && <RevenueQualification result={revenue} />}
                </section>}
                {(contactPending || Object.values(activity).some(item => ["processing", "partial", "failed"].includes(item?.state ?? ""))) && <ResearchActivity activity={activity} supplementary />}
                {Object.values(activity).some(item => item?.message && item.state !== "processing") && <p className="activity-note" role="status">{Object.values(activity).find(item => item?.message && item.state !== "processing")?.message}</p>}
              </div>
            )}
          </div>
        )}

        <Composer
          phase={phase}
          url={url}
          setUrl={setUrl}
          instruction={instruction}
          setInstruction={setInstruction}
          modelChoice={modelChoice}
          setModelChoice={(value) => { setModelChoice(value); if (value === "local") setShowLocal(true) }}
          models={models}
          onModelsOpen={loadModels}
          publicDemo={publicDemo}
          cloudConfigured={cloudConfigured}
          onSubmit={submitComposer}
          onStop={() => (phase === "researching" ? researchAbortRef : abortRef).current?.abort()}
          busy={phase === "researching" || refining}
          integrationsControl={<IntegrationsMenu publicDemo={publicDemo} onOpen={loadIntegrations} status={integrations} hasDraft={Boolean(result) && !refining} onOpenDraft={() => void refine("email")} onOpenLocal={() => setShowLocal(true)} />}
          sourcesControl={phase !== "idle" && <SourcesTrigger sources={availableSources} researching={phase === "researching"} />}
        />

        {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={() => setError(null)} aria-label="Dismiss error"><X size={16} /></button></div>}
        {emailDraft && <EmailComposer
          draft={emailDraft} publicDemo={publicDemo} companyName={result?.research.companyName ?? ""}
          contact={contact}
          contactPending={contactPending}
          onChange={setEmailDraft}
          onClose={() => setEmailDraft(null)}
          onMailboxChecked={(token, mailbox) => setContact(current => {
            if (!current?.recipient || current.verificationToken !== token) return current
            return { ...current, mailbox }
          })}
        />}
      </section>

      <footer className="site-footer">
        <span>Drafts only. You decide what to send.</span>
      </footer>
      {showLocal && <LocalSetup onClose={() => setShowLocal(false)} />}
      <SourcesDialog sources={availableSources} research={result?.research} />
    </main>
    </Dialog.Root>
  )
}

function Composer(props: {
  phase: Phase
  url: string
  setUrl: (value: string) => void
  instruction: string
  setInstruction: (value: string) => void
  modelChoice: string
  setModelChoice: (value: string) => void
  models: ModelOption[]
  publicDemo: boolean
  onModelsOpen: (open: boolean) => void
  cloudConfigured: boolean
  onSubmit: () => void
  onStop: () => void
  busy: boolean
  sourcesControl?: React.ReactNode
  integrationsControl?: React.ReactNode
}) {
  const isContext = props.phase === "result"
  const [pasteCount, setPasteCount] = useState(0)
  const feedbackId = useId()
  const website = !isContext && props.url.trim() ? companyWebsiteInput(props.url) : undefined
  const invalid = Boolean(website?.error)
  const value = isContext ? props.instruction : props.url
  const setValue = isContext ? props.setInstruction : props.setUrl
  return (
    <div className="composer-wrap">
      <div className="composer-focus-ring" />
      <div className="composer">
        <div className="composer-leading" aria-hidden="true">{isContext ? <Sparkles size={18} /> : <Globe2 size={18} />}</div>
        <div className={website?.url ? "company-url-slot" : undefined}>
          <div className={website?.url ? "company-url-chip" : undefined}>
            {website?.url && <span className="company-url-width" aria-hidden="true">{value}</span>}
            {website?.url && pasteCount > 0 && <span key={pasteCount} className="composer-link-wipe" aria-hidden="true" />}
            <textarea
              rows={website?.url ? 1 : 2}
              wrap={website?.url ? "off" : "soft"}
              maxLength={isContext ? 1000 : 2048}
              value={value}
              inputMode={isContext ? "text" : "url"}
              spellCheck={isContext}
              autoCapitalize={isContext ? "sentences" : "none"}
              className={website?.url ? "company-url-input" : invalid ? "company-url-invalid" : undefined}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? feedbackId : undefined}
              onChange={event => setValue(event.target.value)}
              onPaste={event => {
                if (isContext || props.busy) return
                const pasted = event.clipboardData.getData("text/plain").trim()
                if (!pasted) return
                event.preventDefault()
                setValue(pasted.slice(0, 2048))
                setPasteCount(count => count + 1)
              }}
              onKeyDown={event => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  if (!props.busy && !invalid) props.onSubmit()
                }
              }}
              placeholder={isContext ? "Refine this opener…" : "e.g. company.com"}
              readOnly={props.phase === "researching"}
              aria-label={isContext ? "Refine this opener" : "Company website URL"}
            />
          </div>
        </div>
        <div className="composer-toolbar">
          {props.integrationsControl}
          <ModelPicker publicDemo={props.publicDemo} onOpen={props.onModelsOpen} choices={props.models} value={props.modelChoice} onChange={props.setModelChoice} configured={props.cloudConfigured} disabled={props.busy} />
          {props.sourcesControl}

        </div>
        <button
          className={props.phase === "idle" ? "submit-button submit-research" : "submit-button"}
          disabled={(!value.trim() || invalid) && !props.busy}
          onClick={props.busy ? props.onStop : props.onSubmit}
          aria-label={props.busy ? "Stop" : isContext ? "Send refinement" : "Research company"}
        >
          {props.busy ? <CircleStop size={18} /> : props.phase === "idle" ? <>Research company <ArrowRight size={16} /></> : <ArrowUp size={19} />}
        </button>
      </div>
      {invalid && <p className="company-url-feedback" id={feedbackId} aria-live="polite">{website?.error}</p>}
    </div>
  )
}

function HighlightedReferences({ text, company, website, interactive = true }: {
  text: string; company: string; website: string; interactive?: boolean
}) {
  return <>{inlineReferences(text, company, website, interactive).map((part, index) => {
    if (part.kind === "text") return part.text
    if (part.kind === "link" && interactive) {
      return <a key={index} className="reference-chip reference-link" href={part.href} target="_blank" rel="noreferrer">{part.text}</a>
    }
    return <span key={index} className="reference-chip">{part.text}</span>
  })}</>
}

const integrationLogoFiles = {
  hunter: "hunter.png",
  firecrawl: "firecrawl.png",
  aicredits: "aicredits.png",
  ollama: "ollama.png",
  gmail: "gmail.svg",
  outlook: "outlook.svg",
}

function IntegrationLogo({ brand, size = 16 }: { brand: keyof typeof integrationLogoFiles; size?: number }) {
  return <Image className="integration-logo" src={`/integrations/${integrationLogoFiles[brand]}`} alt="" width={size} height={size} unoptimized />
}

function ResearchActivity({ activity, supplementary = false }: { activity: StageActivity; supplementary?: boolean }) {
  const items = (Object.entries(activity) as [ResearchStage, NonNullable<StageActivity[ResearchStage]>][])
    .filter(([stage]) => !supplementary || ["founder", "email", "revenue", "final"].includes(stage))
  if (!items.length) return null
  const labels: Record<ResearchState, string> = {
    pending: "Pending", processing: "In progress", completed: "Complete", cached: "Reused",
    skipped: "Skipped", partial: "Partial", unavailable: "Unavailable", failed: "Could not finish",
  }
  return <details className="research-activity">
    <summary>{supplementary ? items.filter(([, item]) => item.state === "processing").map(([stage, item]) => item.message ?? stageLabels[stage]).join(" · ") || "Research activity" : "Research activity"}</summary>
    <ul>{items.map(([stage, item]) => <li key={stage}>
      <span className={`activity-dot ${item.state}`} aria-hidden="true" />
      <span>{item.state === "processing" ? item.message ?? stageLabels[stage] : stageLabels[stage]}</span>
      <small>{labels[item.state]}</small>
    </li>)}</ul>
  </details>
}

function requestErrorMessage(error: unknown, action: string, recovery = "") {
  if (error instanceof TypeError || error instanceof SyntaxError) {
    return `${action} could not get a complete response. Try again.${recovery}`
  }
  return error instanceof Error ? error.message : `${action} failed. Try again.${recovery}`
}

function ContactEvidence({ contact, pending }: { contact: ContactDiscovery | null; pending: boolean }) {
  if (!contact && !pending) return null
  const founder = contact?.founder
  const recipient = contact?.recipient
  const mailbox = contact?.mailbox
  const association = recipient?.kind === "company" ? "Company contact" : recipient?.origin === "published" ? "Published founder address" : "Founder association unconfirmed"
  const deliverability = !mailbox ? "Mailbox unchecked"
    : Date.parse(mailbox.expiresAt) <= Date.now() ? "Earlier mailbox check"
    : mailbox.status === "valid" ? "Mailbox check passed" : mailbox.status === "catch_all" ? "Catch-all domain"
    : mailbox.status === "invalid" ? "Mailbox check failed" : "Mailbox check inconclusive"
  return <details className="research-finding">
    <summary>
      <UserRound className="finding-icon" size={18} aria-hidden="true" />
      <span><strong>Founder &amp; contact</strong><small>{founder?.name ?? (pending ? "Checking public evidence" : "Founder unconfirmed")}</small></span>
      <ChevronDown className="finding-chevron" size={16} aria-hidden="true" />
    </summary>
    <div className="finding-body">
      <div className="finding-fact">
        <UserRound size={16} aria-hidden="true" />
        <div>
          <strong>{founder?.name ?? (pending ? "Checking founder evidence" : "Founder unconfirmed")}</strong>
          {founder && <p>{founder.role ?? "Founder"} · {founder.classification === "confirmed" || founder.confidence === "official" ? "Primary source" : "Corroborated"}</p>}
          {contact?.freshness === "cached" && <p>Reused evidence</p>}
          {contact?.freshness === "stale" && <p>Earlier evidence</p>}
        </div>
      </div>
      <EvidenceList title="Founder sources" sources={founder?.sources ?? []} />
      <div className="finding-fact">
        <Mail size={16} aria-hidden="true" />
        <div>
          <strong>{recipient?.email ?? (pending ? "Checking contact information" : "No professional address confirmed")}</strong>
          {recipient && <><p>{association}</p><p>{deliverability}</p></>}
        </div>
      </div>
      <EvidenceList title="Contact sources" sources={recipient?.sources ?? []} />
    </div>
  </details>
}

function EvidenceList({ title, sources }: { title: string; sources: { url: string; title: string; quote: string }[] }) {
  const distinct = [...new Map(sources.map(source => [JSON.stringify([source.url, source.quote]), source])).values()]
  if (!distinct.length) return null
  return <div className="finding-sources">
    <h3>{title}</h3>
    {distinct.map(source => (
      <figure key={JSON.stringify([source.url, source.quote])}>
        {source.quote && <blockquote>“{plainEvidence(source.quote)}”</blockquote>}
        <figcaption><a href={source.url} target="_blank" rel="noreferrer">{source.title} <ExternalLink size={12} aria-hidden="true" /></a></figcaption>
      </figure>
    ))}
  </div>
}

function plainEvidence(quote: string) {
  return quote
    .replace(/\[\\?\[\d+\\?\]\]\(https?:\/\/[^\s]+\)/g, "")
    .replace(/\[([^\]\n]+)\]\(https?:\/\/[^\s)]+\)/g, "$1")
    .trim()
}

function RevenueQualification({ result }: { result: RevenueResult }) {
  const labels = { within: "Within target range", below: "Below target range", above: "Above target range", insufficient: "Insufficient reliable evidence" }
  const metrics = {
    mrr: "Monthly recurring revenue", arr: "Annual recurring revenue", "trailing-30-day": "Trailing 30-day revenue",
    "calendar-month": "Calendar-month revenue", "monthly-total": "Monthly revenue", "annual-total": "Annual revenue",
    lifetime: "Lifetime revenue", "one-time": "One-time sales", gmv: "Gross merchandise value", profit: "Profit",
    funding: "Funding", valuation: "Valuation",
  }
  const proof = result.evidence
  const format = (value: number, currency: string) => new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: 2 }).format(value)
  const context = result.freshness === "stale" ? "Earlier evidence" : result.freshness === "cached" ? "Reused" : result.freshness === "fresh" && proof ? "Newly reviewed" : ""
  const period = proof && (proof.periodStart && proof.periodEnd ? `${proof.periodStart} to ${proof.periodEnd}` :
    proof.periodEnd ? `Period ending ${proof.periodEnd}` : proof.reportedAt ? `Reporting reference ${proof.reportedAt}` :
    proof.observedAt ? `Dashboard observed ${proof.observedAt}` : "Reporting period date unavailable")
  const historical = proof?.evidenceFreshness === "historical"
  return <details className="research-finding">
    <summary>
      <ChartNoAxesColumnIncreasing className="finding-icon" size={18} aria-hidden="true" />
      <span><strong>Revenue qualification</strong><small>{labels[result.qualification]}</small></span>
      <ChevronDown className="finding-chevron" size={16} aria-hidden="true" />
    </summary>
    <div className="finding-body">
      {context && <p>{context}</p>}
      {proof ? <>
        <p><strong className="finding-amount">{format(proof.amount, proof.currency)}
          {proof.rangeHigh !== undefined && ` to ${format(proof.rangeHigh, proof.currency)}`}
          </strong></p>
        <p>{`${proof.measurement ? metrics[proof.measurement] : `${proof.period === "annual" ? "Annual" : "Monthly"} ${proof.metric} revenue`} · ${proof.classification ?? proof.basis}`}</p>
        {proof.monthlyUsd !== null && (proof.period === "annual" || proof.currency !== "USD") &&
          <p>{format(proof.monthlyUsd, "USD")}{proof.monthlyUsdHigh != null && ` to ${format(proof.monthlyUsdHigh, "USD")}`}
            {proof.measurement === "annual-total" ? " average monthly revenue" : proof.measurement === "arr" ? " monthly recurring equivalent" : " monthly USD equivalent"}</p>}
        <p>{period}{proof.updatedAt ? ` · Source updated ${proof.updatedAt}` : proof.publishedAt && proof.publishedAt !== proof.reportedAt ? ` · Published ${proof.publishedAt}` : ""}
          {historical && " · Historical"}</p>
        {result.historicalQualification && <p>Historical comparison · {labels[result.historicalQualification]}</p>}
        {proof.classification === "payment-provider-backed" && proof.method && <p>{proof.method}</p>}
        <EvidenceList title="Revenue source" sources={[proof]} />
      </> : <p>No reliable public revenue figure was found for this company.</p>}
      {result.uncertainty === "estimate-overlaps" && <p>An estimate overlaps the target range. Current qualification is uncertain.</p>}
      {result.uncertainty === "conflicting-observations" && <p>Sources report materially different figures for the same metric and period.</p>}
      {result.references?.filter(reference => reference.url !== proof?.url).map(reference =>
        <p key={reference.url}><a href={reference.url} target="_blank" rel="noreferrer">{reference.title} <ExternalLink size={12} aria-hidden="true" /></a></p>
      )}
    </div>
  </details>
}

function IntegrationsMenu({ status, hasDraft, onOpenDraft, onOpenLocal, publicDemo, onOpen }: {
  publicDemo: boolean
  onOpen: (open: boolean) => void
  status: IntegrationStatus | null
  hasDraft: boolean
  onOpenDraft: () => void
  onOpenLocal: () => void
}) {
  const describe = (configured: boolean | undefined) => status === null ? "Status unavailable" : configured ? "Configured" : "Setup needed"
  return (
    <ModelMenu.Root modal={false} onOpenChange={onOpen}>
      <ModelMenu.Trigger className="integration-trigger" type="button" aria-label="Integrations" title="Integrations">
        <Plus size={16} aria-hidden="true" />
      </ModelMenu.Trigger>
      <ModelMenu.Portal>
        <ModelMenu.Content className="model-menu glass-panel integrations-menu" side="top" align="start" sideOffset={9} collisionPadding={14}>
          <ModelMenu.Label className="integrations-title">Integrations</ModelMenu.Label>
          <ModelMenu.Item className="model-option integration-row" disabled={!status?.hunter || !hasDraft} onSelect={onOpenDraft}>
            <IntegrationLogo brand="hunter" size={20} /><span>Hunter <small>{status?.hunter ? (publicDemo ? "Manual mailbox verification" : "Manual check · 1 attempt per day") : describe(status?.hunter)}</small></span>
          </ModelMenu.Item>
          <ModelMenu.Item className="model-option integration-row" asChild>
            <a href="https://docs.firecrawl.dev/" target="_blank" rel="noreferrer"><IntegrationLogo brand="firecrawl" size={20} /><span>Firecrawl <small>{describe(status?.firecrawl)} · research</small></span><ExternalLink size={13} aria-hidden="true" /></a>
          </ModelMenu.Item>
          <ModelMenu.Item className="model-option integration-row" asChild>
            <a href="https://aicredits.in/docs/quickstart" target="_blank" rel="noreferrer"><IntegrationLogo brand="aicredits" size={20} /><span>AICredits <small>{describe(status?.aicredits)} · cloud models</small></span><ExternalLink size={13} aria-hidden="true" /></a>
          </ModelMenu.Item>
          <ModelMenu.Separator className="model-menu-divider" />
          {!publicDemo && <ModelMenu.Item className="model-option integration-row" onSelect={onOpenLocal}>
            <IntegrationLogo brand="ollama" size={20} /><span>Ollama <small>Local model setup</small></span>
          </ModelMenu.Item>}
          <ModelMenu.Item className="model-option integration-row" disabled={!hasDraft} onSelect={onOpenDraft}>
            <span className="integration-logo-pair"><IntegrationLogo brand="gmail" size={14} /><IntegrationLogo brand="outlook" size={14} /></span><span>Email apps <small>Gmail, Outlook, default mail app</small></span>
          </ModelMenu.Item>
        </ModelMenu.Content>
      </ModelMenu.Portal>
    </ModelMenu.Root>
  )
}

function ModelPicker({ choices, value, onChange, configured, disabled, publicDemo, onOpen }: {
  publicDemo: boolean
  onOpen: (open: boolean) => void
  choices: ModelOption[]; value: string; onChange: (model: string) => void; configured: boolean; disabled: boolean
}) {
  const auto = configured ? "Auto · AICredits" : "Auto · AICredits (setup needed)"
  const local = "Local · Ollama"
  const selected = value === "local" ? local : choices.find(model => model.id === value)?.name || auto
  return (
    <ModelMenu.Root modal={false} onOpenChange={onOpen}>
      <ModelMenu.Trigger className="model-select" type="button" aria-label={`Model: ${selected}`} disabled={disabled}>
        <IntegrationLogo brand={value === "local" ? "ollama" : "aicredits"} size={14} /><span>{selected}</span><ChevronDown size={13} aria-hidden="true" />
      </ModelMenu.Trigger>
      <ModelMenu.Portal>
        <ModelMenu.Content className="model-menu glass-panel" side="top" align="start" sideOffset={9} collisionPadding={14}>
          <ModelMenu.RadioGroup value={value} onValueChange={onChange}>
            <ModelMenu.RadioItem className="model-option" value="auto"><IntegrationLogo brand="aicredits" /><span>{auto}</span><ModelMenu.ItemIndicator><Check size={15} /></ModelMenu.ItemIndicator></ModelMenu.RadioItem>
            {choices.length > 0 && <ModelMenu.Separator className="model-menu-divider" />}
            {choices.map(model => (
              <ModelMenu.RadioItem className="model-option" key={model.id} value={model.id}><Globe2 size={15} /><span>{model.name}</span><ModelMenu.ItemIndicator><Check size={15} /></ModelMenu.ItemIndicator></ModelMenu.RadioItem>
            ))}
            {!publicDemo && <><ModelMenu.Separator className="model-menu-divider" />
            <ModelMenu.RadioItem className="model-option" value="local"><IntegrationLogo brand="ollama" /><span>{local}</span><ModelMenu.ItemIndicator><Check size={15} /></ModelMenu.ItemIndicator></ModelMenu.RadioItem></>}
          </ModelMenu.RadioGroup>
        </ModelMenu.Content>
      </ModelMenu.Portal>
    </ModelMenu.Root>
  )
}

function ResultView(props: {
  result: WorkflowResult
  website: string
  lines: [string, string, string]
  onLineChange: (index: number, value: string) => void
  onCopy: () => void
  copied: boolean
  onRefine: (instruction: string) => void
  onExplain: () => void
  onEmail: () => void
  refining: boolean
}) {
  const { research } = props.result
  const firstLine = useRef<HTMLTextAreaElement>(null)
  return (
    <div className="result-stage">
      <div className="result-intro"><h2><span className="reference-chip">{research.companyName}</span></h2></div>

      <div className="writing-surface">
        <div className="writing-header">
          <span><PencilLine size={14} /> Your opener{props.result.cached ? " · Reused research" : ""}</span>
        </div>
        <div className="opener-lines">
          {props.lines.map((line, index) => (
            <div className="opener-line" key={index}>
              <span aria-hidden="true"><HighlightedReferences text={line} company={research.companyName} website={props.website} interactive={false} />{" "}</span>
              <textarea ref={index === 0 ? firstLine : undefined} value={line} onChange={event => props.onLineChange(index, event.target.value)} rows={1} readOnly={props.refining} aria-label={`Opener line ${index + 1}`} />
            </div>
          ))}
        </div>
        <div className="writing-actions">
          <button className="primary-action" onClick={props.onCopy}>{props.copied ? <Check size={15} /> : <Clipboard size={15} />}{props.copied ? "Copied" : "Copy opener"}</button>
          <button onClick={() => firstLine.current?.focus()} disabled={props.refining}><PencilLine size={15} /> Edit opener</button>
          <button title="Write a new angle using the same sources. Uses another model request." onClick={() => props.onRefine("Give me a different founder-to-founder conversation angle.")} disabled={props.refining}><RefreshCw size={15} className={props.refining ? "spin" : ""} /> Regenerate</button>
          <button onClick={props.onExplain} disabled={props.refining}><Search size={15} /> Why this angle?</button>
          <button onClick={props.onEmail} disabled={props.refining}><Mail size={15} /> Compose email</button>
        </div>
        <span className="sr-only" role="status">{props.copied ? "Opener copied to clipboard" : ""}</span>
      </div>
    </div>
  )
}

function SourcesTrigger({ sources, researching }: { sources: DisplaySource[]; researching: boolean }) {
  const sourceIcons = [...new Map(sources.map(source => [displayHost(source.url), source])).values()].slice(0, 3)
  return (
      <Dialog.Trigger className="sources-toggle" type="button">
        <span className="sources-glyph" aria-hidden="true">
          {sourceIcons.length
            ? sourceIcons.map(source => <SourceLogo key={displayHost(source.url)} source={source} />)
            : <LoaderCircle size={15} className={researching ? "spin" : ""} />}
        </span>
        <span>Sources</span>
      </Dialog.Trigger>
  )
}

function SourcesDialog({ sources, research }: { sources: DisplaySource[]; research?: WorkflowResult["research"] }) {
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="sources-backdrop" />
      <Dialog.Content className="sources-dialog glass-panel" aria-describedby={undefined}>
        <header className="sources-dialog-header">
          <Dialog.Title>Sources</Dialog.Title>
          <Dialog.Close className="sources-close" type="button" aria-label="Close sources"><X size={18} /></Dialog.Close>
        </header>
        <div className="sources-dialog-body">
          {sources.length > 0 ? (
            <ol className="source-list" role="list">
              {sources.map(source => <SourceExcerpt key={source.id} source={source} research={research} />)}
            </ol>
          ) : <p className="source-waiting" role="status">Pages will appear here as Opener reads them.</p>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  )
}

function SourceExcerpt({ source, research }: { source: DisplaySource; research?: WorkflowResult["research"] }) {
  const citations = research?.citations.filter(citation => citation.sourceIds.includes(source.id)) ?? []
  const quotes = [...new Set(citations.flatMap(citation => citation.quote && source.content?.replace(/\s+/g, " ").toLowerCase().includes(citation.quote.replace(/\s+/g, " ").toLowerCase()) ? [citation.quote] : []))]
  const supportingLines = citations.map(citation => research?.opener[citation.line - 1])
  const excerpt = supportingLines.length && source.content ? selectExcerpt(source.content, supportingLines.join(" ")) || source.excerpt : source.excerpt

  return (
    <li className="source-item">
      <span className="source-index" aria-hidden="true">{source.index}</span>
      <div className="source-excerpt">
        <a href={source.url} target="_blank" rel="noreferrer"><SourceLogo source={source} /> {source.title} <ExternalLink size={13} aria-hidden="true" /></a>
        <span>{displayHost(source.url)}{source.freshness === "stale" ? " · Earlier evidence" : ""}</span>
        {(quotes.length ? quotes : excerpt ? [excerpt] : []).map(quote => <blockquote key={quote}>“{quote}”</blockquote>)}
      </div>
    </li>
  )
}

function SourceLogo({ source }: { source: DisplaySource }) {
  const [failedIcon, setFailedIcon] = useState("")
  return (
    <span className="source-logo" aria-hidden="true">
      {source.favicon && failedIcon !== source.favicon
        ? <img src={source.favicon} alt="" width={18} height={18} referrerPolicy="no-referrer" onError={() => setFailedIcon(source.favicon)} />
        : displayHost(source.url).slice(0, 1).toUpperCase()}
    </span>
  )
}

function EmailComposer({ draft, publicDemo, companyName, contact, contactPending, onChange, onClose, onMailboxChecked }: {
  draft: EmailDraft; publicDemo: boolean; companyName: string; contact: ContactDiscovery | null; contactPending: boolean
  onChange: (draft: EmailDraft) => void; onClose: () => void
  onMailboxChecked: (token: string, mailbox: MailboxVerdict) => void
}) {
  const [manualTo, setManualTo] = useState<string | null>(null)
  const [confirmedAddress, setConfirmedAddress] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [verificationError, setVerificationError] = useState<string | null>(null)
  const mailbox = contact?.mailbox
  const stale = Boolean(mailbox && Date.parse(mailbox.expiresAt) <= Date.now())
  const rejectedAddress = mailbox?.status === "invalid" && !stale ? contact?.recipient?.email : undefined
  const recipient = rejectedAddress ? contact?.companyFallback?.email !== rejectedAddress ? contact?.companyFallback : null : contact?.recipient
  const to = manualTo ?? recipient?.email ?? ""
  const usingResearch = Boolean(recipient && to === recipient.email)
  const mayOpenDraft = !to || (to !== rejectedAddress && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) && to === confirmedAddress)
  const linkedInSearch = contact?.founder && recipient?.kind !== "founder"
    ? `https://www.linkedin.com/search/results/people/?${new URLSearchParams({ keywords: [contact.founder.name, companyName].filter(Boolean).join(" ") })}`
    : null
  const contactLabel = recipient && (recipient.kind === "company"
    ? "Published company inbox" : "Publicly associated with the founder")
  const mailboxLabel = mailbox && ({ valid: "Deliverable", invalid: "Undeliverable", catch_all: "Catch-all", unknown: "Inconclusive" }[mailbox.status])
  const canCheck = contact?.verificationToken && usingResearch && recipient?.email === contact.recipient?.email && (!publicDemo || !mailbox || stale)
  const subject = stripCitationMarkers(draft.subject)
  const body = stripCitationMarkers(draft.body)
  const params = new URLSearchParams({ su: subject, body })
  if (to) params.set("to", to)
  const outlook = new URLSearchParams({ subject, body })
  if (to) outlook.set("to", to)
  const mailto = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
  const emailApps = [
    { label: "Gmail draft", icon: <IntegrationLogo brand="gmail" size={16} />, href: `https://mail.google.com/mail/?view=cm&fs=1&${params.toString()}`, web: true },
    { label: "Outlook draft", icon: <IntegrationLogo brand="outlook" size={16} />, href: `https://outlook.office.com/mail/deeplink/compose?${outlook.toString()}`, web: true },
    { label: "Default email app", icon: <Mail size={16} aria-hidden="true" />, href: mailto, web: false },
  ]

  async function verifyWithHunter() {
    const token = contact?.verificationToken
    if (!token || !canCheck || checking) return
    setChecking(true)
    setVerificationError(null)
    try {
      const response = await fetch("/api/integrations", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, refresh: Boolean(mailbox) }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || "Hunter verification failed.")
      setConfirmedAddress(null)
      if (data.verdict) onMailboxChecked(token, data.verdict)
      if (data.refreshFailed) setVerificationError("Hunter didn’t refresh this result. The previous check is still shown.")
    } catch (error) {
      setVerificationError(error instanceof Error ? error.message : "Hunter verification failed.")
    } finally { setChecking(false) }
  }

  return (
    <div className="email-overlay" role="dialog" aria-modal="true" aria-label="Compose email">
      <div className="email-sheet">
        <div className="email-sheet-header"><div><p className="eyebrow">Email draft</p><h3>Start with your opener</h3></div><button onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <label><span>To</span><input value={to} onChange={event => { setManualTo(event.target.value); setConfirmedAddress(null) }} placeholder="Enter a recipient" type="email" /></label>
        <div className="draft-contact" aria-live="polite">
          {contactPending && !recipient ? <p>Checking founder and contact sources…</p> : null}
          {usingResearch && recipient && <p><strong>{contactLabel}</strong>{recipient.kind === "company" ? " · Founder’s direct email could not be verified." : recipient.mailboxChecked && recipient.origin === "inferred" ? " · Mailbox check passed. Ownership is unconfirmed." : ""}</p>}
          {rejectedAddress && <p>{recipient ? "Hunter rejected the founder address. The company contact is available for review." : "Hunter rejected the suggested address. Use a different recipient."}</p>}
          {mailbox && (canCheck || rejectedAddress || usingResearch && recipient?.email === contact?.recipient?.email) &&
            <p>Mailbox · {mailboxLabel} · checked {new Date(mailbox.checkedAt).toLocaleDateString()}{stale ? " · stale" : ""}</p>}
          {!mailbox && usingResearch && <p>Mailbox · Not checked</p>}
          {canCheck && (
            <button className="draft-verify" type="button" disabled={checking} onClick={() => void verifyWithHunter()}>
              <IntegrationLogo brand="hunter" size={14} />{checking ? "Checking with Hunter…" : mailbox ? "Refresh Hunter check · may use credit" : "Verify with Hunter · may use credit"}
            </button>
          )}
          {verificationError && <p>{verificationError}</p>}
          {!recipient && !contactPending && <p>Founder’s direct email could not be verified. No company email was confirmed.</p>}
          {contact?.founder && <p>{contact.founder.role || "Founder"} · {contact.founder.name} · {contact.founder.classification === "confirmed" ? "Primary source" : contact.founder.confidence === "corroborated" ? "Cross-checked" : "Company source"}</p>}
          {contact && !contact.founder && <p>No founder could be reliably identified.</p>}
          {(contact?.founder || usingResearch && recipient) && <details>
            <summary>Contact sources</summary>
            <ul>{[...new Map([...(contact?.founder?.sources ?? []), ...(usingResearch ? recipient?.sources ?? [] : [])].map(source => [source.url, source])).values()].map(source =>
              <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.title}</a><small>{source.quote}</small></li>
            )}</ul>
          </details>}
        </div>
        <label><span>Subject</span><input value={draft.subject} onChange={event => onChange({ ...draft, subject: event.target.value })} /></label>
        <label className="body-field"><span>Message</span><textarea value={draft.body} onChange={event => onChange({ ...draft, body: event.target.value })} rows={12} /></label>
        {to && to !== rejectedAddress && <label className="draft-confirm"><input type="checkbox" checked={confirmedAddress === to} onChange={event => setConfirmedAddress(event.target.checked ? to : null)} /> <span>I’ve reviewed this recipient.</span></label>}
        {linkedInSearch && <div className="draft-contact">
          <p>A direct founder email couldn’t be established. Confirm the founder’s profile before messaging.</p>
          <a className="draft-verify" href={linkedInSearch} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" /> Find founder on LinkedIn</a>
        </div>}
        <p className="safe-note">{mayOpenDraft ? "Choose an email app to review the draft before sending." : "Review the recipient to open this draft in your email app."}</p>
        <div className="email-actions">
          {emailApps.map(app => mayOpenDraft
            ? <a key={app.label} href={app.href} target={app.web ? "_blank" : undefined} rel={app.web ? "noreferrer" : undefined}>{app.icon}{app.label}</a>
            : <button key={app.label} type="button" disabled>{app.icon}{app.label}</button>)}
        </div>
      </div>
    </div>
  )
}

function LocalSetup({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<{ connected: boolean; models: { name: string; size?: number }[] } | null>(null)
  const test = () => {
    setStatus(null)
    fetch("/api/ollama", { cache: "no-store" }).then(response => response.json()).then(setStatus).catch(() => setStatus({ connected: false, models: [] }))
  }
  useEffect(test, [])
  return (
    <div className="local-overlay" role="dialog" aria-modal="true" aria-label="Local model setup">
      <div className="local-sheet">
        <div className="local-heading"><div className="local-heading-brand"><IntegrationLogo brand="ollama" size={32} /><div><p className="eyebrow">Local inference</p><h3>Use Ollama on this machine</h3></div></div><button onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <div className={`connection-state ${status?.connected ? "connected" : ""}`}><span />{status === null ? "Testing local runtime…" : status.connected ? `Connected · ${status.models.length} model${status.models.length === 1 ? "" : "s"} available` : "Ollama is not connected"}<button onClick={test}>Test again</button></div>
        <div className="local-copy"><p>Local mode keeps LLM inference on your computer. Website extraction can still use Firecrawl unless its server key is absent, in which case Opener uses its direct HTML fallback.</p></div>
        <div className="setup-steps">
          <div><span>01</span><div><strong>Install Ollama</strong><p>macOS, Windows, and Linux are supported.</p><a href="https://ollama.com/download" target="_blank" rel="noreferrer">Official download <ExternalLink size={12} /></a></div></div>
          <div><span>02</span><div><strong>Pull a model</strong><code>ollama pull qwen3:8b</code><p>8 GB RAM minimum; 16 GB recommended. Use a smaller 4B model on lower-memory machines.</p><a href="https://ollama.com/library" target="_blank" rel="noreferrer">Browse the model library <ExternalLink size={12} /></a></div></div>
          <div><span>03</span><div><strong>Keep Ollama running</strong><code>ollama serve</code><p>Opener checks <code>http://127.0.0.1:11434</code> by default. Override it with <code>OLLAMA_BASE_URL</code>.</p></div></div>
        </div>
        {status?.connected && status.models.length > 0 && <div className="installed-models"><span>Installed</span>{status.models.map(model => <code key={model.name}>{model.name}</code>)}</div>}
      </div>
    </div>
  )
}

function AmbientField() {
  const spiralId = useId()
  return (
    <div className="ambient-field" aria-hidden="true">
      <div className="ambient-orb one" /><div className="ambient-orb two" />
      <svg className="ambient-spirals" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice">
        <defs>
          <path id={spiralId} d="M2 6C22-46 88-34 100 20C117 96 12 143-68 89C-179 15-101-151 41-163C254-183 331 72 174 214C-43 411-362 263-377 5C-397-339-16-475 299-331" />
        </defs>
        <g className="spiral-group spiral-east">
          <use href={`#${spiralId}`} /><use href={`#${spiralId}`} transform="rotate(8) scale(1.03)" /><use href={`#${spiralId}`} transform="rotate(16) scale(1.06)" />
        </g>
        <g className="spiral-group spiral-west">
          <use href={`#${spiralId}`} /><use href={`#${spiralId}`} transform="rotate(11) scale(1.05)" />
        </g>
      </svg>
    </div>
  )
}

function displayHost(value: string) {
  try { return new URL(/^https?:\/\//.test(value) ? value : `https://${value}`).hostname.replace(/^www\./, "") } catch { return value }
}
