import type { Platform } from '../threemf/paths'

export interface FileStore {
  platform: Platform
  readBytes(path: string): Promise<Uint8Array>
  writeBytes(path: string, bytes: Uint8Array): Promise<void>
}

export function joinFilePath(dir: string, name: string): string {
  const sep = dir.includes('\\') ? '\\' : '/'
  return `${dir.replace(/[/\\]+$/, '')}${sep}${name}`
}

export function fileStem(path: string): string {
  const base = path.split(/[/\\]/).pop() || '原始模型'
  return base.replace(/\.3mf$/i, '') || '原始模型'
}

export function safeFileName(name: string): string {
  return `${name}.3mf`.replace(/[<>:"/\\|?*]/g, '_')
}
