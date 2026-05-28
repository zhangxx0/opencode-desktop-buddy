import { describe, test, expect } from "bun:test"
import { EventMapper } from "../event-mapper"
import { encodeHeartbeat, decodeLine, createLineDecoder } from "../protocol-codec"
import type { BuddyHeartbeat } from "../types"

describe("Integration: EventMapper + ProtocolCodec", () => {
  test("full event pipeline produces valid heartbeat", () => {
    const mapper = new EventMapper()

    mapper.processEvent({ type: "session.created", data: { id: "s1", status: "running", createdAt: Date.now() } })
    mapper.processEvent({ type: "message.updated", data: { sessionId: "s1", role: "assistant", content: "reading file...", createdAt: Date.now() } })
    mapper.processEvent({ type: "tool.execute.before", data: { sessionId: "s1", tool: "Bash", args: { command: "git push" } } })

    const hb = mapper.processEvent({ type: "session.updated", data: { id: "s1", status: "running" } })
    expect(hb).not.toBeNull()
    expect(hb!.total).toBe(1)
    expect(hb!.running).toBe(1)
    expect(hb!.msg).toContain("Bash")

    const encoded = encodeHeartbeat(hb!)
    expect(encoded.endsWith("\n")).toBe(true)

    const decoded = decodeLine(encoded)
    expect(decoded!.total).toBe(1)
  })

  test("idle to running to idle cycle", () => {
    const mapper = new EventMapper()

    mapper.processEvent({ type: "session.created", data: { id: "s1", createdAt: Date.now() } })
    const idle = mapper.processEvent({ type: "session.idle", data: { id: "s1" } })
    expect(idle!.msg).toBe("idle")

    const running = mapper.processEvent({ type: "session.updated", data: { id: "s1", status: "running" } })
    expect(running!.running).toBe(1)

    const backToIdle = mapper.processEvent({ type: "session.idle", data: { id: "s1" } })
    expect(backToIdle!.running).toBe(0)
    expect(backToIdle!.msg).toBe("idle")
  })
})

describe("Integration: Line decoder reassembly", () => {
  test("handles fragmented BLE MTU packets", () => {
    const decoder = createLineDecoder()

    const hb: BuddyHeartbeat = {
      total: 3, running: 1, waiting: 0,
      msg: "working...", entries: ["a", "b"],
      tokens: 100, tokens_today: 50,
    }
    const full = encodeHeartbeat(hb)

    const mid = Math.floor(full.length / 3)
    expect(decoder(full.slice(0, mid))).toEqual([])
    expect(decoder(full.slice(mid, mid * 2))).toEqual([])
    const result = decoder(full.slice(mid * 2))
    expect(result.length).toBe(1)
    expect(result[0]!.total).toBe(3)
  })
})
