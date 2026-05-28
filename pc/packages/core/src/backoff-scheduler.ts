import type { ConnectionState } from "./types.js"

export interface BackoffOptions {
  /** Initial delay in ms (default 1000) */
  initialDelay?: number
  /** Cap on delay in ms (default 30000) */
  maxDelay?: number
  /** Multiplier per attempt (default 2) */
  factor?: number
  /** Override timer functions for testability */
  setTimeoutFn?: (cb: () => void, ms: number) => unknown
  clearTimeoutFn?: (handle: unknown) => void
}

/**
 * Exponential backoff scheduler used by BleManager to retry BLE connections.
 *
 * Behavior:
 *  - First schedule fires after `initialDelay`.
 *  - Each subsequent schedule doubles the delay up to `maxDelay`.
 *  - `reset()` brings the next delay back to `initialDelay`. Call this on a
 *    successful connect so the next disconnect retries quickly.
 *  - `cancel()` cancels any pending fire and stops further retries until the
 *    next `schedule()` call.
 */
export class BackoffScheduler {
  private readonly initialDelay: number
  private readonly maxDelay: number
  private readonly factor: number
  private readonly setTimeoutFn: (cb: () => void, ms: number) => unknown
  private readonly clearTimeoutFn: (handle: unknown) => void
  private nextDelay: number
  private handle: unknown = null

  constructor(opts: BackoffOptions = {}) {
    this.initialDelay = opts.initialDelay ?? 1000
    this.maxDelay = opts.maxDelay ?? 30000
    this.factor = opts.factor ?? 2
    this.setTimeoutFn = opts.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms))
    this.clearTimeoutFn = opts.clearTimeoutFn ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
    this.nextDelay = this.initialDelay
  }

  /** Returns the delay (ms) that the next schedule() call will use. */
  peekDelay(): number {
    return this.nextDelay
  }

  /**
   * Schedule a one-shot fire of `callback` after the current delay, then
   * advance the delay by the backoff factor (capped at maxDelay).
   * Calling schedule() again before fire cancels the previous schedule.
   */
  schedule(callback: () => void): number {
    this.cancel()
    const delay = this.nextDelay
    this.handle = this.setTimeoutFn(() => {
      this.handle = null
      callback()
    }, delay)
    this.nextDelay = Math.min(this.nextDelay * this.factor, this.maxDelay)
    return delay
  }

  /** Reset the backoff so the next schedule() uses initialDelay. */
  reset(): void {
    this.nextDelay = this.initialDelay
  }

  /** Cancel any pending fire (does not reset backoff state). */
  cancel(): void {
    if (this.handle !== null) {
      this.clearTimeoutFn(this.handle)
      this.handle = null
    }
  }

  /** True iff a schedule is pending. */
  isPending(): boolean {
    return this.handle !== null
  }
}

export type { ConnectionState }
