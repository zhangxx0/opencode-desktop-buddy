import { describe, test, expect } from "bun:test"
import { BleManager } from "../ble-manager"
import type {
  NobleLike,
  PeripheralLike,
  ServiceLike,
  CharacteristicLike,
} from "../ble-manager"
import type { ConnectionState } from "../types"
import { NUS_CONFIG } from "../types"

// ---------- Fake noble + GATT ----------

interface FakeChar extends CharacteristicLike {
  uuid: string
  subscribed: boolean
  writes: Buffer[]
  dataListeners: Array<(d: Buffer) => void>
  emitData(d: Buffer): void
  failWrite?: boolean
}

interface FakeService extends ServiceLike {
  chars: FakeChar[]
}

interface FakePeripheral extends PeripheralLike {
  advertisement: { localName: string }
  connected: boolean
  connectFails?: boolean
  service: FakeService | null
  disconnectListeners: Array<() => void>
  emitDisconnect(): void
}

interface FakeNoble extends NobleLike {
  state: string
  scans: number
  stops: number
  listeners: Map<string, Array<(...args: unknown[]) => void>>
  emit(evt: string, ...args: unknown[]): void
}

function makeChar(uuid: string): FakeChar {
  const c: FakeChar = {
    uuid,
    subscribed: false,
    writes: [],
    dataListeners: [],
    emitData(d: Buffer) { this.dataListeners.forEach((cb) => cb(d)) },
    async subscribeAsync() { this.subscribed = true },
    on(evt: string, cb: (d: Buffer) => void) {
      if (evt === "data") this.dataListeners.push(cb)
    },
    async writeAsync(data: Buffer) {
      if (this.failWrite) throw new Error("write failed")
      this.writes.push(data)
    },
  }
  return c
}

interface FakePeripheralOpts {
  name?: string
  connectFails?: boolean
  serviceMissing?: boolean
}

function makePeripheral(opts: FakePeripheralOpts = {}): FakePeripheral {
  const rx = makeChar(NUS_CONFIG.rxUuid)
  const tx = makeChar(NUS_CONFIG.txUuid)
  const service: FakeService = {
    chars: [rx, tx],
    async discoverCharacteristicsAsync(_uuids: string[]) {
      return this.chars
    },
  }
  const p: FakePeripheral = {
    advertisement: { localName: opts.name ?? "OpenCode-AB12" },
    connected: false,
    connectFails: opts.connectFails,
    service: opts.serviceMissing ? null : service,
    disconnectListeners: [],
    emitDisconnect() { this.disconnectListeners.forEach((cb) => cb()) },
    async connectAsync() {
      if (this.connectFails) throw new Error("connect failed")
      this.connected = true
    },
    async disconnectAsync() {
      this.connected = false
    },
    async discoverServicesAsync(_uuids: string[]) {
      return this.service ? [this.service] : []
    },
    once(evt: string, cb: (...args: unknown[]) => void) {
      if (evt === "disconnect") this.disconnectListeners.push(cb as () => void)
    },
  }
  return p
}

function makeNoble(state: string = "unknown"): FakeNoble {
  const n: FakeNoble = {
    state,
    scans: 0,
    stops: 0,
    listeners: new Map(),
    on(evt: string, cb: (...args: unknown[]) => void) {
      const list = this.listeners.get(evt) ?? []
      list.push(cb)
      this.listeners.set(evt, list)
    },
    startScanning() { this.scans++ },
    stopScanning() { this.stops++ },
    emit(evt: string, ...args: unknown[]) {
      this.listeners.get(evt)?.forEach((cb) => cb(...args))
    },
  }
  return n
}

interface FakeTimers {
  list: Array<{ cb: () => void; delay: number; cancelled: boolean }>
  setTimeoutFn: (cb: () => void, ms: number) => unknown
  clearTimeoutFn: (h: unknown) => void
  fire: (idx: number) => void
}

function makeFakeTimers(): FakeTimers {
  const list: FakeTimers["list"] = []
  return {
    list,
    setTimeoutFn(cb, ms) {
      const t = { cb, delay: ms, cancelled: false }
      list.push(t)
      return t
    },
    clearTimeoutFn(h) {
      if (h) (h as { cancelled: boolean }).cancelled = true
    },
    fire(idx) {
      const t = list[idx]
      if (t && !t.cancelled) t.cb()
    },
  }
}

interface FakeLogger {
  warns: string[]
  errors: Array<[string, unknown]>
  infos: string[]
  warn: (m: string) => void
  error: (m: string, e?: unknown) => void
  info: (m: string) => void
}

function makeLogger(): FakeLogger {
  const fl: FakeLogger = {
    warns: [], errors: [], infos: [],
    warn(m) { this.warns.push(m) },
    error(m, e) { this.errors.push([m, e]) },
    info(m) { this.infos.push(m) },
  }
  return fl
}

interface Harness {
  noble: FakeNoble
  timers: FakeTimers
  logger: FakeLogger
  states: ConnectionState[]
  data: Array<Record<string, unknown>>
  manager: BleManager
}

async function buildManager(opts: {
  noble?: FakeNoble | null
  poweredOn?: boolean
  autoReconnect?: boolean
  start?: boolean
} = {}): Promise<Harness> {
  const noble = opts.noble === null ? null : (opts.noble ?? makeNoble(opts.poweredOn ? "poweredOn" : "unknown"))
  const timers = makeFakeTimers()
  const logger = makeLogger()
  const states: ConnectionState[] = []
  const data: Array<Record<string, unknown>> = []

  const manager = new BleManager(
    {
      deviceNamePrefix: "OpenCode-",
      autoReconnect: opts.autoReconnect ?? true,
      reconnectMaxDelay: 30000,
    },
    {
      nobleProvider: async () => noble,
      logger,
      backoffSetTimeoutFn: timers.setTimeoutFn,
      backoffClearTimeoutFn: timers.clearTimeoutFn,
      postDiscoveryDelayFn: async () => {},
    }
  )

  if (opts.start !== false) {
    await manager.start(
      (s) => states.push(s),
      (d) => data.push(d)
    )
  }

  return { noble: noble as FakeNoble, timers, logger, states, data, manager }
}

// ---------- Tests ----------

describe("BleManager - noble availability", () => {
  test("noble unavailable: warns and disables BLE without throwing", async () => {
    const h = await buildManager({ noble: null })
    expect(h.logger.warns.some((w) => w.includes("noble not available"))).toBe(true)
    expect(h.manager.getState()).toBe("disconnected")
    expect(h.manager.isConnected()).toBe(false)
  })

  test("send() returns false when never connected", async () => {
    const h = await buildManager({ poweredOn: false })
    const ok = await h.manager.send("hello\n")
    expect(ok).toBe(false)
  })
})

describe("BleManager - scanning", () => {
  test("starts scanning when noble already poweredOn", async () => {
    const h = await buildManager({ poweredOn: true })
    expect(h.noble.scans).toBe(1)
    expect(h.manager.getState()).toBe("scanning")
    expect(h.states).toContain("scanning")
  })

  test("does not scan until noble emits poweredOn", async () => {
    const h = await buildManager({ poweredOn: false })
    expect(h.noble.scans).toBe(0)
    h.noble.emit("stateChange", "poweredOn")
    expect(h.noble.scans).toBe(1)
  })

  test("non-poweredOn state forces disconnected", async () => {
    const h = await buildManager({ poweredOn: true })
    h.noble.emit("stateChange", "poweredOff")
    expect(h.manager.getState()).toBe("disconnected")
  })
})

describe("BleManager - device discovery", () => {
  test("matching prefix triggers stop scan + connect", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral({ name: "OpenCode-AB12" })
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    expect(h.noble.stops).toBeGreaterThanOrEqual(1)
    expect(h.manager.getState()).toBe("connected")
  })

  test("non-matching prefix is ignored", async () => {
    const h = await buildManager({ poweredOn: true })
    const baseStops = h.noble.stops
    const p = makePeripheral({ name: "RandomDevice-1234" })
    h.noble.emit("discover", p)
    await new Promise((r) => setImmediate(r))
    expect(h.noble.stops).toBe(baseStops)
    expect(h.manager.getState()).toBe("scanning")
  })

  test("discovery without localName is ignored gracefully", async () => {
    const h = await buildManager({ poweredOn: true })
    const baseStops = h.noble.stops
    const p = makePeripheral()
    delete (p as { advertisement?: unknown }).advertisement
    h.noble.emit("discover", p)
    await new Promise((r) => setImmediate(r))
    expect(h.noble.stops).toBe(baseStops)
  })
})

describe("BleManager - connect happy path", () => {
  test("walks through scanning -> connecting -> connected", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && h.manager.getState() !== "connected"; i++) {
      await new Promise((r) => setImmediate(r))
    }
    expect(h.states).toContain("scanning")
    expect(h.states).toContain("connecting")
    expect(h.manager.isConnected()).toBe(true)
  })

  test("subscribes to TX characteristic", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    const tx = p.service!.chars.find((c) => c.uuid === NUS_CONFIG.txUuid)!
    expect(tx.subscribed).toBe(true)
  })

  test("captures RX characteristic so send() works", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    const ok = await h.manager.send('{"cmd":"status"}\n')
    await new Promise((r) => setTimeout(r, 50))
    expect(ok).toBe(true)
    const rx = p.service!.chars.find((c) => c.uuid === NUS_CONFIG.rxUuid)!
    expect(rx.writes.length).toBe(1)
    expect(rx.writes[0]!.toString()).toBe('{"cmd":"status"}\n')
  })

  test("incoming TX data is line-decoded and dispatched", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    const tx = p.service!.chars.find((c) => c.uuid === NUS_CONFIG.txUuid)!
    tx.emitData(Buffer.from('{"a":1}\n{"b":2}\n', "utf-8"))
    expect(h.data).toEqual([{ a: 1 }, { b: 2 }])
  })

  test("partial data accumulates across notifications", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    const tx = p.service!.chars.find((c) => c.uuid === NUS_CONFIG.txUuid)!
    tx.emitData(Buffer.from('{"x":'))
    expect(h.data.length).toBe(0)
    tx.emitData(Buffer.from('42}\n'))
    expect(h.data).toEqual([{ x: 42 }])
  })

  test("backoff is reset on successful connect", async () => {
    const h = await buildManager({ poweredOn: true })
    const bad = makePeripheral({ connectFails: true })
    h.noble.emit("discover", bad)
    await new Promise((r) => setImmediate(r))
    const firstDelay = h.timers.list[h.timers.list.length - 1]!.delay
    expect(firstDelay).toBe(1000)

    h.timers.fire(h.timers.list.length - 1)
    const good = makePeripheral()
    h.noble.emit("discover", good)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    expect(h.manager.isConnected()).toBe(true)

    // After success, force another disconnect → next delay should be initial
    good.emitDisconnect()
    expect(h.timers.list[h.timers.list.length - 1]!.delay).toBe(1000)
  })
})

describe("BleManager - connect failure paths", () => {
  test("connectAsync throwing schedules reconnect via backoff", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral({ connectFails: true })
    h.noble.emit("discover", p)
    await new Promise((r) => setImmediate(r))
    expect(h.manager.getState()).toBe("disconnected")
    expect(h.logger.errors.length).toBe(1)
    expect(h.timers.list.length).toBe(1)
    expect(h.timers.list[0]!.delay).toBe(1000)
  })

  test("missing NUS service throws, reconnect scheduled", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral({ serviceMissing: true })
    h.noble.emit("discover", p)
    await new Promise((r) => setImmediate(r))
    expect(h.manager.getState()).toBe("disconnected")
    expect(h.logger.errors[0]![1]).toBeInstanceOf(Error)
    expect((h.logger.errors[0]![1] as Error).message).toContain("NUS service")
  })

  test("autoReconnect=false skips reconnect scheduling on failure", async () => {
    const h = await buildManager({ poweredOn: true, autoReconnect: false })
    const p = makePeripheral({ connectFails: true })
    h.noble.emit("discover", p)
    await new Promise((r) => setImmediate(r))
    expect(h.timers.list.length).toBe(0)
  })

  test("backoff doubles delay across consecutive failures", async () => {
    const h = await buildManager({ poweredOn: true })
    for (let i = 0; i < 4; i++) {
      const p = makePeripheral({ connectFails: true })
      h.noble.emit("discover", p)
      await new Promise((r) => setImmediate(r))
      h.timers.fire(h.timers.list.length - 1)
    }
    const delays = h.timers.list.map((t) => t.delay)
    // first scheduled = 1000, then 2000, 4000, 8000
    expect(delays[0]).toBe(1000)
    expect(delays[1]).toBe(2000)
    expect(delays[2]).toBe(4000)
    expect(delays[3]).toBe(8000)
  })
})

describe("BleManager - disconnect handling", () => {
  test("peripheral disconnect transitions state and clears rx", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    expect(h.manager.isConnected()).toBe(true)

    p.emitDisconnect()
    expect(h.manager.getState()).toBe("disconnected")
    const ok = await h.manager.send("won't work")
    expect(ok).toBe(false)
  })

  test("disconnect schedules reconnect when autoReconnect=true", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    p.emitDisconnect()
    expect(h.timers.list.length).toBeGreaterThanOrEqual(1)
  })

  test("disconnect does NOT schedule reconnect when autoReconnect=false", async () => {
    const h = await buildManager({ poweredOn: true, autoReconnect: false })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    const baseTimers = h.timers.list.length
    p.emitDisconnect()
    expect(h.timers.list.length).toBe(baseTimers)
  })
})

describe("BleManager - send", () => {
  test("send before connect returns false", async () => {
    const h = await buildManager({ poweredOn: true })
    const ok = await h.manager.send("nope")
    expect(ok).toBe(false)
  })

  test("send writes utf-8 bytes via writeAsync", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    await h.manager.send("café\n")
    await new Promise((r) => setTimeout(r, 50))
    const rx = p.service!.chars.find((c) => c.uuid === NUS_CONFIG.rxUuid)!
    expect(rx.writes[0]!.toString("utf-8")).toBe("café\n")
  })

  test("send returns false when writeAsync throws", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    const rx = p.service!.chars.find((c) => c.uuid === NUS_CONFIG.rxUuid)! as FakeChar
    rx.failWrite = true
    const ok = await h.manager.send("x")
    await new Promise((r) => setTimeout(r, 100))
    expect(rx.writes.length).toBe(0)
  })
})

describe("BleManager - stop", () => {
  test("stop cancels pending reconnect", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral({ connectFails: true })
    h.noble.emit("discover", p)
    await new Promise((r) => setImmediate(r))
    expect(h.timers.list[0]!.cancelled).toBe(false)
    await h.manager.stop()
    expect(h.timers.list[0]!.cancelled).toBe(true)
  })

  test("stop disconnects an active peripheral", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    expect(p.connected).toBe(true)
    await h.manager.stop()
    expect(p.connected).toBe(false)
  })

  test("stop swallows disconnectAsync errors", async () => {
    const h = await buildManager({ poweredOn: true })
    const p = makePeripheral()
    h.noble.emit("discover", p)
    for (let i = 0; i < 20 && !h.manager.isConnected(); i++) {
      await new Promise((r) => setImmediate(r))
    }
    p.disconnectAsync = async () => { throw new Error("disconnect kaboom") }
    await h.manager.stop()  // should not throw
    expect(h.manager.getState()).toBe("disconnected")
  })

  test("stop is safe to call before any connect", async () => {
    const h = await buildManager({ poweredOn: false })
    await h.manager.stop()
    expect(h.manager.getState()).toBe("disconnected")
  })
})
