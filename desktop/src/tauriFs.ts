import { invoke } from '@tauri-apps/api/core'
import type { FileStore } from '../core/fs'
import { getPlatform } from '../threemf/paths'

export const tauriFileStore: FileStore = {
  get platform() {
    return getPlatform()
  },
  async readBytes(path: string): Promise<Uint8Array> {
    const bytes = await invoke<number[]>('read_bytes', { path })
    return Uint8Array.from(bytes)
  },
  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    await invoke('write_bytes', { path, bytes: Array.from(bytes) })
  },
}
