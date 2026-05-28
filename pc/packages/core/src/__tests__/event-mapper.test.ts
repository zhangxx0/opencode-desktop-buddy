import { describe, test, expect } from "bun:test"
import { EventMapper } from "../event-mapper"

function makeMapper() {
  return new EventMapper()
}

describe("EventMapper - session lifecycle", () => {
  test("session.created sets total=1, running=1", () => {
    const m = makeMapper()
    const r = m.processEvent({
      type: "session.created",
      data: { id: "s1", status: "running", createdAt: Date.now() },
    })
    expect(r!.total).toBe(1)
    expect(r!.running).toBe(1)
    expect(r!.msg).toBe("working...")
  })

  test("session.idle moves status to idle", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({ type: "session.idle", data: { id: "s1" } })
    expect(r!.running).toBe(0)
    expect(r!.msg).toBe("idle")
  })

  test("session.deleted removes from total", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({ type: "session.deleted", data: { id: "s1" } })
    expect(r!.total).toBe(0)
  })

  test("session.error records error message in msg", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({
      type: "session.error",
      data: { id: "s1", error: "context window exhausted" },
    })
    expect(r!.msg).toContain("error:")
    expect(r!.msg).toContain("context window")
  })

  test("session.completed surfaces as idle (no running, no error)", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({ type: "session.completed", data: { id: "s1" } })
    expect(r!.running).toBe(0)
    expect(r!.msg).toBe("idle")
  })

  test("session.updated propagates new status", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({ type: "session.updated", data: { id: "s1", status: "idle" } })
    expect(r!.running).toBe(0)
  })
})

describe("EventMapper - messages and tokens", () => {
  test("assistant message is prepended to entries", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({
      type: "message.updated",
      data: {
        sessionId: "s1",
        role: "assistant",
        content: "running git push",
        createdAt: new Date("2026-05-14T10:42:00Z").getTime(),
      },
    })
    expect(r!.entries.length).toBe(1)
    expect(r!.entries[0]).toContain("git push")
  })

  test("entries are bounded at 5 and newest-first", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    for (let i = 0; i < 10; i++) {
      m.processEvent({
        type: "message.updated",
        data: { sessionId: "s1", role: "assistant", content: `msg-${i}`, createdAt: Date.now() },
      })
    }
    const r = m.processEvent({ type: "session.idle", data: { id: "s1" } })
    expect(r!.entries.length).toBe(5)
    expect(r!.entries[0]).toContain("msg-9")
    expect(r!.entries[4]).toContain("msg-5")
  })

  test("assistant content longer than 50 chars is truncated", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const long = "a".repeat(120)
    const r = m.processEvent({
      type: "message.updated",
      data: { sessionId: "s1", role: "assistant", content: long, createdAt: Date.now() },
    })
    // 50-char slice + " HH:MM " prefix
    expect(r!.entries[0]!.length).toBeLessThanOrEqual(60)
  })

  test("user messages are not added to entries", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({
      type: "message.updated",
      data: { sessionId: "s1", role: "user", content: "ping", createdAt: Date.now() },
    })
    expect(r!.entries.length).toBe(0)
  })

  test("output_tokens accumulate across messages", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    m.processEvent({
      type: "message.updated",
      data: { sessionId: "s1", info: { role: "assistant", content: "x", tokens: { output_tokens: 100 } } },
    })
    const r = m.processEvent({
      type: "message.updated",
      data: { sessionId: "s1", info: { role: "assistant", content: "y", tokens: { output_tokens: 50 } } },
    })
    expect(r!.tokens).toBe(150)
    expect(r!.tokens_today).toBe(150)
  })

  test("malformed usage is ignored without crashing", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({
      type: "message.updated",
      data: { sessionId: "s1", role: "assistant", content: "x", usage: "garbage" },
    })
    expect(r!.tokens).toBe(0)
  })
})

describe("EventMapper - tool execution", () => {
  test("tool.execute.before sets msg to running: <tool>", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({
      type: "tool.execute.before",
      data: { sessionId: "s1", tool: "Bash", args: { command: "rm -rf /tmp" } },
    })
    expect(r!.msg).toBe("running: Bash")
  })

  test("tool.execute.after clears tool name (back to working...)", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    m.processEvent({
      type: "tool.execute.before",
      data: { sessionId: "s1", tool: "Bash", args: { command: "ls" } },
    })
    const r = m.processEvent({
      type: "tool.execute.after",
      data: { sessionId: "s1", tool: "Bash" },
    })
    expect(r!.msg).toBe("working...")
  })

  test("tool.execute.error reports error msg", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    m.processEvent({
      type: "tool.execute.before",
      data: { sessionId: "s1", tool: "Bash", args: { command: "ls" } },
    })
    const r = m.processEvent({
      type: "tool.execute.error",
      data: { sessionId: "s1", tool: "Bash", error: "exit code 1" },
    })
    expect(r!.msg).toContain("error:")
    expect(r!.msg).toContain("Bash")
    expect(r!.msg).toContain("exit code 1")
  })

  test("hint is extracted from args.command/path/query/url", () => {
    const fields = ["command", "path", "query", "url"]
    for (const field of fields) {
      const m = makeMapper()
      m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
      m.processEvent({
        type: "tool.execute.before",
        data: { sessionId: "s1", tool: "Tool", args: { [field]: "abc-123-value" } },
      })
      m.processEvent({
        type: "permission.asked",
        data: { sessionId: "s1", tool: "Tool", id: "req-x" },
      })
      const r = m.processEvent({ type: "session.updated", data: { id: "s1", status: "waiting" } })
      expect(r!.prompt!.hint).toBe("abc-123-value")
    }
  })
})

describe("EventMapper - permission flow", () => {
  test("permission.asked sets waiting=1 and prompt", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    m.processEvent({
      type: "tool.execute.before",
      data: { sessionId: "s1", tool: "Bash", args: { command: "rm -rf /tmp" } },
    })
    const r = m.processEvent({
      type: "permission.asked",
      data: { sessionId: "s1", id: "req_abc", tool: "Bash" },
    })
    expect(r!.waiting).toBe(1)
    expect(r!.msg).toBe("approve: Bash")
    expect(r!.prompt).toBeDefined()
    expect(r!.prompt!.id).toBe("req_abc")
    expect(r!.prompt!.tool).toBe("Bash")
    expect(r!.prompt!.hint).toBe("rm -rf /tmp")
  })

  test("permission.replied clears waiting and prompt", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    m.processEvent({
      type: "permission.asked",
      data: { sessionId: "s1", id: "req_abc", tool: "Bash" },
    })
    const r = m.processEvent({
      type: "permission.replied",
      data: { sessionId: "s1", id: "req_abc", ok: true },
    })
    expect(r!.waiting).toBe(0)
    expect(r!.prompt).toBeUndefined()
  })

  test("permission.responded is treated as alias for replied", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    m.processEvent({
      type: "permission.asked",
      data: { sessionId: "s1", id: "req_abc", tool: "Bash" },
    })
    const r = m.processEvent({
      type: "permission.responded",
      data: { sessionId: "s1", id: "req_abc", ok: false },
    })
    expect(r!.waiting).toBe(0)
  })
})

describe("EventMapper - misc", () => {
  test("returns null for unrecognized event types", () => {
    const m = makeMapper()
    const r = m.processEvent({ type: "server.connected", data: {} })
    expect(r).toBeNull()
  })

  test("heartbeat.keepalive emits a heartbeat without state change", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    const r = m.processEvent({ type: "heartbeat.keepalive", data: {} })
    expect(r!.total).toBe(1)
    expect(r!.running).toBe(1)
  })

  test("session.created without id is silently dropped (no crash)", () => {
    const m = makeMapper()
    const r = m.processEvent({ type: "session.created", data: {} })
    expect(r).not.toBeNull()
    expect(r!.total).toBe(0)
  })

  test("reset() clears all state", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    m.processEvent({
      type: "message.updated",
      data: { sessionId: "s1", role: "assistant", content: "x", usage: { output_tokens: 50 } },
    })
    m.reset()
    const r = m.processEvent({ type: "heartbeat.keepalive", data: {} })
    expect(r!.total).toBe(0)
    expect(r!.tokens).toBe(0)
    expect(r!.entries.length).toBe(0)
  })

  test("multiple concurrent sessions counted correctly", () => {
    const m = makeMapper()
    m.processEvent({ type: "session.created", data: { id: "s1", status: "running" } })
    m.processEvent({ type: "session.created", data: { id: "s2", status: "running" } })
    m.processEvent({ type: "session.created", data: { id: "s3", status: "running" } })
    const r = m.processEvent({ type: "session.idle", data: { id: "s2" } })
    expect(r!.total).toBe(3)
    expect(r!.running).toBe(2)
  })
})

describe("EventMapper - unknown event logging", () => {
  test("calls onUnknownEvent for unrecognized event types", () => {
    const seen: Array<{ type: string; data: Record<string, unknown> }> = []
    const m = new EventMapper({
      onUnknownEvent: (type, data) => seen.push({ type, data }),
    })
    m.processEvent({ type: "future.event", data: { x: 1 } })
    m.processEvent({ type: "another.unknown", data: { y: 2 } })
    expect(seen.length).toBe(2)
    expect(seen[0]!.type).toBe("future.event")
    expect(seen[0]!.data).toEqual({ x: 1 })
    expect(seen[1]!.type).toBe("another.unknown")
  })

  test("each unknown type is logged only once", () => {
    let count = 0
    const m = new EventMapper({ onUnknownEvent: () => count++ })
    m.processEvent({ type: "future.event", data: {} })
    m.processEvent({ type: "future.event", data: {} })
    m.processEvent({ type: "future.event", data: { extra: "different payload" } })
    expect(count).toBe(1)
  })

  test("getUnknownEventTypes() returns the deduplicated list", () => {
    const m = new EventMapper({ onUnknownEvent: () => {} })
    m.processEvent({ type: "a", data: {} })
    m.processEvent({ type: "b", data: {} })
    m.processEvent({ type: "a", data: {} })
    expect(m.getUnknownEventTypes().sort()).toEqual(["a", "b"])
  })

  test("known event types do not appear in unknown list", () => {
    const m = new EventMapper({ onUnknownEvent: () => {} })
    m.processEvent({ type: "session.created", data: { id: "s1" } })
    m.processEvent({ type: "message.updated", data: { sessionId: "s1", role: "assistant", content: "x" } })
    expect(m.getUnknownEventTypes().length).toBe(0)
  })

  test("reset() clears the seen-unknown set so future events log again", () => {
    let count = 0
    const m = new EventMapper({ onUnknownEvent: () => count++ })
    m.processEvent({ type: "future.event", data: {} })
    expect(count).toBe(1)
    m.reset()
    m.processEvent({ type: "future.event", data: {} })
    expect(count).toBe(2)
    expect(m.getUnknownEventTypes()).toEqual(["future.event"])
  })

  test("default logger writes to console.warn (smoke test)", () => {
    const original = console.warn
    const captured: string[] = []
    console.warn = (msg: string) => captured.push(msg)
    try {
      const m = new EventMapper()
      m.processEvent({ type: "future.event", data: { foo: 1, bar: 2 } })
      expect(captured.length).toBe(1)
      expect(captured[0]).toContain("future.event")
      expect(captured[0]).toContain("foo")
    } finally {
      console.warn = original
    }
  })
})
