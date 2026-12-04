import { stripCitationMarkers } from "./citation-markers"

export function composeEmailDraft(opener: readonly [string, string, string]) {
  return { subject: "", body: opener.map(stripCitationMarkers).join("\n") }
}
