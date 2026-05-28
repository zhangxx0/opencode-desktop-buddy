import { BleBuddyCore } from "@opencode-ble-buddy/core"
import type { BleBuddyConfig } from "@opencode-ble-buddy/core"
import { tool } from "@opencode-ai/plugin"
import type { ToolDefinition } from "@opencode-ai/plugin"
import { appendFileSync, writeFileSync, existsSync, readFileSync, unlinkSync, openSync, closeSync, writeSync, statSync } from "node:fs"
import { join } from "node:path"

const LOG_PATH = join(process.env.USERPROFILE ?? "C:\\Users\\86187", ".local", "share", "opencode", "ble-buddy.log")
const LOCK_PATH = join(process.env.USERPROFILE ?? "C:\\Users\\86187", ".local", "share", "opencode", "ble-buddy.lock")
function log(msg: string) {
  try { appendFileSync(LOG_PATH, `[${new Date().toISOString()}] [pid=${process.pid}] ${msg}\n`) } catch {}
}

const INSTANCE_ID = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`

function tryAcquireLock(): boolean {
  try {
    const fd = openSync(LOCK_PATH, "wx")
    writeSync(fd, INSTANCE_ID)
    closeSync(fd)
    log(`lock acquired: ${INSTANCE_ID}`)
    return true
  } catch {
    try {
      const stat = statSync(LOCK_PATH)
      if (Date.now() - stat.mtimeMs > 30000) {
        log("stale lock detected, removing")
        try { unlinkSync(LOCK_PATH) } catch {}
        try {
          const fd = openSync(LOCK_PATH, "wx")
          writeSync(fd, INSTANCE_ID)
          closeSync(fd)
          log(`lock acquired after cleanup: ${INSTANCE_ID}`)
          return true
        } catch { return false }
      }
      const holder = readFileSync(LOCK_PATH, "utf-8").trim()
      log(`lock held by: ${holder}, this: ${INSTANCE_ID}`)
      return false
    } catch {
      return false
    }
  }
}

export interface OpenCodeEvent {
  type: string
  properties?: Record<string, unknown>
  id?: string
  [key: string]: unknown
}

export interface BleBuddyPluginOptions {
  core?: BleBuddyCore
  config?: BleBuddyConfig
  autoStart?: boolean
}

export interface BleBuddyPluginResult {
  isStarted(): boolean
  getCore(): BleBuddyCore
  event: (input: { event: OpenCodeEvent }) => Promise<void>
  tool: Record<string, ToolDefinition>
}

export function createBleBuddyPlugin(options: BleBuddyPluginOptions = {}): BleBuddyPluginResult {
  const isInjectedCore = !!options.core
  const core = options.core ?? new BleBuddyCore(options.config)
  const autoStart = options.autoStart ?? true
  let started = false
  let isLockHolder = false
  const pluginId = Math.random().toString(36).slice(2, 8)
  log(`createBleBuddyPlugin() called, pluginId=${pluginId}`)

  const ensureStarted = async (): Promise<void> => {
    if (started || !autoStart) return
    started = true
    log(`ensureStarted: pluginId=${pluginId}`)
    if (!isInjectedCore && !tryAcquireLock()) {
      log("not lock holder, skipping BLE start")
      return
    }
    isLockHolder = true
    log("ensureStarted: calling core.start()")
    try {
      await core.start()
      log("core.start() completed")
    } catch (err) {
      log(`core.start() failed: ${err}`)
    }
  }

  const bleStatusTool = tool({
    description: "Check BLE buddy connection status. Returns connection state, device name, session count.",
    args: {},
    async execute() {
      const status = core.getStatus()
      return JSON.stringify(status, null, 2)
    },
  })

  const blePushCharacterTool = tool({
    description: "Push a character pack folder to the connected BLE device.",
    args: {
      path: tool.schema.string().describe("Absolute path to the character pack folder"),
    },
    async execute(args: { path: string }) {
      if (!core.isConnected()) {
        return "Error: BLE device not connected"
      }
      try {
        const result = await core.pushFolder(args.path)
        return `Pushed ${result.fileCount} files (${result.bytesSent} bytes) successfully`
      } catch (err) {
        return `Error: ${(err as Error).message}`
      }
    },
  })

  return {
    isStarted(): boolean {
      return started
    },
    getCore(): BleBuddyCore {
      return core
    },
    event: async ({ event }: { event: OpenCodeEvent }) => {
      await ensureStarted()
      if (event.type === "session.status" || event.type === "session.updated" || event.type === "session.idle") {
        log(`RAW ${event.type}: ${JSON.stringify(event.properties ?? {}).slice(0, 200)}`)
      }
      const snapshot = core.processEvent({ type: event.type, data: event.properties ?? {} })
      if (snapshot && isLockHolder) {
        log(`hb: t=${snapshot.total} r=${snapshot.running} w=${snapshot.waiting} msg=${snapshot.msg} evt=${event.type}`)
        const sent = await core.sendHeartbeat(snapshot)
        log(`sendHeartbeat result: ${sent}`)
      }
    },
    tool: {
      ble_status: bleStatusTool,
      ble_push_character: blePushCharacterTool,
    },
  }
}

const GLOBAL_KEY = "__BLE_BUDDY_PLUGIN__" as const

export const BleBuddyPlugin = async () => {
  const g = globalThis as Record<string, unknown>
  if (g[GLOBAL_KEY]) {
    log("returning existing singleton plugin instance")
    return g[GLOBAL_KEY] as BleBuddyPluginResult
  }
  log("plugin loaded, creating plugin instance...")
  const instance = createBleBuddyPlugin()
  g[GLOBAL_KEY] = instance
  return instance
}

export default BleBuddyPlugin
