import type { BleBuddyConfig, ConnectionState, BleDeviceConfig } from "./types.js"
import { NUS_CONFIG } from "./types.js"
import { createLineDecoder } from "./protocol-codec.js"
import { BackoffScheduler } from "./backoff-scheduler.js"
import { appendFileSync } from "node:fs"
import { join } from "node:path"

const LOG_PATH = join(process.env.USERPROFILE ?? "C:\\Users\\86187", ".local", "share", "opencode", "ble-buddy.log")
function flog(msg: string) {
  try { appendFileSync(LOG_PATH, `[${new Date().toISOString()}] [core] ${msg}\n`) } catch {}
}

export type ConnectionCallback = (state: ConnectionState) => void
export type DataCallback = (data: Record<string, unknown>) => void

export interface PeripheralLike {
  advertisement?: { localName?: string; serviceUuids?: string[] }
  connectAsync: () => Promise<void>
  disconnectAsync: () => Promise<void>
  discoverServicesAsync: (uuids: string[]) => Promise<ServiceLike[]>
  once: (evt: string, cb: (...args: unknown[]) => void) => void
}

export interface ServiceLike {
  discoverCharacteristicsAsync: (uuids: string[]) => Promise<CharacteristicLike[]>
}

export interface CharacteristicLike {
  uuid: string
  subscribeAsync: () => Promise<void>
  on: (evt: string, cb: (data: Buffer) => void) => void
  writeAsync: (data: Buffer, withoutResponse: boolean) => Promise<void>
}

export interface NobleLike {
  on: (evt: string, cb: (...args: unknown[]) => void) => void
  startScanning: (serviceUuids?: string[], allowDuplicates?: boolean, cb?: (err?: Error) => void) => void
  stopScanning: (cb?: (err?: Error) => void) => void
  state?: string
}

/**
 * Returns a NobleLike implementation, or null when BLE is unavailable
 * (missing dependency, blocked permissions, etc).
 */
export type NobleProvider = () => Promise<NobleLike | null>

export interface BleManagerOptions {
  /** Inject a NobleLike provider for testing. Default loads `@stoprocent/noble`. */
  nobleProvider?: NobleProvider
  /** Override loggers for testing or custom log routing. */
  logger?: {
    warn: (msg: string) => void
    error: (msg: string, err?: unknown) => void
    info: (msg: string) => void
  }
  /** Override backoff timers for testing. */
  backoffSetTimeoutFn?: (cb: () => void, ms: number) => unknown
  backoffClearTimeoutFn?: (handle: unknown) => void
  /** Override post-discovery delay for testing. Default: 1000ms setTimeout. */
  postDiscoveryDelayFn?: () => Promise<void>
}

const DEFAULT_LOGGER = {
  warn: (m: string) => console.warn(m),
  error: (m: string, e?: unknown) => console.error(m, e),
  info: (m: string) => console.log(m),
}

const DEFAULT_NOBLE_PROVIDER: NobleProvider = async () => {
  try {
    const mod: unknown = await import("@stoprocent/noble")
    const m = mod as { default?: NobleLike } & NobleLike
    return (m.default ?? m) as NobleLike
  } catch {
    return null
  }
}

export class BleManager {
  private config: Required<BleBuddyConfig>
  private nusConfig: BleDeviceConfig
  private state: ConnectionState = "disconnected"
  private peripheral: PeripheralLike | null = null
  private rxCharacteristic: CharacteristicLike | null = null
  private noble: NobleLike | null = null
  private backoff: BackoffScheduler
  private lineDecoder = createLineDecoder()
  private onConnectionChange?: ConnectionCallback
  private onData?: DataCallback
  private nobleAvailable = false
  private nobleProvider: NobleProvider
  private logger: BleManagerOptions["logger"] & object
  private _started = false
  private _debugId = Math.random().toString(36).slice(2, 8)
  private _postDiscoveryDelay: () => Promise<void>

  constructor(config?: BleBuddyConfig, options: BleManagerOptions = {}) {
    flog(`BleManager constructed, id=${this._debugId}`)
    this.config = {
      deviceNamePrefix: config?.deviceNamePrefix ?? "OpenCode-",
      autoReconnect: config?.autoReconnect ?? true,
      reconnectMaxDelay: config?.reconnectMaxDelay ?? 30000,
      heartbeatInterval: config?.heartbeatInterval ?? 10000,
    }
    this.nusConfig = NUS_CONFIG
    this.nobleProvider = options.nobleProvider ?? DEFAULT_NOBLE_PROVIDER
    this.logger = options.logger ?? DEFAULT_LOGGER
    this.backoff = new BackoffScheduler({
      initialDelay: 1000,
      maxDelay: this.config.reconnectMaxDelay,
      setTimeoutFn: options.backoffSetTimeoutFn,
      clearTimeoutFn: options.backoffClearTimeoutFn,
    })
    this._postDiscoveryDelay = options.postDiscoveryDelayFn ?? (() => new Promise(r => setTimeout(r, 1000)))
  }

  async start(
    onConnectionChange: ConnectionCallback,
    onData: DataCallback
  ): Promise<void> {
    flog(`start() called, _started=${this._started}, id=${(this as any)._debugId}`)
    if (this._started) {
      flog("start() called again, already started — skipping")
      return
    }
    this._started = true
    this.onConnectionChange = onConnectionChange
    this.onData = onData

    this.logger.info("[ble-buddy] loading noble...")
    flog("loading noble...")
    const noble = await this.nobleProvider()
    if (!noble) {
      this.logger.warn("[ble-buddy] noble not available, BLE disabled")
      flog("noble not available, BLE disabled")
      this.nobleAvailable = false
      return
    }
    this.noble = noble
    this.nobleAvailable = true
    this.logger.info("[ble-buddy] noble loaded, initial state: " + String(noble.state))
    flog("noble loaded, initial state: " + String(noble.state))

    noble.on("stateChange", (state: unknown) => {
      this.logger.info("[ble-buddy] stateChange: " + String(state))
      flog("stateChange: " + String(state))
      if (state === "poweredOn") {
        this.startScan()
      } else {
        this.setState("disconnected")
      }
    })

    let discoverCount = 0
    noble.on("discover", (peripheral: unknown) => {
      const p = peripheral as PeripheralLike
      const name = p.advertisement?.localName ?? "unknown"
      const svcUuids = p.advertisement?.serviceUuids ?? []
      const nusUuid = "6e400001b5a3f393e0a9e50e24dcca9e"
      const hasNus = svcUuids.some(u => u.replace(/-/g, "").toLowerCase() === nusUuid)
      const nameMatch = name.startsWith(this.config.deviceNamePrefix)
      discoverCount++
      if (discoverCount <= 10 || nameMatch || hasNus) {
        flog(`discover #${discoverCount}: name="${name}" nameMatch=${nameMatch} hasNus=${hasNus}`)
      }
      if (nameMatch || hasNus) {
        this.logger.info("[ble-buddy] found device: " + name + (hasNus ? " (by NUS UUID)" : " (by name)"))
        flog(`connecting to "${name}" match=${nameMatch ? "name" : "nus-uuid"}`)
        noble.stopScanning()
        this.connect(p)
      }
    })

    if (noble.state === "poweredOn") {
      this.startScan()
    }
  }

  private startScan(): void {
    if (!this.nobleAvailable) {
      flog("startScan: skipped, noble not available")
      return
    }
    flog("startScan: stopping previous scan (if any), then starting new scan")
    this.setState("scanning")
    try { this.noble!.stopScanning() } catch { /* ignore */ }
    this.noble!.startScanning([], true, (err) => {
      if (err) {
        flog(`startScan: noble.startScanning error: ${err}`)
      } else {
        flog("startScan: noble.startScanning callback OK")
      }
    })
  }

  private async connect(peripheral: PeripheralLike): Promise<void> {
    this.setState("connecting")
    this.peripheral = peripheral
    const name = peripheral.advertisement?.localName ?? "unknown"
    this.logger.info("[ble-buddy] connecting to " + name + "...")
    flog("connecting to " + name + "...")

    try {
      await peripheral.connectAsync()
      flog("connected to " + name)

      peripheral.once("disconnect", () => {
        flog("disconnected from " + name)
        this.setState("disconnected")
        this.peripheral = null
        this.rxCharacteristic = null
        if (this.config.autoReconnect) {
          this.scheduleReconnect()
        }
      })

      await this.discoverChannels(peripheral)
      flog("NUS channels discovered, fully connected")
      await this._postDiscoveryDelay()

      flog("post-discovery delay complete, ready for writes")

      this.setState("connected")
      this.backoff.reset()
    } catch (err) {
      this.logger.error("[ble-buddy] connect failed:", err)
      flog(`connect FAILED: ${err}`)
      this.setState("disconnected")
      if (this.config.autoReconnect) {
        this.scheduleReconnect()
      }
    }
  }

  private async discoverChannels(peripheral: PeripheralLike): Promise<void> {
    flog("discoverServicesAsync: looking for NUS service " + this.nusConfig.serviceUuid)
    const services = await Promise.race([
      peripheral.discoverServicesAsync([this.nusConfig.serviceUuid]),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("discoverServices timeout")), 10000)),
    ])
    flog(`discoverServicesAsync: found ${services.length} service(s)`)
    const service = services[0]
    if (!service) throw new Error("NUS service not found")

    flog("discoverCharacteristicsAsync: looking for RX/TX chars")
    const chars = await Promise.race([
      service.discoverCharacteristicsAsync([this.nusConfig.rxUuid, this.nusConfig.txUuid]),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("discoverChars timeout")), 10000)),
    ])
    flog(`discoverCharacteristicsAsync: found ${chars.length} char(s)`)

    const norm = (u: string) => u.replace(/-/g, "").toLowerCase()
    const rxNorm = norm(this.nusConfig.rxUuid)
    const txNorm = norm(this.nusConfig.txUuid)
    for (const char of chars) {
      const cNorm = norm(char.uuid)
      if (cNorm === rxNorm) {
        this.rxCharacteristic = char
        flog("found RX characteristic (write)")
      } else if (cNorm === txNorm) {
        await char.subscribeAsync()
        char.on("data", (data: Buffer) => this.handleIncoming(data))
        flog("found TX characteristic (notify), subscribed")
      }
    }
    if (!this.rxCharacteristic) throw new Error("RX characteristic not found")
  }

  private handleIncoming(data: Buffer): void {
    if (!this.onData) return
    const str = data.toString("utf-8")
    for (const result of this.lineDecoder(str)) {
      this.onData(result)
    }
  }

  private _sendCount = 0
  private _consecutiveFailures = 0
  private _pendingSend: string | null = null
  private _writing = false
  private static readonly CHUNK_SIZE = 200
  private static readonly MAX_CONSECUTIVE_FAILURES = 5
  private static readonly WRITE_INTERVAL_MS = 50

  async send(data: string): Promise<boolean> {
    if (this.state !== "connected" && this.state !== "connecting") {
      return false
    }
    this._pendingSend = data
    if (!this._writing) {
      this._drainWrites()
    }
    return true
  }

  private async _drainWrites(): Promise<void> {
    this._writing = true
    while (this._pendingSend !== null) {
      const data = this._pendingSend
      this._pendingSend = null
      const ok = await this._doSend(data)
      if (!ok && this.state !== "connected") {
        this._writing = false
        return
      }
    }
    this._writing = false
  }

  private async _doSend(data: string): Promise<boolean> {
    if (!this.rxCharacteristic) {
      return false
    }
    const buf = Buffer.from(data, "utf-8")
    const isIdle = data.includes('"running":0')
    if (++this._sendCount <= 5 || this._sendCount % 50 === 0 || isIdle) {
      flog(`send() #${this._sendCount} writing ${buf.length} bytes (${Math.ceil(buf.length / BleManager.CHUNK_SIZE)} chunks): ${data.slice(0, 80)}`)
    }
    try {
      for (let offset = 0; offset < buf.length; offset += BleManager.CHUNK_SIZE) {
        const chunk = buf.subarray(offset, Math.min(offset + BleManager.CHUNK_SIZE, buf.length))
        await Promise.race([
          this.rxCharacteristic.writeAsync(chunk, false),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("write timeout")), 5000)),
        ])
        if (offset + BleManager.CHUNK_SIZE < buf.length) {
          await new Promise(r => setTimeout(r, BleManager.WRITE_INTERVAL_MS))
        }
      }
      this._consecutiveFailures = 0
      return true
    } catch (err) {
      this._consecutiveFailures++
      flog(`send() write error (${this._consecutiveFailures}/${BleManager.MAX_CONSECUTIVE_FAILURES}): ${err}, id=${this._debugId}`)
      if (this._consecutiveFailures >= BleManager.MAX_CONSECUTIVE_FAILURES) {
        flog(`too many consecutive failures, forcing disconnect`)
        this._consecutiveFailures = 0
        this.forceDisconnect()
      }
      return false
    }
  }

  private scheduleReconnect(): void {
    const delay = this.backoff.schedule(() => this.startScan())
    flog(`scheduleReconnect: will retry scan in ${delay}ms`)
    this.logger.info(`[ble-buddy] reconnecting in ${delay}ms`)
  }

  private forceDisconnect(): void {
    if (this.peripheral) {
      try {
        this.peripheral.disconnectAsync().catch(() => {})
      } catch { /* ignore */ }
    }
    this.rxCharacteristic = null
    this.setState("disconnected")
    this.scheduleReconnect()
  }

  private setState(state: ConnectionState): void {
    this.state = state
    this.onConnectionChange?.(state)
  }

  getState(): ConnectionState {
    return this.state
  }

  isConnected(): boolean {
    return this.state === "connected"
  }

  async stop(): Promise<void> {
    this.backoff.cancel()
    if (this.peripheral) {
      try {
        await this.peripheral.disconnectAsync()
      } catch { /* ignore */ }
    }
    this.setState("disconnected")
  }
}
