import { describe, test, expect } from "bun:test"
import { FolderPusher, type FsLike } from "../folder-push"

// ---------- In-memory fake fs ----------

interface FakeFile {
  name: string
  content: Buffer
}

function makeFakeFs(files: FakeFile[], hidden: string[] = [], dirs: string[] = []): FsLike {
  return {
    readdir: async () => {
      const fileEntries = files.map((f) => ({ name: f.name, isFile: () => true }))
      const hiddenEntries = hidden.map((n) => ({ name: n, isFile: () => true }))
      const dirEntries = dirs.map((n) => ({ name: n, isFile: () => false }))
      return [...fileEntries, ...hiddenEntries, ...dirEntries]
    },
    stat: async (p: string) => {
      const name = p.split(/[\\/]/).pop()!
      const f = files.find((x) => x.name === name)
      return { size: f ? f.content.length : 0 }
    },
    readFile: async (p: string) => {
      const name = p.split(/[\\/]/).pop()!
      const f = files.find((x) => x.name === name)
      if (!f) throw new Error(`file not found: ${name}`)
      return f.content
    },
  }
}

function makeSendCapture() {
  const sent: Array<Record<string, unknown>> = []
  const send = async (raw: string): Promise<boolean> => {
    expect(raw.endsWith("\n")).toBe(true)
    sent.push(JSON.parse(raw.trim()))
    return true
  }
  return { sent, send }
}

// ---------- Tests ----------

describe("FolderPusher - basic push flow", () => {
  test("emits char_begin / file / chunk / file_end / char_end frames in order", async () => {
    const fs = makeFakeFs([{ name: "intro.md", content: Buffer.from("hello world") }])
    const pusher = new FolderPusher({ fs })
    const cap = makeSendCapture()

    const result = await pusher.push("/pack", cap.send)

    expect(result.success).toBe(true)
    expect(result.fileCount).toBe(1)
    expect(result.bytesSent).toBe(11)

    const cmds = cap.sent.map((s) => s.cmd as string)
    expect(cmds).toEqual(["char_begin", "file", "chunk", "file_end", "char_end"])
  })

  test("char_begin carries folder name and total bytes", async () => {
    const fs = makeFakeFs([
      { name: "a.txt", content: Buffer.from("123") },
      { name: "b.txt", content: Buffer.from("4567") },
    ])
    const pusher = new FolderPusher({ fs })
    const cap = makeSendCapture()

    await pusher.push("/character/MojiBuddy", cap.send)

    const begin = cap.sent[0]!
    expect(begin.cmd).toBe("char_begin")
    expect(begin.name).toBe("MojiBuddy")
    expect(begin.total).toBe(7)
  })

  test("multiple files each emit their own file/chunk*/file_end frames", async () => {
    const fs = makeFakeFs([
      { name: "a.txt", content: Buffer.from("aaa") },
      { name: "b.txt", content: Buffer.from("bbbb") },
    ])
    const pusher = new FolderPusher({ fs })
    const cap = makeSendCapture()

    await pusher.push("/pack", cap.send)

    const cmds = cap.sent.map((s) => s.cmd as string)
    expect(cmds).toEqual([
      "char_begin",
      "file", "chunk", "file_end",
      "file", "chunk", "file_end",
      "char_end",
    ])
  })
})

describe("FolderPusher - chunking", () => {
  test("file larger than chunkSize is split into multiple chunk frames", async () => {
    const fs = makeFakeFs([{ name: "big.bin", content: Buffer.alloc(1000, 0xAA) }])
    const pusher = new FolderPusher({ fs, chunkSize: 400 })
    const cap = makeSendCapture()

    await pusher.push("/pack", cap.send)

    const chunks = cap.sent.filter((s) => s.cmd === "chunk")
    expect(chunks.length).toBe(3)  // 400 + 400 + 200
  })

  test("chunk payload is valid base64 and decodes back to original bytes", async () => {
    const original = Buffer.from("the quick brown fox")
    const fs = makeFakeFs([{ name: "quote.txt", content: original }])
    const pusher = new FolderPusher({ fs, chunkSize: 50 })
    const cap = makeSendCapture()

    await pusher.push("/pack", cap.send)

    const chunks = cap.sent.filter((s) => s.cmd === "chunk")
    const reassembled = Buffer.concat(
      chunks.map((c) => Buffer.from(c.d as string, "base64"))
    )
    expect(reassembled.toString()).toBe(original.toString())
  })

  test("custom chunkSize is honoured", async () => {
    const fs = makeFakeFs([{ name: "x.bin", content: Buffer.alloc(300) }])
    const cap = makeSendCapture()

    await new FolderPusher({ fs, chunkSize: 100 }).push("/p", cap.send)

    const chunks = cap.sent.filter((s) => s.cmd === "chunk")
    expect(chunks.length).toBe(3)
  })
})

describe("FolderPusher - filtering and validation", () => {
  test("hidden dotfiles are excluded", async () => {
    const fs = makeFakeFs(
      [{ name: "visible.txt", content: Buffer.from("ok") }],
      [".DS_Store", ".gitignore"]
    )
    const cap = makeSendCapture()
    const result = await new FolderPusher({ fs }).push("/p", cap.send)
    expect(result.fileCount).toBe(1)
    const fileFrames = cap.sent.filter((s) => s.cmd === "file")
    expect(fileFrames.length).toBe(1)
    expect(fileFrames[0]!.path).toBe("visible.txt")
  })

  test("directories in the listing are skipped", async () => {
    const fs = makeFakeFs(
      [{ name: "real.txt", content: Buffer.from("ok") }],
      [],
      ["subdir"]
    )
    const cap = makeSendCapture()
    const result = await new FolderPusher({ fs }).push("/p", cap.send)
    expect(result.fileCount).toBe(1)
  })

  test("throws when total size exceeds maxTotalSize", async () => {
    const fs = makeFakeFs([
      { name: "big.bin", content: Buffer.alloc(2_000_000) },
    ])
    const pusher = new FolderPusher({ fs, maxTotalSize: 1_000_000 })
    const cap = makeSendCapture()
    await expect(pusher.push("/p", cap.send)).rejects.toThrow(/exceeds limit/)
    expect(cap.sent.length).toBe(0)
  })

  test("throws when send() returns false on char_begin", async () => {
    const fs = makeFakeFs([{ name: "a.txt", content: Buffer.from("x") }])
    const pusher = new FolderPusher({ fs })
    const failingSend = async () => false
    await expect(pusher.push("/p", failingSend)).rejects.toThrow(/char_begin/)
  })
})

describe("FolderPusher - progress reporting", () => {
  test("onProgress is called per chunk with cumulative bytes", async () => {
    const fs = makeFakeFs([{ name: "a.bin", content: Buffer.alloc(900) }])
    const pusher = new FolderPusher({ fs, chunkSize: 300 })
    const cap = makeSendCapture()
    const progress: Array<{ file: string; sent: number; total: number }> = []

    await pusher.push("/p", cap.send, (file, sent, total) =>
      progress.push({ file, sent, total })
    )

    expect(progress.length).toBe(3)
    expect(progress[0]).toEqual({ file: "a.bin", sent: 300, total: 900 })
    expect(progress[1]).toEqual({ file: "a.bin", sent: 600, total: 900 })
    expect(progress[2]).toEqual({ file: "a.bin", sent: 900, total: 900 })
  })

  test("progress total is the sum across all files", async () => {
    const fs = makeFakeFs([
      { name: "a.bin", content: Buffer.alloc(200) },
      { name: "b.bin", content: Buffer.alloc(300) },
    ])
    const pusher = new FolderPusher({ fs, chunkSize: 200 })
    const cap = makeSendCapture()
    const totals = new Set<number>()

    await pusher.push("/p", cap.send, (_f, _s, total) => totals.add(total))

    expect([...totals]).toEqual([500])
  })

  test("cumulative bytesSent advances across file boundaries", async () => {
    const fs = makeFakeFs([
      { name: "a.bin", content: Buffer.alloc(100) },
      { name: "b.bin", content: Buffer.alloc(100) },
    ])
    const pusher = new FolderPusher({ fs, chunkSize: 100 })
    const cap = makeSendCapture()
    const sentSeq: number[] = []

    await pusher.push("/p", cap.send, (_f, sent) => sentSeq.push(sent))

    expect(sentSeq).toEqual([100, 200])
  })
})

describe("FolderPusher - empty / edge cases", () => {
  test("empty folder still emits char_begin and char_end", async () => {
    const fs = makeFakeFs([])
    const cap = makeSendCapture()
    const result = await new FolderPusher({ fs }).push("/empty", cap.send)
    expect(result.fileCount).toBe(0)
    expect(result.bytesSent).toBe(0)
    const cmds = cap.sent.map((s) => s.cmd as string)
    expect(cmds).toEqual(["char_begin", "char_end"])
  })

  test("zero-byte file emits file/file_end with no chunks", async () => {
    const fs = makeFakeFs([{ name: "empty.txt", content: Buffer.alloc(0) }])
    const cap = makeSendCapture()
    await new FolderPusher({ fs }).push("/p", cap.send)
    const cmds = cap.sent.map((s) => s.cmd as string)
    expect(cmds).toEqual(["char_begin", "file", "file_end", "char_end"])
  })

  test("Uint8Array (non-Buffer) readFile result is handled", async () => {
    const fs: FsLike = {
      readdir: async () => [{ name: "x.bin", isFile: () => true }],
      stat: async () => ({ size: 4 }),
      readFile: async () => new Uint8Array([1, 2, 3, 4]),
    }
    const cap = makeSendCapture()
    const result = await new FolderPusher({ fs, chunkSize: 100 }).push("/p", cap.send)
    expect(result.bytesSent).toBe(4)
    const chunk = cap.sent.find((s) => s.cmd === "chunk")
    expect(Buffer.from(chunk!.d as string, "base64")).toEqual(Buffer.from([1, 2, 3, 4]))
  })
})
