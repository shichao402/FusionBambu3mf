import { describe, expect, it } from 'vitest'
import {
  findEntryByDocumentId,
  findEntryByPath,
  isPathInsideDir,
  loadLibrary,
  mergeWorkspaceEntries,
  removeLibraryEntry,
  saveLibrary,
  upsertLibraryEntry,
} from './project-library'

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(key) { return map.get(key) ?? null },
    key(index) { return [...map.keys()][index] ?? null },
    removeItem(key) { map.delete(key) },
    setItem(key, value) { map.set(key, value) },
  }
}

describe('project library', () => {
  it('upserts, deduplicates case-insensitively on Windows paths, finds by documentId, and removes entries', () => {
    const storage = makeMemoryStorage()
    let entries = loadLibrary(storage)
    expect(entries).toEqual([])

    entries = upsertLibraryEntry(entries, 'F:\\Models\\水位阀挂架\\水位阀挂架.3mf', {
      sourceFusion: {
        documentId: 'urn:adsk.wipprod:dm.lineage:valve',
        documentName: '水位阀挂架',
        projectName: 'Admin Project',
      },
    } as never, { nowIso: '2026-12-20T10:00:00Z' })
    entries = upsertLibraryEntry(entries, 'F:\\Models\\推拉干燥盒\\推拉干燥盒.3mf', {
      sourceFusion: {
        documentId: 'urn:adsk.wipprod:dm.lineage:drybox',
        documentName: '推拉干燥盒',
      },
    } as never, { nowIso: '2026-12-20T11:00:00Z' })

    entries = upsertLibraryEntry(entries, 'f:/models/水位阀挂架/水位阀挂架.3mf', null, { nowIso: '2026-12-20T12:00:00Z' })
    expect(entries).toHaveLength(2)
    expect(entries[0].name).toBe('水位阀挂架')
    expect(entries[0].documentId).toBe('urn:adsk.wipprod:dm.lineage:valve')

    saveLibrary(entries, storage)
    const reloaded = loadLibrary(storage)
    expect(findEntryByDocumentId(reloaded, 'urn:adsk.wipprod:dm.lineage:drybox')?.name).toBe('推拉干燥盒')
    expect(findEntryByPath(reloaded, 'F:\\Models\\水位阀挂架\\水位阀挂架.3mf')?.lastOpenedAt).toBe('2026-12-20T12:00:00Z')

    const trimmed = removeLibraryEntry(reloaded, 'f:/models/推拉干燥盒/推拉干燥盒.3mf')
    expect(trimmed).toHaveLength(1)
    expect(trimmed[0].name).toBe('水位阀挂架')
  })

  it('merges scanned workspace projects with external entries and drops deleted workspace items', () => {
    const ws = 'C:\\Users\\demo\\Documents\\FusionBambu3mf'
    expect(isPathInsideDir(`${ws}\\水位阀挂架\\水位阀挂架.3mf`, ws)).toBe(true)
    expect(isPathInsideDir('f:/workspace/other.3mf', ws)).toBe(false)

    const existing = [
      { sourcePath: `${ws}\\水位阀挂架\\水位阀挂架.3mf`, name: '水位阀挂架', documentId: 'urn:valve', lastOpenedAt: '2026-12-20T10:00:00Z' },
      { sourcePath: `${ws}\\已删除项目\\已删除项目.3mf`, name: '已删除项目', lastOpenedAt: '2026-12-19T10:00:00Z' },
      { sourcePath: 'F:\\samples\\外部.3mf', name: '外部', lastOpenedAt: '2026-12-18T10:00:00Z' },
    ]
    const scanned = [
      { name: '水位阀挂架', folderPath: `${ws}\\水位阀挂架`, sourcePath: `${ws}\\水位阀挂架\\水位阀挂架.3mf`, hasF3d: true, modifiedMs: 1700000000000 },
      { name: '新项目', folderPath: `${ws}\\新项目`, sourcePath: `${ws}\\新项目\\新项目.3mf`, hasF3d: false, modifiedMs: 1700000001000 },
    ]

    const merged = mergeWorkspaceEntries(existing, scanned, ws)
    expect(merged.map((e) => e.name)).toEqual(['水位阀挂架', '新项目', '外部'])
    expect(merged[0].documentId).toBe('urn:valve')
    expect(merged[0].inWorkspace).toBe(true)
    expect(merged[0].hasF3d).toBe(true)
    expect(merged[2].inWorkspace).toBe(false)
  })
})
