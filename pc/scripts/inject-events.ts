#!/usr/bin/env bun
/**
 * Manually feed OpenCode-shaped events into the BLE buddy pipeline.
 *
 * Use this during bring-up when you want to verify the device displays the
 * expected state without standing up a real OpenCode instance.
 *
 * Usage:
 *   bun run pc/scripts/inject-events.ts                      # interactive menu
 *   bun run pc/scripts/inject-events.ts demo                 # canned 30-second demo
 *   bun run pc/scripts/inject-events.ts running              # send 1 running session
 *   bun run pc/scripts/inject-events.ts approve              # send a permission.asked
 *   bun run pc/scripts/inject-events.ts idle                 # send session.idle
 *   bun run pc/scripts/inject-events.ts error                # send session.error
 *
 * Requires the buddy device to be advertising (firmware running, Wi-Fi config
 * already done) and noble able to scan on the host.
 */

import { BleBuddyCore } from "../packages/core/src/index"

const DEMO_SCRIPT: Array<[number, { type: string; data: Record<string, unknown> }]> = [
  [0,    { type: "session.created",      data: { id: "s1", status: "running", createdAt: Date.now() } }],
  [1500, { type: "tool.execute.before",  data: { sessionId: "s1", tool: "Read",  args: { path: "/etc/hosts" } } }],
  [3500, { type: "tool.execute.after",   data: { sessionId: "s1", tool: "Read" } }],
  [4500, { type: "message.updated",      data: { sessionId: "s1", role: "assistant", content: "checked the file", createdAt: Date.now(), usage: { output_tokens: 42 } } }],
  [6000, { type: "tool.execute.before",  data: { sessionId: "s1", tool: "Bash",  args: { command: "rm -rf /tmp/cache" } } }],
  [7500, { type: "permission.asked",     data: { sessionId: "s1", id: "req_demo_01", tool: "Bash" } }],
  [12000, { type: "permission.replied",  data: { sessionId: "s1", id: "req_demo_01", ok: true } }],
  [13500, { type: "tool.execute.after",  data: { sessionId: "s1", tool: "Bash" } }],
  [15000, { type: "message.updated",     data: { sessionId: "s1", role: "assistant", content: "cache cleared", createdAt: Date.now(), usage: { output_tokens: 18 } } }],
  [17000, { type: "session.idle",        data: { id: "s1" } }],
]

async function pause(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms))
}

async function waitForConnection(core: BleBuddyCore, timeoutMs: number): Promise<boolean> {
  const start = Date.now()
  while (!core.isConnected()) {
    if (Date.now() - start > timeoutMs) return false
    await pause(250)
  }
  return true
}

async function feed(core: BleBuddyCore, ev: { type: string; data: Record<string, unknown> }): Promise<void> {
  console.log(`[inject] -> ${ev.type}`)
  const hb = core.processEvent(ev)
  if (hb) {
    const ok = await core.sendHeartbeat(hb)
    console.log(`[inject]    heartbeat sent=${ok} total=${hb.total} running=${hb.running} waiting=${hb.waiting} msg="${hb.msg}"`)
  } else {
    console.log("[inject]    (no heartbeat: event was unrecognized)")
  }
}

async function runDemo(core: BleBuddyCore): Promise<void> {
  console.log(`[inject] running ${DEMO_SCRIPT.length}-step demo (~17s)`)
  const t0 = Date.now()
  for (const [absDelay, ev] of DEMO_SCRIPT) {
    const wait = absDelay - (Date.now() - t0)
    if (wait > 0) await pause(wait)
    await feed(core, ev)
  }
  console.log("[inject] demo complete")
}

async function runOneShot(core: BleBuddyCore, kind: string): Promise<void> {
  switch (kind) {
    case "running":
      await feed(core, { type: "session.created", data: { id: "demo", status: "running", createdAt: Date.now() } })
      await feed(core, { type: "tool.execute.before", data: { sessionId: "demo", tool: "Bash", args: { command: "echo ok" } } })
      break
    case "approve":
      await feed(core, { type: "session.created", data: { id: "demo", status: "running", createdAt: Date.now() } })
      await feed(core, { type: "tool.execute.before", data: { sessionId: "demo", tool: "Bash", args: { command: "rm -rf /tmp" } } })
      await feed(core, { type: "permission.asked", data: { sessionId: "demo", id: "req_oneshot", tool: "Bash" } })
      break
    case "idle":
      await feed(core, { type: "session.created", data: { id: "demo", status: "running", createdAt: Date.now() } })
      await feed(core, { type: "session.idle", data: { id: "demo" } })
      break
    case "error":
      await feed(core, { type: "session.created", data: { id: "demo", status: "running", createdAt: Date.now() } })
      await feed(core, { type: "session.error", data: { id: "demo", error: "context window exhausted" } })
      break
    default:
      console.error(`[inject] unknown kind: ${kind}`)
      console.error("[inject] valid: demo | running | approve | idle | error")
      process.exit(1)
  }
}

async function main(): Promise<void> {
  const arg = process.argv[2] || "demo"

  const core = new BleBuddyCore({
    deviceNamePrefix: process.env.BUDDY_DEVICE_PREFIX || "OpenCode-",
    autoReconnect: true,
  })

  console.log("[inject] starting BLE manager (scanning for OpenCode-* devices)")
  await core.start()

  console.log("[inject] waiting up to 30s for connection ...")
  if (!(await waitForConnection(core, 30000))) {
    console.error("[inject] timed out waiting for device. Verify:")
    console.error("[inject]   - device firmware is running and 'OpenCode-XXXX' is advertising")
    console.error("[inject]   - host BLE adapter is on (Linux: rfkill list; macOS: System Settings; Windows: Settings > Bluetooth)")
    console.error("[inject]   - this process has BLE permission (Linux: cap_net_raw or sudo; macOS: Privacy & Security > Bluetooth)")
    process.exit(2)
  }
  console.log("[inject] connected")

  if (arg === "demo") {
    await runDemo(core)
  } else {
    await runOneShot(core, arg)
  }

  console.log("[inject] holding connection for 5s so you can read the screen ...")
  await pause(5000)
  await core.stop()
  console.log("[inject] done")
}

main().catch((err) => {
  console.error("[inject] fatal:", err)
  process.exit(1)
})
