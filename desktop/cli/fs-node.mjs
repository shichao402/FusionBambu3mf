import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export function createNodeFileStore(core) {
  const platform = process.platform === 'win32' ? 'windows' : 'posix'
  core.setPlatform(platform)
  return {
    platform,
    async readBytes(path) {
      const buf = await readFile(path)
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    },
    async writeBytes(path, bytes) {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes)
    },
  }
}
