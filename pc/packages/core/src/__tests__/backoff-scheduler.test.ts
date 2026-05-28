import { describe, test, expect } from "bun:test"
import { BackoffScheduler } from "../backoff-scheduler"

interface FakeTimer {
  cb: () => void
  delay: number
  cancelled: boolean
}

function makeFakeTimers() {
  const timers: FakeTimer[] = []
  const setTimeoutFn = (cb: () => void, ms: number): unknown => {
    const t: FakeTimer = { cb, delay: ms, cancelled: false }
    timers.push(t)
    return t
  }
  const clearTimeoutFn = (h: unknown): void => {
    const t = h as FakeTimer
    t.cancelled = true
  }
  const fire = (idx: number): void => {
    const t = timers[idx]
    if (!t || t.cancelled) return
    t.cb()
  }
  const lastDelay = (): number => timers[timers.length - 1]?.delay ?? -1
  return { timers, setTimeoutFn, clearTimeoutFn, fire, lastDelay }
}

describe("BackoffScheduler", () => {
  test("first schedule fires after initialDelay", () => {
    const f = makeFakeTimers()
    const sched = new BackoffScheduler({
      initialDelay: 1000,
      maxDelay: 30000,
      setTimeoutFn: f.setTimeoutFn,
      clearTimeoutFn: f.clearTimeoutFn,
    })
    let fired = 0
    const delay = sched.schedule(() => fired++)
    expect(delay).toBe(1000)
    expect(f.lastDelay()).toBe(1000)
    f.fire(0)
    expect(fired).toBe(1)
  })

  test("doubles delay on each subsequent schedule until maxDelay", () => {
    const f = makeFakeTimers()
    const sched = new BackoffScheduler({
      initialDelay: 1000,
      maxDelay: 8000,
      factor: 2,
      setTimeoutFn: f.setTimeoutFn,
      clearTimeoutFn: f.clearTimeoutFn,
    })
    const noop = () => {}
    expect(sched.schedule(noop)).toBe(1000)
    expect(sched.schedule(noop)).toBe(2000)
    expect(sched.schedule(noop)).toBe(4000)
    expect(sched.schedule(noop)).toBe(8000)
    // capped at maxDelay
    expect(sched.schedule(noop)).toBe(8000)
    expect(sched.schedule(noop)).toBe(8000)
  })

  test("reset() returns delay to initialDelay", () => {
    const f = makeFakeTimers()
    const sched = new BackoffScheduler({
      initialDelay: 1000,
      maxDelay: 30000,
      setTimeoutFn: f.setTimeoutFn,
      clearTimeoutFn: f.clearTimeoutFn,
    })
    const noop = () => {}
    sched.schedule(noop)   // 1000, next=2000
    sched.schedule(noop)   // 2000, next=4000
    sched.schedule(noop)   // 4000, next=8000
    expect(sched.peekDelay()).toBe(8000)
    sched.reset()
    expect(sched.peekDelay()).toBe(1000)
    expect(sched.schedule(noop)).toBe(1000)
  })

  test("schedule() cancels previous pending fire", () => {
    const f = makeFakeTimers()
    const sched = new BackoffScheduler({
      initialDelay: 1000,
      maxDelay: 30000,
      setTimeoutFn: f.setTimeoutFn,
      clearTimeoutFn: f.clearTimeoutFn,
    })
    let fired = 0
    sched.schedule(() => fired++)
    sched.schedule(() => fired++)
    expect(f.timers[0]?.cancelled).toBe(true)
    expect(f.timers[1]?.cancelled).toBe(false)
    f.fire(0)
    f.fire(1)
    expect(fired).toBe(1)
  })

  test("cancel() prevents pending fire from running", () => {
    const f = makeFakeTimers()
    const sched = new BackoffScheduler({
      initialDelay: 1000,
      maxDelay: 30000,
      setTimeoutFn: f.setTimeoutFn,
      clearTimeoutFn: f.clearTimeoutFn,
    })
    let fired = 0
    sched.schedule(() => fired++)
    expect(sched.isPending()).toBe(true)
    sched.cancel()
    expect(sched.isPending()).toBe(false)
    f.fire(0)
    expect(fired).toBe(0)
  })

  test("cancel() does not reset delay state", () => {
    const f = makeFakeTimers()
    const sched = new BackoffScheduler({
      initialDelay: 1000,
      maxDelay: 30000,
      setTimeoutFn: f.setTimeoutFn,
      clearTimeoutFn: f.clearTimeoutFn,
    })
    const noop = () => {}
    sched.schedule(noop)   // 1000, next=2000
    sched.schedule(noop)   // 2000, next=4000
    sched.cancel()
    expect(sched.peekDelay()).toBe(4000)
    expect(sched.schedule(noop)).toBe(4000)
  })

  test("isPending() reflects fire completion", () => {
    const f = makeFakeTimers()
    const sched = new BackoffScheduler({
      initialDelay: 1000,
      maxDelay: 30000,
      setTimeoutFn: f.setTimeoutFn,
      clearTimeoutFn: f.clearTimeoutFn,
    })
    sched.schedule(() => {})
    expect(sched.isPending()).toBe(true)
    f.fire(0)
    expect(sched.isPending()).toBe(false)
  })

  test("custom factor of 3 triples delay each round", () => {
    const f = makeFakeTimers()
    const sched = new BackoffScheduler({
      initialDelay: 100,
      maxDelay: 10000,
      factor: 3,
      setTimeoutFn: f.setTimeoutFn,
      clearTimeoutFn: f.clearTimeoutFn,
    })
    const noop = () => {}
    expect(sched.schedule(noop)).toBe(100)
    expect(sched.schedule(noop)).toBe(300)
    expect(sched.schedule(noop)).toBe(900)
    expect(sched.schedule(noop)).toBe(2700)
    expect(sched.schedule(noop)).toBe(8100)
    expect(sched.schedule(noop)).toBe(10000)
  })

  test("default real timers work end-to-end", async () => {
    const sched = new BackoffScheduler({ initialDelay: 5, maxDelay: 100 })
    const fired = await new Promise<boolean>((resolve) => {
      sched.schedule(() => resolve(true))
      setTimeout(() => resolve(false), 200)
    })
    expect(fired).toBe(true)
  })
})
