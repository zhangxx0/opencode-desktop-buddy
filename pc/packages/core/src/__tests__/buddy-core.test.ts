import { describe, test, expect } from "bun:test"
import { BleBuddyCore } from "../buddy-core"
import type { BleTransport, EventTranslator, FolderTransport } from "../buddy-core"
import type { BuddyHeartbeat, ConnectionState } from "../types"

// ---------- Fakes ----------

interface FakeBle extends BleTransport {
  startCalls: number
  stopCalls: number
  sends: string[]
  connected: boolean
  /** Set after start() to allow injecting state changes. */
  emitState: ((state: ConnectionState) => void) | null
  /** Set after start() to allow injecting device data. */
  emitData: ((data: Record<string, unknown>) => void) | null
  failSend?: boolean
}

function makeFakeBle(initiallyConnected = false): FakeBle {
  const fb: FakeBle = {
    startCalls: 0,
    stopCalls: 0,
    sends: [],
    connected: initiallyConnected,
    emitState: null,
    emitData: null,
    async start(onState, onData) {
      this.startCalls++
      this.emitState = onState
      this.emitData = onData
    },
    async stop() { this.stopCalls++ },
    async send(data: string) {
      if (this.failSend) return false
      this.sends.push(data)
      return true
    },
    isConnected() { return this.connected },
  }
  return fb
}

interface FakeMapper extends EventTranslator {
  events: Array<{ type: string; data: Record<string, unknown> }>
  /** Function to map events to heartbeats; defaults to always returning null. */
  fn: (e: { type: string; data: Record<string, unknown> }) => BuddyHeartbeat | null
}

function makeFakeMapper(fn?: FakeMapper["fn"]): FakeMapper {
  const fm: FakeMapper = {
    events: [],
    fn: fn ?? (() => null),
    processEvent(e) {
      this.events.push(e)
      return this.fn(e)
    },
  }
  return fm
}

interface FakePusher extends FolderTransport {
  pushed: Array<{ path: string }>
  result: { success: boolean; bytesSent: number; fileCount: number }
  error?: Error
}

function makeFakePusher(): FakePusher {
  const fp: FakePusher = {
    pushed: [],
    result: { success: true, bytesSent: 100, fileCount: 1 },
    async push(folderPath) {
      this.pushed.push({ path: folderPath })
      if (this.error) throw this.error
      return this.result
    },
  }
  return fp
}

interface FakeIntervalTimer {
  cb: () => void
  ms: number
  cleared: boolean
}

function makeFakeIntervals() {
  const list: FakeIntervalTimer[] = []
  return {
    list,
    setIntervalFn(cb: () => void, ms: number): unknown {
      const t: FakeIntervalTimer = { cb, ms, cleared: false }
      list.push(t)
      return t
    },
    clearIntervalFn(h: unknown): void {
      if (h) (h as FakeIntervalTimer).cleared = true
    },
    fire(idx: number): void {
      const t = list[idx]
      if (t && !t.cleared) t.cb()
    },
  }
}

interface Harness {
  ble: FakeBle
  mapper: FakeMapper
  pusher: FakePusher
  intervals: ReturnType<typeof makeFakeIntervals>
  core: BleBuddyCore
}

function build(opts: {
  initiallyConnected?: boolean
  mapperFn?: FakeMapper["fn"]
  heartbeatInterval?: number
} = {}): Harness {
  const ble = makeFakeBle(opts.initiallyConnected)
  const mapper = makeFakeMapper(opts.mapperFn)
  const pusher = makeFakePusher()
  const intervals = makeFakeIntervals()
  const core = new BleBuddyCore(
    { heartbeatInterval: opts.heartbeatInterval ?? 10000 },
    {
      bleTransport: ble,
      eventMapper: mapper,
      folderPusher: pusher,
      setIntervalFn: intervals.setIntervalFn,
      clearIntervalFn: intervals.clearIntervalFn,
    }
  )
  return { ble, mapper, pusher, intervals, core }
}

// ---------- Tests ----------

/** Wait for microtasks queued by `onConnected` (async timer setup). */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe("BleBuddyCore - lifecycle", () => {
  test("start() forwards to underlying transport", async () => {
    const h = build()
    await h.core.start()
    expect(h.ble.startCalls).toBe(1)
    expect(h.ble.emitState).not.toBeNull()
    expect(h.ble.emitData).not.toBeNull()
  })

  test("stop() forwards to transport and clears heartbeat timer", async () => {
    const h = build()
    await h.core.start()
    h.ble.connected = true
    h.ble.emitState!("connected")
    await flushMicrotasks()
    expect(h.intervals.list.length).toBe(1)
    expect(h.intervals.list[0]!.cleared).toBe(false)
    await h.core.stop()
    expect(h.ble.stopCalls).toBe(1)
    expect(h.intervals.list[0]!.cleared).toBe(true)
  })

  test("stop() is safe before start", async () => {
    const h = build()
    await h.core.stop()
    expect(h.ble.stopCalls).toBe(1)
  })

  test("getStatus() reflects connection state mutations", async () => {
    const h = build()
    await h.core.start()
    expect(h.core.getStatus().connection).toBe("disconnected")
    h.ble.connected = true
    h.ble.emitState!("connected")
    expect(h.core.getStatus().connection).toBe("connected")
    h.ble.connected = false
    h.ble.emitState!("disconnected")
    expect(h.core.getStatus().connection).toBe("disconnected")
  })
})

describe("BleBuddyCore - on connect", () => {
  test("sends a time sync line as the first frame", async () => {
    const h = build()
    await h.core.start()
    h.ble.connected = true
    h.ble.emitState!("connected")
    await flushMicrotasks()
    expect(h.ble.sends.length).toBeGreaterThanOrEqual(1)
    const parsed = JSON.parse(h.ble.sends[0]!.trim())
    expect(Array.isArray(parsed.time)).toBe(true)
    expect(parsed.time.length).toBe(2)
  })

  test("starts a heartbeat interval at the configured period", async () => {
    const h = build({ heartbeatInterval: 5000 })
    await h.core.start()
    h.ble.connected = true
    h.ble.emitState!("connected")
    await flushMicrotasks()
    expect(h.intervals.list.length).toBe(1)
    expect(h.intervals.list[0]!.ms).toBe(5000)
  })

  test("heartbeat fire processes a keepalive event and sends if non-null", async () => {
    const snap: BuddyHeartbeat = {
      total: 1, running: 1, waiting: 0,
      msg: "working...", entries: [], tokens: 0, tokens_today: 0,
    }
    const h = build({ mapperFn: () => snap })
    await h.core.start()
    h.ble.connected = true
    h.ble.emitState!("connected")
    await flushMicrotasks()

    const beforeSends = h.ble.sends.length
    h.intervals.fire(0)
    await flushMicrotasks()
    expect(h.mapper.events.some((e) => e.type === "heartbeat.keepalive")).toBe(true)
    expect(h.ble.sends.length).toBeGreaterThan(beforeSends)
  })

  test("heartbeat fire when mapper returns null does NOT send", async () => {
    const h = build({ mapperFn: () => null })
    await h.core.start()
    h.ble.connected = true
    h.ble.emitState!("connected")
    await flushMicrotasks()
    const beforeSends = h.ble.sends.length
    h.intervals.fire(0)
    await flushMicrotasks()
    expect(h.ble.sends.length).toBe(beforeSends)
  })
})

describe("BleBuddyCore - on disconnect", () => {
  test("clears heartbeat timer on disconnect transition", async () => {
    const h = build()
    await h.core.start()
    h.ble.connected = true
    h.ble.emitState!("connected")
    await flushMicrotasks()
    expect(h.intervals.list[0]!.cleared).toBe(false)
    h.ble.connected = false
    h.ble.emitState!("disconnected")
    expect(h.intervals.list[0]!.cleared).toBe(true)
  })

  test("subsequent reconnect creates a fresh timer", async () => {
    const h = build()
    await h.core.start()
    h.ble.connected = true
    h.ble.emitState!("connected")
    await flushMicrotasks()
    expect(h.intervals.list.length).toBe(1)

    h.ble.connected = false
    h.ble.emitState!("disconnected")
    h.ble.connected = true
    h.ble.emitState!("connected")
    await flushMicrotasks()
    expect(h.intervals.list.length).toBe(2)
    expect(h.intervals.list[0]!.cleared).toBe(true)
    expect(h.intervals.list[1]!.cleared).toBe(false)
  })
})

describe("BleBuddyCore - sendHeartbeat", () => {
  test("returns false when not connected", async () => {
    const h = build()
    const ok = await h.core.sendHeartbeat({
      total: 0, running: 0, waiting: 0,
      msg: "idle", entries: [], tokens: 0, tokens_today: 0,
    })
    expect(ok).toBe(false)
  })

  test("encodes as newline-terminated JSON when connected", async () => {
    const h = build({ initiallyConnected: true })
    const ok = await h.core.sendHeartbeat({
      total: 1, running: 1, waiting: 0,
      msg: "working...", entries: [], tokens: 100, tokens_today: 100,
    })
    expect(ok).toBe(true)
    expect(h.ble.sends.length).toBe(1)
    expect(h.ble.sends[0]!.endsWith("\n")).toBe(true)
    const parsed = JSON.parse(h.ble.sends[0]!.trim())
    expect(parsed.total).toBe(1)
    expect(parsed.tokens).toBe(100)
  })

  test("returns false when transport.send fails", async () => {
    const h = build({ initiallyConnected: true })
    h.ble.failSend = true
    const ok = await h.core.sendHeartbeat({
      total: 1, running: 1, waiting: 0,
      msg: "x", entries: [], tokens: 0, tokens_today: 0,
    })
    expect(ok).toBe(false)
  })
})

describe("BleBuddyCore - processEvent", () => {
  test("delegates to the injected mapper", () => {
    const fn = (e: { type: string }) =>
      e.type === "session.created"
        ? { total: 1, running: 1, waiting: 0, msg: "x", entries: [], tokens: 0, tokens_today: 0 }
        : null
    const h = build({ mapperFn: fn })
    const r = h.core.processEvent({ type: "session.created", data: { id: "s1" } })
    expect(r).not.toBeNull()
    expect(r!.running).toBe(1)
    expect(h.mapper.events.length).toBe(1)
  })
})

describe("BleBuddyCore - pushFolder", () => {
  test("delegates to the folder pusher with bound send()", async () => {
    const h = build({ initiallyConnected: true })
    const result = await h.core.pushFolder("/character/MojiBuddy")
    expect(result.fileCount).toBe(1)
    expect(h.pusher.pushed[0]!.path).toBe("/character/MojiBuddy")
  })

  test("propagates pusher errors", async () => {
    const h = build({ initiallyConnected: true })
    h.pusher.error = new Error("payload too big")
    await expect(h.core.pushFolder("/big")).rejects.toThrow("payload too big")
  })
})

describe("BleBuddyCore - device data", () => {
  test("status ack with name updates deviceName", async () => {
    const h = build()
    await h.core.start()
    h.ble.emitData!({ ack: "status", ok: true, data: { name: "MojiBuddy" } })
    expect(h.core.getStatus().deviceName).toBe("MojiBuddy")
  })

  test("status ack without name does not crash and leaves deviceName undefined", async () => {
    const h = build()
    await h.core.start()
    h.ble.emitData!({ ack: "status", ok: true, data: {} })
    expect(h.core.getStatus().deviceName).toBeUndefined()
  })

  test("non-status ack is ignored", async () => {
    const h = build()
    await h.core.start()
    h.ble.emitData!({ ack: "rev", ok: true, data: { name: "ignored" } })
    expect(h.core.getStatus().deviceName).toBeUndefined()
  })
})

describe("BleBuddyCore - connection listeners", () => {
  test("addConnectionListener receives state transitions in order", async () => {
    const h = build()
    const seen: ConnectionState[] = []
    h.core.addConnectionListener((s) => seen.push(s))
    await h.core.start()
    h.ble.emitState!("scanning")
    h.ble.emitState!("connecting")
    h.ble.connected = true
    h.ble.emitState!("connected")
    h.ble.connected = false
    h.ble.emitState!("disconnected")
    expect(seen).toEqual(["scanning", "connecting", "connected", "disconnected"])
  })

  test("multiple listeners all fire", async () => {
    const h = build()
    const seenA: ConnectionState[] = []
    const seenB: ConnectionState[] = []
    h.core.addConnectionListener((s) => seenA.push(s))
    h.core.addConnectionListener((s) => seenB.push(s))
    await h.core.start()
    h.ble.emitState!("scanning")
    expect(seenA).toEqual(["scanning"])
    expect(seenB).toEqual(["scanning"])
  })
})
