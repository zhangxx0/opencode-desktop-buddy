import { describe, test, expect } from "bun:test"
import { createBleBuddyPlugin } from "../index"
import type { BuddyHeartbeat, BuddyState, ConnectionState } from "@opencode-ble-buddy/core"

// ---------- Mock BleBuddyCore ----------

interface MockCore {
  startCalls: number
  stopCalls: number
  connected: boolean
  status: BuddyState
  pushFolderResult: { success: boolean; bytesSent: number; fileCount: number }
  pushFolderError: Error | null
  events: Array<{ type: string; data: Record<string, unknown> }>
  heartbeatsSent: BuddyHeartbeat[]
  pushedPaths: string[]
  // injected mapper-like behavior
  mapEvent: (e: { type: string; data: Record<string, unknown> }) => BuddyHeartbeat | null
  start(): Promise<void>
  stop(): Promise<void>
  isConnected(): boolean
  getStatus(): BuddyState
  processEvent(e: { type: string; data: Record<string, unknown> }): BuddyHeartbeat | null
  sendHeartbeat(hb: BuddyHeartbeat): Promise<boolean>
  pushFolder(path: string): Promise<{ success: boolean; bytesSent: number; fileCount: number }>
  onConnectionChange(cb: (state: ConnectionState) => void): void
}

function makeMockCore(opts: {
  connected?: boolean
  mapEvent?: MockCore["mapEvent"]
  pushFolderError?: Error
} = {}): MockCore {
  const core: MockCore = {
    startCalls: 0,
    stopCalls: 0,
    connected: opts.connected ?? false,
    status: { connection: "disconnected", totalSessions: 0, totalTokens: 0 },
    pushFolderResult: { success: true, bytesSent: 1234, fileCount: 3 },
    pushFolderError: opts.pushFolderError ?? null,
    events: [],
    heartbeatsSent: [],
    pushedPaths: [],
    mapEvent: opts.mapEvent ?? (() => null),
    async start() { this.startCalls++ },
    async stop() { this.stopCalls++ },
    isConnected() { return this.connected },
    getStatus() { return { ...this.status } },
    processEvent(e) {
      this.events.push(e)
      return this.mapEvent(e)
    },
    async sendHeartbeat(hb) {
      this.heartbeatsSent.push(hb)
      return true
    },
    async pushFolder(path) {
      this.pushedPaths.push(path)
      if (this.pushFolderError) throw this.pushFolderError
      return this.pushFolderResult
    },
    onConnectionChange() { /* not exercised */ },
  }
  return core
}

function buildPlugin(core: MockCore) {
  // Cast to satisfy the BleBuddyCore type — the plugin only touches the
  // subset of methods our mock implements.
  return createBleBuddyPlugin({ core: core as unknown as Parameters<typeof createBleBuddyPlugin>[0] extends infer T ? T extends { core?: infer C } ? C : never : never })
}

// ---------- Tests ----------

describe("createBleBuddyPlugin - lifecycle", () => {
  test("does not auto-start until first event", async () => {
    const core = makeMockCore()
    const plugin = buildPlugin(core)
    expect(plugin.isStarted()).toBe(false)
    expect(core.startCalls).toBe(0)
  })

  test("first event triggers start exactly once", async () => {
    const core = makeMockCore()
    const plugin = buildPlugin(core)
    await plugin.event({ event: { type: "session.created", data: { id: "s1" } } })
    await plugin.event({ event: { type: "session.idle", data: { id: "s1" } } })
    expect(core.startCalls).toBe(1)
    expect(plugin.isStarted()).toBe(true)
  })

  test("autoStart=false skips core.start()", async () => {
    const core = makeMockCore()
    const plugin = createBleBuddyPlugin({
      core: core as unknown as Parameters<typeof createBleBuddyPlugin>[0] extends { core?: infer C } ? C : never,
      autoStart: false,
    })
    await plugin.event({ event: { type: "session.created", data: { id: "s1" } } })
    expect(core.startCalls).toBe(0)
  })

  test("getCore() returns the same instance passed in options", () => {
    const core = makeMockCore()
    const plugin = buildPlugin(core)
    expect(plugin.getCore()).toBe(core as unknown as ReturnType<typeof plugin.getCore>)
  })
})

describe("createBleBuddyPlugin - event forwarding", () => {
  test("forwards all events to core.processEvent", async () => {
    const core = makeMockCore()
    const plugin = buildPlugin(core)
    await plugin.event({ event: { type: "session.created", data: { id: "s1" } } })
    await plugin.event({ event: { type: "tool.execute.before", data: { tool: "Bash" } } })
    expect(core.events.length).toBe(2)
    expect(core.events[0]!.type).toBe("session.created")
    expect(core.events[1]!.type).toBe("tool.execute.before")
  })

  test("missing event.data is normalized to empty object", async () => {
    const core = makeMockCore()
    const plugin = buildPlugin(core)
    await plugin.event({ event: { type: "heartbeat.keepalive" } })
    expect(core.events[0]!.data).toEqual({})
  })

  test("when mapper returns a snapshot, sendHeartbeat is called", async () => {
    const snap: BuddyHeartbeat = {
      total: 1, running: 1, waiting: 0,
      msg: "working...", entries: [], tokens: 0, tokens_today: 0,
    }
    const core = makeMockCore({ mapEvent: () => snap })
    const plugin = buildPlugin(core)
    await plugin.event({ event: { type: "session.created", data: { id: "s1" } } })
    expect(core.heartbeatsSent.length).toBe(1)
    expect(core.heartbeatsSent[0]).toBe(snap)
  })

  test("when mapper returns null, sendHeartbeat is NOT called", async () => {
    const core = makeMockCore({ mapEvent: () => null })
    const plugin = buildPlugin(core)
    await plugin.event({ event: { type: "future.unknown", data: {} } })
    expect(core.heartbeatsSent.length).toBe(0)
  })
})

describe("createBleBuddyPlugin - ble_status tool", () => {
  test("returns serialized status JSON", async () => {
    const core = makeMockCore()
    core.status = {
      connection: "connected",
      deviceName: "OpenCode-AB12",
      totalSessions: 3,
      totalTokens: 540,
    }
    const plugin = buildPlugin(core)
    const result = await plugin.tool.ble_status.execute({} as any, {} as any)
    const out = typeof result === "string" ? result : (result as any).output ?? JSON.stringify(result)
    const parsed = JSON.parse(out)
    expect(parsed.connection).toBe("connected")
    expect(parsed.deviceName).toBe("OpenCode-AB12")
    expect(parsed.totalSessions).toBe(3)
  })
})

describe("createBleBuddyPlugin - ble_push_character tool", () => {
  test("returns error string when not connected", async () => {
    const core = makeMockCore({ connected: false })
    const plugin = buildPlugin(core)
    const out = await plugin.tool.ble_push_character.execute({ path: "/c/MojiBuddy" }, {} as any)
    const str = typeof out === "string" ? out : (out as any).output ?? JSON.stringify(out)
    expect(str).toContain("not connected")
    expect(core.pushedPaths.length).toBe(0)
  })

  test("delegates to core.pushFolder when connected", async () => {
    const core = makeMockCore({ connected: true })
    core.pushFolderResult = { success: true, bytesSent: 9876, fileCount: 5 }
    const plugin = buildPlugin(core)
    const out = await plugin.tool.ble_push_character.execute({ path: "/c/MojiBuddy" }, {} as any)
    const str = typeof out === "string" ? out : (out as any).output ?? JSON.stringify(out)
    expect(str).toContain("5 files")
    expect(str).toContain("9876")
    expect(core.pushedPaths).toEqual(["/c/MojiBuddy"])
  })

  test("captures pushFolder errors as friendly strings", async () => {
    const core = makeMockCore({
      connected: true,
      pushFolderError: new Error("Total size exceeds limit"),
    })
    const plugin = buildPlugin(core)
    const out = await plugin.tool.ble_push_character.execute({ path: "/big" }, {} as any)
    const str = typeof out === "string" ? out : (out as any).output ?? JSON.stringify(out)
    expect(str).toContain("Error:")
    expect(str).toContain("Total size exceeds limit")
  })
})

describe("createBleBuddyPlugin - tool descriptors", () => {
  test("exposes ble_status and ble_push_character with descriptions", () => {
    const core = makeMockCore()
    const plugin = buildPlugin(core)
    expect(plugin.tool.ble_status.description).toContain("BLE")
    expect(plugin.tool.ble_push_character.description).toContain("character")
  })
})
