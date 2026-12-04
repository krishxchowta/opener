const commonWords = new Set("about across after also and are bring can does for from have how into its make more noticed now that the their them there these they this through use was were what when where which while will with you your".split(" "))

function keywords(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter(word => !commonWords.has(word)))
}

export function selectExcerpt(content: string, query = "") {
  const terms = keywords(query)
  const passages = content.split(/\r?\n/).map(line => line.trim()).filter(line =>
    line.length >= 40 && !/^!?(?:\[|#)|^skip to (?:main |page )?content\b/i.test(line),
  )

  let best = passages[0] || ""
  let bestScore = 0
  for (const passage of passages) {
    const words = keywords(passage)
    const score = [...terms].filter(term => words.has(term)).length
    if (score > bestScore) {
      best = passage
      bestScore = score
    }
  }
  if (best.length <= 360) return best
  const end = best.lastIndexOf(" ", 360)
  return best.slice(0, end > 0 ? end : 360)
}
