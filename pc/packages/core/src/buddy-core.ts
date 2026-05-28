import { BleManager } from "./ble-manager.js"
import { EventMapper } from "./event-mapper.js"
import { FolderPusher } from "./folder-push.js"
import { encodeHeartbeat, encodeTimeSync } from "./protocol-codec.js"
import type { BuddyHeartbeat, BuddyState, BleBuddyConfig, ConnectionState } from "./types.js"
import { appendFileSync } from "node:fs"
import { join } from "node:path"

const LP = join(process.env.USERPROFILE ?? "C:\\Users\\86187", ".local", "share", "opencode", "ble-buddy.log")
function flog(msg: string) {
  try { appendFileSync(LP, `[${new Date().toISOString()}] [core] ${msg}\n`) } catch {}
}

/**
 * Minimal interface BleBuddyCore depends on. The real BleManager satisfies
 * this; tests inject a fake implementation.
 */
export interface BleTransport {
  start(
    onConnectionChange: (state: ConnectionState) => void,
    onData: (data: Record<string, unknown>) => void
  ): Promise<void>
  stop(): Promise<void>
  send(data: string): Promise<boolean>
  isConnected(): boolean
}

/**
 * Minimal interface for event-to-heartbeat mapping. EventMapper satisfies this;
 * tests can inject a stub.
 */
export interface EventTranslator {
  processEvent(event: { type: string; data: Record<string, unknown> }): BuddyHeartbeat | null
}

/**
 * Minimal interface for folder pushing. FolderPusher satisfies this.
 */
export interface FolderTransport {
  push(
    folderPath: string,
    send: (data: string) => Promise<boolean>,
    onProgress?: (file: string, sent: number, total: number) => void
  ): Promise<{ success: boolean; bytesSent: number; fileCount: number }>
}

export interface BleBuddyCoreOptions {
  /** Override the BLE transport (default: new BleManager(config)). */
  bleTransport?: BleTransport
  /** Override the event mapper (default: new EventMapper()). */
  eventMapper?: EventTranslator
  /** Override the folder pusher (default: new FolderPusher()). */
  folderPusher?: FolderTransport
  /** Override setInterval (testing). */
  setIntervalFn?: (cb: () => void, ms: number) => unknown
  /** Override clearInterval (testing). */
  clearIntervalFn?: (handle: unknown) => void
}

export class BleBuddyCore {
  private ble: BleTransport
  private mapper: EventTranslator
  private pusher: FolderTransport
  private state: BuddyState
  private heartbeatTimer: unknown = null
  private config: Required<BleBuddyConfig>
  private connectionCallbacks: ((state: ConnectionState) => void)[] = []
  private setIntervalFn: (cb: () => void, ms: number) => unknown
  private clearIntervalFn: (handle: unknown) => void
  private _started = false
  private _debugId = Math.random().toString(36).slice(2, 8)
  private _lastSentJson = ""

  constructor(config?: BleBuddyConfig, options: BleBuddyCoreOptions = {}) {
    this.config = {
      deviceNamePrefix: config?.deviceNamePrefix ?? "OpenCode-",
      autoReconnect: config?.autoReconnect ?? true,
      reconnectMaxDelay: config?.reconnectMaxDelay ?? 30000,
      heartbeatInterval: config?.heartbeatInterval ?? 10000,
    }
    this.ble = options.bleTransport ?? new BleManager(config)
    this.mapper = options.eventMapper ?? new EventMapper()
    this.pusher = options.folderPusher ?? new FolderPusher()
    this.setIntervalFn = options.setIntervalFn ?? ((cb, ms) => setInterval(cb, ms))
    this.clearIntervalFn = options.clearIntervalFn ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>))
    this.state = {
      connection: "disconnected",
      totalSessions: 0,
      totalTokens: 0,
    }
  }

  async start(): Promise<void> {
    if (this._started) return
    this._started = true
    flog(`BleBuddyCore.start(), id=${this._debugId}`)
    await this.ble.start(
      (state) => this.handleConnectionChange(state),
      (data) => this.onDeviceData(data)
    )
  }

  async stop(): Promise<void> {
    this.clearHeartbeatTimer()
    await this.ble.stop()
  }

  async sendHeartbeat(snapshot: BuddyHeartbeat): Promise<boolean> {
    if (!this.ble.isConnected()) return false
    const json = encodeHeartbeat(snapshot)
    if (json === this._lastSentJson) return true
    const result = await this.ble.send(json)
    if (result) this._lastSentJson = json
    return result
  }

  async pushFolder(
    path: string,
    onProgress?: (file: string, sent: number, total: number) => void
  ): Promise<{ success: boolean; bytesSent: number; fileCount: number }> {
    return this.pusher.push(path, (data) => this.ble.send(data), onProgress)
  }

  processEvent(event: { type: string; data: Record<string, unknown> }): BuddyHeartbeat | null {
    return this.mapper.processEvent(event)
  }

  getStatus(): BuddyState {
    return { ...this.state }
  }

  isConnected(): boolean {
    return this.ble.isConnected()
  }

  /**
   * Register a listener for BLE connection state changes.
   * Multiple listeners are supported; each is called in registration order.
   */
  addConnectionListener(cb: (state: ConnectionState) => void): void {
    this.connectionCallbacks.push(cb)
  }

  private handleConnectionChange(state: ConnectionState): void {
    this.state.connection = state
    this.connectionCallbacks.forEach((cb) => cb(state))

    if (state === "connected") {
      this.onConnected()
    } else if (state === "disconnected") {
      this.clearHeartbeatTimer()
    }
  }

  private async onConnected(): Promise<void> {
    await this.ble.send(encodeTimeSync())
    this.startHeartbeatTimer()
  }

  private startHeartbeatTimer(): void {
    this.clearHeartbeatTimer()
    this.heartbeatTimer = this.setIntervalFn(() => {
      const hb = this.mapper.processEvent({ type: "heartbeat.keepalive", data: {} })
      if (hb) this.sendHeartbeat(hb)
    }, this.config.heartbeatInterval)
  }

  private clearHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null) {
      this.clearIntervalFn(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private onDeviceData(data: Record<string, unknown>): void {
    if (data.ack === "status" && data.data) {
      const statusData = data.data as { name?: string }
      if (statusData.name) {
        this.state.deviceName = statusData.name
      }
    }
  }
}
