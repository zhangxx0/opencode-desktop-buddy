import type { BuddyHeartbeat } from "./types.js"

interface OpenCodeEvent {
  type: string
  data: Record<string, unknown>
}

interface SessionState {
  id: string
  status: "running" | "idle" | "waiting" | "error" | "completed" | "deleted"
  createdAt: number
  errorMessage?: string
}

type EventHandler = (data: Record<string, unknown>) => void

export interface EventMapperOptions {
  /**
   * Called once per unique unrecognized event type. Useful for diagnosing
   * OpenCode protocol changes without spamming logs. Pass a no-op to silence.
   * Default: writes a single line to console.warn per unique unknown type.
   */
  onUnknownEvent?: (eventType: string, data: Record<string, unknown>) => void
}

export class EventMapper {
  private sessions = new Map<string, SessionState>()
  private recentEntries: string[] = []
  private totalTokens = 0
  private todayTokens = 0
  private todayDate = new Date().toDateString()
  private lastToolHint: string | null = null
  private lastToolName: string | null = null
  private lastError: string | null = null
  private pendingPromptId: string | null = null
  private stepDepth = 0
  private handlers: Map<string, EventHandler>
  private seenUnknownTypes = new Set<string>()
  private onUnknownEvent: (eventType: string, data: Record<string, unknown>) => void

  constructor(options: EventMapperOptions = {}) {
    this.handlers = this.buildHandlers()
    this.onUnknownEvent = options.onUnknownEvent ?? defaultUnknownEventLogger
  }

  processEvent(event: OpenCodeEvent): BuddyHeartbeat | null {
    const handler = this.handlers.get(event.type)
    if (!handler) {
      this.reportUnknown(event)
      return null
    }
    this.maybeRollDay()
    handler(event.data)
    return this.buildHeartbeat()
  }

  /** Returns the set of unrecognized event types observed since construction or reset. */
  getUnknownEventTypes(): string[] {
    return Array.from(this.seenUnknownTypes)
  }

  reset(): void {
    this.sessions.clear()
    this.recentEntries = []
    this.totalTokens = 0
    this.todayTokens = 0
    this.lastToolHint = null
    this.lastToolName = null
    this.lastError = null
    this.pendingPromptId = null
    this.stepDepth = 0
    this.seenUnknownTypes.clear()
  }

  private reportUnknown(event: OpenCodeEvent): void {
    if (this.seenUnknownTypes.has(event.type)) return
    this.seenUnknownTypes.add(event.type)
    this.onUnknownEvent(event.type, event.data)
  }

  private buildHandlers(): Map<string, EventHandler> {
    const m = new Map<string, EventHandler>()
    m.set("session.created", (d) => this.onSessionCreated(d))
    m.set("session.updated", (d) => this.onSessionUpdated(d))
    m.set("session.status", (d) => this.onSessionStatus(d))
    m.set("session.idle", (d) => this.onSessionIdle(d))
    m.set("session.deleted", (d) => this.onSessionDeleted(d))
    m.set("session.error", (d) => this.onSessionError(d))
    m.set("session.completed", (d) => this.onSessionCompleted(d))
    m.set("session.diff", () => { /* ui diff, no state change */ })
    m.set("message.created", (d) => this.onMessage(d))
    m.set("message.updated", (d) => this.onMessage(d))
    m.set("message.part.updated", (d) => this.onMessagePart(d))
    m.set("message.part.delta", (d) => this.onMessagePart(d))
    m.set("tool.execute.before", (d) => this.onToolBefore(d))
    m.set("tool.execute.after", (d) => this.onToolAfter(d))
    m.set("tool.execute.error", (d) => this.onToolError(d))
    m.set("permission.asked", (d) => this.onPermissionAsked(d))
    m.set("permission.replied", (d) => this.onPermissionReplied(d))
    m.set("permission.responded", (d) => this.onPermissionReplied(d))
    m.set("step.started", () => this.onStepStarted())
    m.set("step.finished", () => this.onStepFinished())
    m.set("heartbeat.keepalive", () => { /* no-op, just emit */ })
    return m
  }

  private onSessionCreated(d: Record<string, unknown>): void {
    const info = d.info as Record<string, unknown> | undefined
    const id = (info?.id as string) || (d.id as string) || (d.sessionID as string)
    if (!id) return
    this.sessions.set(id, {
      id,
      status: "running",
      createdAt: ((info?.time as Record<string, unknown>)?.created as number) || Date.now(),
    })
  }

  private onSessionUpdated(d: Record<string, unknown>): void {
    const info = d.info as Record<string, unknown> | undefined
    const id = (info?.id as string) || (d.id as string) || (d.sessionID as string)
    if (!id) return
    let existing = this.sessions.get(id)
    if (!existing) {
      existing = { id, status: "running", createdAt: Date.now() }
      this.sessions.set(id, existing)
    }
    if (d.status) {
      const st = d.status as Record<string, unknown>
      if (st && typeof st === "object" && st.type) {
        existing.status = st.type === "busy" ? "running" : (st.type as SessionState["status"])
      } else {
        existing.status = d.status as SessionState["status"]
      }
    }
  }

  private onSessionStatus(d: Record<string, unknown>): void {
    const id = (d.sessionID as string) || (d.id as string)
    if (!id) return
    let existing = this.sessions.get(id)
    if (!existing) {
      existing = { id, status: "running", createdAt: Date.now() }
      this.sessions.set(id, existing)
    }
    if (d.status) {
      const st = d.status as Record<string, unknown>
      if (st && typeof st === "object" && st.type) {
        existing.status = st.type === "busy" ? "running" : (st.type as SessionState["status"])
      } else {
        existing.status = d.status as SessionState["status"]
      }
    }
  }

  private onSessionIdle(d: Record<string, unknown>): void {
    const id = (d.sessionID as string) || (d.id as string)
    const existing = this.sessions.get(id)
    if (existing) existing.status = "idle"
    this.lastError = null
  }

  private onSessionDeleted(d: Record<string, unknown>): void {
    const id = (d.sessionID as string) || (d.id as string)
    this.sessions.delete(id)
  }

  private onSessionError(d: Record<string, unknown>): void {
    const id = (d.sessionID as string) || (d.id as string)
    const existing = this.sessions.get(id)
    const msg = typeof d.error === "string" ? d.error : (d.message as string) || "error"
    if (existing) {
      existing.status = "error"
      existing.errorMessage = msg
    }
    this.lastError = msg.slice(0, 60)
  }

  private onSessionCompleted(d: Record<string, unknown>): void {
    const id = (d.sessionID as string) || (d.id as string)
    const existing = this.sessions.get(id)
    if (existing) existing.status = "completed"
  }

  private onMessage(d: Record<string, unknown>): void {
    const info = d.info as Record<string, unknown> | undefined
    const role = (info?.role as string) || (d.role as string)
    const content = (info?.content as string) || (d.content as string)
    if (role === "assistant" && typeof content === "string") {
      this.appendEntry(content)
    }
    this.accumulateTokens(info?.tokens)
  }

  private onMessagePart(d: Record<string, unknown>): void {
    const part = d.part as Record<string, unknown> | undefined
    const sessionId = (part?.sessionID as string) || (d.sessionID as string)
    if (sessionId && !this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, { id: sessionId, status: "running", createdAt: Date.now() })
    }
    if (!part) return
    if (part.type === "text" && typeof part.text === "string" && (part.text as string).length > 0) {
      if (d.delta && typeof d.delta === "string") {
        this.appendEntry(d.delta as string)
      } else {
        this.appendEntry(part.text as string)
      }
    }
    if (part.type === "tool") {
      const toolName = (part.tool as string) || null
      const state = part.state as Record<string, unknown> | undefined
      if (state?.status === "running" && toolName) {
        this.lastToolName = toolName
        this.lastToolHint = this.extractHint(state.input)
      } else if (state?.status === "completed" || state?.status === "error") {
        if (state.status === "error") {
          this.lastError = `${toolName || "tool"}: ${state.output || "failed"}`.slice(0, 60)
        }
        this.lastToolHint = null
        this.lastToolName = null
      }
    }
  }

  private appendEntry(text: string, createdAt?: number): void {
    const time = createdAt
      ? new Date(createdAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })
      : ""
    const slice = text.slice(0, 50)
    this.recentEntries.unshift(`${time} ${slice}`.trim())
    if (this.recentEntries.length > 5) {
      this.recentEntries = this.recentEntries.slice(0, 5)
    }
  }

  private accumulateTokens(usage: unknown): void {
    if (!usage || typeof usage !== "object") return
    const u = usage as { output?: number; output_tokens?: number; input?: number; input_tokens?: number }
    const out = u.output ?? u.output_tokens ?? 0
    if (out > 0) {
      this.totalTokens += out
      this.todayTokens += out
    }
  }

  private onToolBefore(d: Record<string, unknown>): void {
    this.lastToolName = (d.tool as string) || (d.name as string) || null
    this.lastToolHint = this.extractHint(d.args ?? d.input)
    this.lastError = null
  }

  private onToolAfter(_d: Record<string, unknown>): void {
    this.lastToolHint = null
    this.lastToolName = null
  }

  private onToolError(d: Record<string, unknown>): void {
    const tool = (d.tool as string) || (d.name as string) || this.lastToolName || "tool"
    const err = (d.error as string) || "failed"
    this.lastError = `${tool}: ${err}`.slice(0, 60)
    this.lastToolHint = null
    this.lastToolName = null
  }

  private extractHint(args: unknown): string | null {
    if (!args || typeof args !== "object") return null
    const a = args as Record<string, unknown>
    const raw = a.command || a.path || a.query || a.url || ""
    return String(raw).slice(0, 60)
  }

  private onPermissionAsked(d: Record<string, unknown>): void {
    const sid = (d.sessionID as string) || (d.sessionId as string)
    const existing = this.sessions.get(sid)
    if (existing) existing.status = "waiting"
    this.pendingPromptId = (d.id as string) || `req_${Date.now()}`
    if (d.callID || d.tool) this.lastToolName = (d.tool as string) || (d.title as string) || "tool"
    if (d.title || d.hint || d.command) {
      this.lastToolHint = String(d.title || d.hint || d.command).slice(0, 60)
    }
  }

  private onPermissionReplied(d: Record<string, unknown>): void {
    const sid = (d.sessionID as string) || (d.sessionId as string)
    const existing = this.sessions.get(sid)
    if (existing && existing.status === "waiting") {
      existing.status = "running"
    }
    this.pendingPromptId = null
  }

  private onStepStarted(): void {
    this.stepDepth++
  }

  private onStepFinished(): void {
    if (this.stepDepth > 0) this.stepDepth--
  }

  private maybeRollDay(): void {
    const today = new Date().toDateString()
    if (today !== this.todayDate) {
      this.todayDate = today
      this.todayTokens = 0
    }
  }

  private buildHeartbeat(): BuddyHeartbeat {
    const sessions = Array.from(this.sessions.values())
    const active = sessions.filter((s) => s.status !== "deleted")
    const running = active.filter((s) => s.status === "running")
    const waiting = active.filter((s) => s.status === "waiting")

    const msg = this.buildMessage(running.length, waiting.length)
    const prompt = this.buildPrompt(waiting.length)

    return {
      total: active.length,
      running: running.length,
      waiting: waiting.length,
      msg,
      entries: this.recentEntries,
      tokens: this.totalTokens,
      tokens_today: this.todayTokens,
      prompt,
    }
  }

  private buildMessage(running: number, waiting: number): string {
    if (this.lastError) return `error: ${this.lastError}`
    if (waiting > 0) return `approve: ${this.lastToolName || "unknown"}`
    if (running > 0 && this.lastToolName) return `running: ${this.lastToolName}`
    if (running > 0) return "working..."
    return "idle"
  }

  private buildPrompt(waitingCount: number): BuddyHeartbeat["prompt"] {
    if (waitingCount === 0) return undefined
    return {
      id: this.pendingPromptId || `req_${Date.now()}`,
      tool: this.lastToolName || "unknown",
      hint: this.lastToolHint || "",
    }
  }
}

function defaultUnknownEventLogger(eventType: string, data: Record<string, unknown>): void {
  const keys = Object.keys(data).slice(0, 5).join(", ")
  console.warn(
    `[event-mapper] unknown event type "${eventType}" (data keys: ${keys || "none"}). ` +
    `Add a handler in EventMapper or pass options.onUnknownEvent to silence.`
  )
}
