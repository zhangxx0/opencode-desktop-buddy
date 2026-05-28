export interface BuddyHeartbeat {
  total: number
  running: number
  waiting: number
  msg: string
  entries: string[]
  tokens: number
  tokens_today: number
  prompt?: {
    id: string
    tool: string
    hint: string
  }
}

export interface BuddyStatusReport {
  ack: "status"
  ok: boolean
  data: {
    name?: string
    sec?: boolean
    bat?: { pct?: number; mV?: number; mA?: number; usb?: boolean }
    sys?: { up?: number; heap?: number }
    stats?: { appr?: number; deny?: number; vel?: number; nap?: number; lvl?: number }
  }
}

export interface BuddyAck {
  ack: string
  ok: boolean
  n?: number
  error?: string
}

export interface TurnEvent {
  evt: "turn"
  role: "assistant" | "user"
  content: Array<{ type: string; text?: string; [key: string]: unknown }>
}

export interface TimeSync {
  time: [number, number]
}

export interface OwnerCommand {
  cmd: "owner"
  name: string
}

export type BuddyDownlinkMessage =
  | BuddyHeartbeat
  | TurnEvent
  | TimeSync
  | OwnerCommand
  | { cmd: string; [key: string]: unknown }

export type BuddyUplinkMessage =
  | BuddyStatusReport
  | BuddyAck

export interface BleDeviceConfig {
  namePrefix: string
  serviceUuid: string
  rxUuid: string
  txUuid: string
}

export const NUS_CONFIG: BleDeviceConfig = {
  namePrefix: "OpenCode-",
  serviceUuid: "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
  rxUuid: "6e400002-b5a3-f393-e0a9-e50e24dcca9e",
  txUuid: "6e400003-b5a3-f393-e0a9-e50e24dcca9e",
}

export interface BleBuddyConfig {
  deviceNamePrefix?: string
  autoReconnect?: boolean
  reconnectMaxDelay?: number
  heartbeatInterval?: number
}

export type ConnectionState = "disconnected" | "scanning" | "connecting" | "connected"

export interface BuddyState {
  connection: ConnectionState
  deviceName?: string
  lastHeartbeat?: BuddyHeartbeat
  totalSessions: number
  totalTokens: number
}
