import { ImageResponse } from "next/og"

export const alt = "Opener — Evidence-backed founder outreach"
export const size = { width: 1200, height: 630 }
export const contentType = "image/png"

export default function OpenGraphImage() {
  return new ImageResponse(
    <div style={{ background: "#f4efe8", color: "#28231e", width: "100%", height: "100%", display: "flex",
      flexDirection: "column", justifyContent: "center", padding: "90px", borderBottom: "12px solid #9e4e35" }}>
      <span style={{ fontSize: 31, fontWeight: 700, marginBottom: 44 }}>Opener</span>
      <span style={{ fontSize: 80, lineHeight: 1.05, fontWeight: 700, maxWidth: 950 }}>Make the first line count.</span>
      <span style={{ fontSize: 30, marginTop: 33, color: "#5d5046" }}>Three lines grounded in the company’s own website.</span>
    </div>, size,
  )
}
