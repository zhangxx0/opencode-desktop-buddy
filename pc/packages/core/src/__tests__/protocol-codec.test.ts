import { describe, test, expect } from "bun:test"
import { encodeHeartbeat, decodeLine, createLineDecoder, encodeCommand } from "../protocol-codec"
import type { BuddyHeartbeat } from "../types"

describe("encodeHeartbeat", () => {
  test("encodes a heartbeat snapshot to a JSON line", () => {
    const hb: BuddyHeartbeat = {
      total: 1,
      running: 1,
      waiting: 0,
      msg: "working...",
      entries: ["10:42 git push"],
      tokens: 500,
      tokens_today: 500,
    }
    const line = encodeHeartbeat(hb)
    expect(line.endsWith("\n")).toBe(true)
    const parsed = JSON.parse(line.trim())
    expect(parsed.total).toBe(1)
    expect(parsed.running).toBe(1)
    expect(parsed.prompt).toBeUndefined()
  })

  test("includes prompt when waiting", () => {
    const hb: BuddyHeartbeat = {
      total: 1,
      running: 0,
      waiting: 1,
      msg: "approve: Bash",
      entries: [],
      tokens: 0,
      tokens_today: 0,
      prompt: { id: "req_abc", tool: "Bash", hint: "rm -rf /tmp" },
    }
    const line = encodeHeartbeat(hb)
    const parsed = JSON.parse(line.trim())
    expect(parsed.prompt.id).toBe("req_abc")
  })
})

describe("decodeLine", () => {
  test("parses a complete JSON line", () => {
    const result = decodeLine('{"ack":"status","ok":true}\n')
    expect(result).toEqual({ ack: "status", ok: true })
  })

  test("returns null for incomplete line", () => {
    const result = decodeLine('{"ack":"status"')
    expect(result).toBeNull()
  })
})

describe("createLineDecoder", () => {
  test("accumulates partial data across calls", () => {
    const decoder = createLineDecoder()
    expect(decoder('{"ack":"')).toEqual([])
    expect(decoder('status"}\n')).toEqual([{ ack: "status" }])
  })

  test("decodes multiple lines from a single chunk", () => {
    const decoder = createLineDecoder()
    const out = decoder('{"a":1}\n{"b":2}\n{"c":')
    expect(out).toEqual([{ a: 1 }, { b: 2 }])
    expect(decoder('3}\n')).toEqual([{ c: 3 }])
  })

  test("skips empty lines and malformed JSON", () => {
    const decoder = createLineDecoder()
    expect(decoder('\n{"a":1}\nnot json\n{"b":2}\n')).toEqual([
      { a: 1 },
      { b: 2 },
    ])
  })
})

describe("encodeCommand", () => {
  test("encodes status command", () => {
    const line = encodeCommand("status")
    expect(JSON.parse(line.trim())).toEqual({ cmd: "status" })
  })

  test("encodes name command with payload", () => {
    const line = encodeCommand("name", { name: "MojiBuddy" })
    const parsed = JSON.parse(line.trim())
    expect(parsed.cmd).toBe("name")
    expect(parsed.name).toBe("MojiBuddy")
  })
})
