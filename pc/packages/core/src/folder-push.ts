import { readFile as nodeReadFile, readdir as nodeReaddir, stat as nodeStat } from "node:fs/promises"
import { join, basename } from "node:path"

export interface FsLike {
  readFile(path: string): Promise<Uint8Array | Buffer>
  readdir(path: string): Promise<Array<{ name: string; isFile(): boolean }>>
  stat(path: string): Promise<{ size: number }>
}

export interface FolderPusherOptions {
  /** Override fs for testing or virtual filesystems. */
  fs?: FsLike
  /** Base64 chunk size in source bytes (default 400). */
  chunkSize?: number
  /** Hard cap on total payload bytes (default 1.8 MB). */
  maxTotalSize?: number
}

const DEFAULT_FS: FsLike = {
  readFile: (p) => nodeReadFile(p),
  readdir: async (p) => {
    const entries = await nodeReaddir(p, { withFileTypes: true })
    return entries.map((e) => ({ name: e.name, isFile: () => e.isFile() }))
  },
  stat: (p) => nodeStat(p).then((s) => ({ size: s.size })),
}

export class FolderPusher {
  private chunkSize: number
  private maxTotalSize: number
  private fs: FsLike

  constructor(options: FolderPusherOptions = {}) {
    this.chunkSize = options.chunkSize ?? 400
    this.maxTotalSize = options.maxTotalSize ?? 1800000
    this.fs = options.fs ?? DEFAULT_FS
  }

  async push(
    folderPath: string,
    send: (data: string) => Promise<boolean>,
    onProgress?: (file: string, bytesSent: number, totalBytes: number) => void
  ): Promise<{ success: boolean; bytesSent: number; fileCount: number }> {
    const files = await this.listFiles(folderPath)
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0)

    if (totalBytes > this.maxTotalSize) {
      throw new Error(`Total size ${totalBytes} exceeds limit ${this.maxTotalSize}`)
    }

    const charName = basename(folderPath)
    const begun = await send(JSON.stringify({ cmd: "char_begin", name: charName, total: totalBytes }) + "\n")
    if (!begun) throw new Error("Failed to send char_begin")

    let bytesSent = 0
    for (const file of files) {
      bytesSent += await this.pushFile(file, send, bytesSent, totalBytes, onProgress)
    }

    await send(JSON.stringify({ cmd: "char_end" }) + "\n")
    return { success: true, bytesSent, fileCount: files.length }
  }

  private async pushFile(
    file: { name: string; fullPath: string; size: number },
    send: (data: string) => Promise<boolean>,
    alreadySent: number,
    totalBytes: number,
    onProgress?: (file: string, bytesSent: number, totalBytes: number) => void
  ): Promise<number> {
    if (this.isUnsafePath(file.name)) return 0

    await send(JSON.stringify({ cmd: "file", path: file.name, size: file.size }) + "\n")
    const content = await this.fs.readFile(file.fullPath)
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content)

    let bytesThisFile = 0
    let offset = 0
    while (offset < buf.length) {
      const chunk = buf.subarray(offset, offset + this.chunkSize)
      await send(JSON.stringify({ cmd: "chunk", d: chunk.toString("base64") }) + "\n")
      offset += this.chunkSize
      bytesThisFile += chunk.length
      onProgress?.(file.name, alreadySent + bytesThisFile, totalBytes)
    }

    await send(JSON.stringify({ cmd: "file_end" }) + "\n")
    return bytesThisFile
  }

  private isUnsafePath(relativePath: string): boolean {
    return relativePath.includes("..") || relativePath.startsWith("/")
  }

  private async listFiles(
    folderPath: string
  ): Promise<Array<{ name: string; fullPath: string; size: number }>> {
    const entries = await this.fs.readdir(folderPath)
    const files: Array<{ name: string; fullPath: string; size: number }> = []
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (entry.name.startsWith(".")) continue
      const fullPath = join(folderPath, entry.name)
      const s = await this.fs.stat(fullPath)
      files.push({ name: entry.name, fullPath, size: s.size })
    }
    return files
  }
}
