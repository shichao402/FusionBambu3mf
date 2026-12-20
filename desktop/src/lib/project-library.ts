import type { Project3mf } from '../../threemf/package'
import { fileStem } from '../../core/fs'

export const PROJECT_LIBRARY_KEY = 'fb3mf.projectLibrary.v1'

export type ScannedWorkspaceProject = {
  name: string
  folderPath: string
  sourcePath: string
  hasF3d: boolean
  modifiedMs: number
}

export type LibraryEntry = {
  sourcePath: string
  name: string
  folderPath?: string
  inWorkspace?: boolean
  hasF3d?: boolean
  documentId?: string
  documentName?: string
  projectName?: string
  lastOpenedAt: string
}

export function normalizeLibraryPath(path: string): string {
  const slashed = path.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (/^[a-zA-Z]:(\/|$)/.test(slashed) || slashed.startsWith('//')) {
    return slashed.toLowerCase()
  }
  return slashed
}

export function isPathInsideDir(filePath: string, dirPath: string): boolean {
  const fileNorm = normalizeLibraryPath(filePath)
  const dirNorm = normalizeLibraryPath(dirPath)
  if (!fileNorm || !dirNorm) return false
  return fileNorm === dirNorm || fileNorm.startsWith(`${dirNorm}/`)
}

export function folderBaseName(path: string): string {
  const trimmed = path.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!trimmed) return ''
  return trimmed.split('/').pop() || trimmed
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage
    }
  } catch {
    return null
  }
  return null
}

export function loadLibrary(storage: Storage | null = getStorage()): LibraryEntry[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(PROJECT_LIBRARY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const record = item as Record<string, unknown>
      if (typeof record.sourcePath !== 'string' || !record.sourcePath.trim()) return []
      const sourcePath = record.sourcePath.trim()
      const name = typeof record.name === 'string' && record.name.trim()
        ? record.name.trim()
        : fileStem(sourcePath)
      const entry: LibraryEntry = {
        sourcePath,
        name,
        lastOpenedAt: typeof record.lastOpenedAt === 'string' ? record.lastOpenedAt : '',
      }
      if (typeof record.folderPath === 'string' && record.folderPath.trim()) {
        entry.folderPath = record.folderPath.trim()
      }
      if (typeof record.inWorkspace === 'boolean') {
        entry.inWorkspace = record.inWorkspace
      }
      if (typeof record.hasF3d === 'boolean') {
        entry.hasF3d = record.hasF3d
      }
      if (typeof record.documentId === 'string' && record.documentId.trim()) {
        entry.documentId = record.documentId.trim()
      }
      if (typeof record.documentName === 'string' && record.documentName.trim()) {
        entry.documentName = record.documentName.trim()
      }
      if (typeof record.projectName === 'string' && record.projectName.trim()) {
        entry.projectName = record.projectName.trim()
      }
      return [entry]
    })
  } catch {
    return []
  }
}

export function saveLibrary(entries: LibraryEntry[], storage: Storage | null = getStorage()): void {
  if (!storage) return
  try {
    storage.setItem(PROJECT_LIBRARY_KEY, JSON.stringify(entries.slice(0, 80)))
  } catch {
    // Ignore storage quota errors
  }
}

export function upsertLibraryEntry(
  entries: LibraryEntry[],
  sourcePath: string,
  project?: Project3mf | null,
  options?: { nowIso?: string; workspaceDir?: string; hasF3d?: boolean; folderPath?: string },
): LibraryEntry[] {
  const nowIso = options?.nowIso ?? new Date().toISOString()
  const key = normalizeLibraryPath(sourcePath)
  const existing = entries.find((item) => normalizeLibraryPath(item.sourcePath) === key)
  const sf = project?.sourceFusion
  const inWorkspace = options?.workspaceDir
    ? isPathInsideDir(sourcePath, options.workspaceDir)
    : existing?.inWorkspace
  const entry: LibraryEntry = {
    sourcePath,
    name: fileStem(sourcePath) || existing?.name || sourcePath,
    folderPath: options?.folderPath || existing?.folderPath,
    inWorkspace,
    hasF3d: options?.hasF3d ?? existing?.hasF3d,
    documentId: sf?.documentId || existing?.documentId,
    documentName: sf?.documentName || existing?.documentName,
    projectName: sf?.projectName || existing?.projectName,
    lastOpenedAt: nowIso,
  }
  if (!entry.folderPath) delete entry.folderPath
  if (entry.inWorkspace === undefined) delete entry.inWorkspace
  if (entry.hasF3d === undefined) delete entry.hasF3d
  if (!entry.documentId) delete entry.documentId
  if (!entry.documentName) delete entry.documentName
  if (!entry.projectName) delete entry.projectName
  const rest = entries.filter((item) => normalizeLibraryPath(item.sourcePath) !== key)
  return [entry, ...rest].slice(0, 80)
}

export function mergeWorkspaceEntries(
  existing: LibraryEntry[],
  scanned: ScannedWorkspaceProject[],
  workspaceDir: string,
): LibraryEntry[] {
  const existingByKey = new Map(existing.map((item) => [normalizeLibraryPath(item.sourcePath), item]))
  const scannedKeys = new Set<string>()
  const wsEntries: LibraryEntry[] = scanned.map((item) => {
    const key = normalizeLibraryPath(item.sourcePath)
    scannedKeys.add(key)
    const prev = existingByKey.get(key)
    const entry: LibraryEntry = {
      sourcePath: item.sourcePath,
      name: item.name,
      folderPath: item.folderPath,
      inWorkspace: true,
      hasF3d: item.hasF3d,
      documentId: prev?.documentId,
      documentName: prev?.documentName,
      projectName: prev?.projectName,
      lastOpenedAt: prev?.lastOpenedAt || (item.modifiedMs ? new Date(item.modifiedMs).toISOString() : ''),
    }
    if (!entry.documentId) delete entry.documentId
    if (!entry.documentName) delete entry.documentName
    if (!entry.projectName) delete entry.projectName
    return entry
  })

  const externalEntries: LibraryEntry[] = existing
    .filter((item) => {
      const key = normalizeLibraryPath(item.sourcePath)
      if (scannedKeys.has(key)) return false
      // Drop stale workspace entries that were deleted from disk
      if (workspaceDir && isPathInsideDir(item.sourcePath, workspaceDir)) return false
      return true
    })
    .map((item) => ({ ...item, inWorkspace: false }))

  return [...wsEntries, ...externalEntries].slice(0, 80)
}

export function removeLibraryEntry(entries: LibraryEntry[], sourcePath: string): LibraryEntry[] {
  const key = normalizeLibraryPath(sourcePath)
  return entries.filter((item) => normalizeLibraryPath(item.sourcePath) !== key)
}

export function findEntryByDocumentId(entries: LibraryEntry[], documentId: string): LibraryEntry | undefined {
  const target = documentId.trim()
  if (!target) return undefined
  return entries.find((item) => item.documentId === target)
}

export function findEntryByPath(entries: LibraryEntry[], sourcePath: string): LibraryEntry | undefined {
  const key = normalizeLibraryPath(sourcePath)
  return entries.find((item) => normalizeLibraryPath(item.sourcePath) === key)
}
