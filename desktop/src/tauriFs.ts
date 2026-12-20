import { invoke } from '@tauri-apps/api/core'
import type { FileStore } from '../core/fs'
import { getPlatform } from '../threemf/paths'

export const tauriFileStore: FileStore = {
  get platform() {
    return getPlatform()
  },
  async readBytes(path: string): Promise<Uint8Array> {
    const buffer = await invoke<ArrayBuffer>('read_bytes', { path })
    return new Uint8Array(buffer)
  },
  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    await invoke('write_bytes', bytes, {
      headers: {
        'x-file-path': encodeURIComponent(path),
      },
    })
  },
}
