import type { BuddyHeartbeat } from "./types.js"

export function encodeHeartbeat(hb: BuddyHeartbeat): string {
  return JSON.stringify(hb) + "\n"
}

export function encodeTurnEvent(
  role: "assistant" | "user",
  content: Array<{ type: string; text?: string; [key: string]: unknown }>
): string {
  const msg = { evt: "turn" as const, role, content }
  const json = JSON.stringify(msg)
  if (new TextEncoder().encode(json).length > 4096) return ""
  return json + "\n"
}

export function encodeCommand(cmd: string, payload?: Record<string, unknown>): string {
  const msg = payload ? { cmd, ...payload } : { cmd }
  return JSON.stringify(msg) + "\n"
}

export function encodeTimeSync(): string {
  const now = Math.floor(Date.now() / 1000)
  const offset = -new Date().getTimezoneOffset() * 60
  return JSON.stringify({ time: [now, offset] }) + "\n"
}

export function createLineDecoder() {
  let buffer = ""
  return (chunk: string): Array<Record<string, unknown>> => {
    buffer += chunk
    const out: Array<Record<string, unknown>> = []
    let idx = buffer.indexOf("\n")
    while (idx !== -1) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      if (line.length > 0) {
        try {
          out.push(JSON.parse(line))
        } catch { /* ignore malformed line */ }
      }
      idx = buffer.indexOf("\n")
    }
    return out
  }
}

export function decodeLine(raw: string): Record<string, unknown> | null {
  if (!raw.includes("\n")) return null
  const idx = raw.indexOf("\n")
  const line = raw.slice(0, idx)
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}
