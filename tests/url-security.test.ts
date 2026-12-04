import { describe, expect, it } from "vitest"
import { isPrivateIp, normalizeSubmittedUrl } from "../lib/url-security"

describe("URL normalisation and network safety", () => {
  it("adds https and removes fragments", () => {
    expect(normalizeSubmittedUrl("Example.com/about#team").toString()).toBe("https://example.com/about")
  })

  it("rejects non-web protocols and embedded credentials", () => {
    expect(() => normalizeSubmittedUrl("file:///etc/passwd")).toThrow()
    expect(() => normalizeSubmittedUrl("https://user:pass@example.com")).toThrow()
  })

  it("detects private and reserved IPv4 addresses", () => {
    expect(isPrivateIp("127.0.0.1")).toBe(true)
    expect(isPrivateIp("10.20.30.40")).toBe(true)
    expect(isPrivateIp("172.20.1.2")).toBe(true)
    expect(isPrivateIp("192.168.1.5")).toBe(true)
    expect(isPrivateIp("8.8.8.8")).toBe(false)
  })

  it("detects loopback and private IPv6 addresses", () => {
    expect(isPrivateIp("::1")).toBe(true)
    expect(isPrivateIp("fd00::1")).toBe(true)
    expect(isPrivateIp("2606:4700:4700::1111")).toBe(false)
    expect(isPrivateIp("64:ff9b::7f00:1")).toBe(true)
    expect(isPrivateIp("64:ff9b::d896:101")).toBe(false)
  })
})
