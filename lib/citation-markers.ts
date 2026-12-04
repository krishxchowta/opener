const sourceReference = String.raw`source-[a-z0-9_-]+`
const groupedReferences = String.raw`${sourceReference}(?:\s*[,;]\s*${sourceReference})*`
const citationMarkers = new RegExp(
  String.raw`[ \t]*(?:\[\s*${groupedReferences}\s*\]|\(\s*${groupedReferences}\s*\)|\bsource-[a-f0-9]{16}\b(?![-_]))`,
  "gi",
)

export function stripCitationMarkers(text: string) {
  return text
    .replace(citationMarkers, "")
    .replace(/[ \t]+(?=\r?$)/gm, "")
    .trim()
}
