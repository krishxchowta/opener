import type React from "react"
import type { Metadata, Viewport } from "next"
import { Inter, Instrument_Serif } from "next/font/google"
import "./globals.css"

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
  preload: true,
})

const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  variable: "--font-instrument-serif",
  weight: ["400"],
  display: "swap",
  preload: true,
})

const title = "Opener — Evidence-backed founder outreach"
const description = "Start with a company website. Write a three-line cold email opener grounded in what that company actually says."

export const metadata: Metadata = {
  ...(process.env.OPENER_PUBLIC_URL ? { metadataBase: new URL(process.env.OPENER_PUBLIC_URL) } : {}),
  title,
  description,
  applicationName: "Opener",
  openGraph: { title, description, type: "website", siteName: "Opener" },
  twitter: { card: "summary_large_image", title, description },
}

export const viewport: Viewport = { themeColor: "#f4efe8" }

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className={`${inter.variable} ${instrumentSerif.variable}`}>
      <body>{children}</body>
    </html>
  )
}
