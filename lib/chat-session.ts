import type { WorkflowResult } from "./types"
import type { ContactDiscovery } from "./contact-types"
import type { RevenueResult } from "./revenue"

export type OpenerLines = [string, string, string]
export type ChatMessage =
  | { id: string; kind: "opener"; lines: OpenerLines }
  | { id: string; kind: "request"; mode: "refine" | "explain"; text: string }
  | { id: string; kind: "explanation"; text: string }

export type ChatSession = {
  url: string
  result: WorkflowResult
  lines: OpenerLines
  messages: ChatMessage[]
  contact?: ContactDiscovery
  revenue?: RevenueResult
}

export const CHAT_SESSION_KEY = "opener:chat:v1"
