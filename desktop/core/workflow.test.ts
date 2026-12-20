import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { BridgeClient, FusionDocumentInfo, Health, StructureNode } from './bridge'
import type { FileStore } from './fs'
import {
  adoptPartIntent,
  backupProjectF3d,
  bindProjectToDocument,
  createProjectFromModel,
  evaluateBindCandidates,
  excludeFusionNode,
  exportProjectBatch,
  includeFusionNode,
  isVariantExportFresh,
  openProject,
  patchProjectPart,
  resolveBindingState,
  saveProject,
  summarizeProject,
  syncParameterSchema,
  writeBackPartIntent,
} from './workflow'

function mesh3mf(objects: { id: string; name: string; z: string }[]): Uint8Array {
  const body = objects.map((objectNode) => `
    <object id="${objectNode.id}" type="model" name="${objectNode.name}">
      <mesh>
        <vertices><vertex x="0" y="0" z="${objectNode.z}"/></vertices>
        <triangles></triangles>
      </mesh>
    </object>`).join('')
  const items = objects.map((objectNode) => `<item objectid="${objectNode.id}"/>`).join('')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" unit="millimeter">
  <resources>${body}</resources>
  <build>${items}</build>
</model>`
  return zipSync({ '3D/3dmodel.model': strToU8(xml) })
}

function createMemoryFs(): { fs: FileStore; files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>()
  const fs: FileStore = {
    platform: 'posix',
    async readBytes(path) {
      const hit = files.get(path)
      if (!hit) throw new Error(`ENOENT: ${path}`)
      return hit.slice()
    },
    async writeBytes(path, bytes) {
      files.set(path, bytes.slice())
    },
  }
  return { fs, files }
}

function createMockBridge(
  files: Map<string, Uint8Array>,
  nodes: StructureNode[],
  overrides: Partial<BridgeClient> = {},
): BridgeClient & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    async getHealth() {
      calls.push('health')
      const doc: FusionDocumentInfo = {
        id: 'urn:adsk.wipprod:dm.lineage:valve1',
        name: '水位阀挂架',
        projectName: 'Admin Project',
        projectId: 'proj-1',
        folderName: '杂七杂八',
        versionNumber: 5,
        isActive: true,
        isSaved: true,
        isModified: false,
        hasDesign: true,
        hasExternalRefs: false,
      }
      return {
        ok: true,
        version: '0.2.0',
        documentId: doc.id,
        documentName: doc.name,
        hasDesign: true,
        activeDocument: doc,
        openDocuments: [doc],
      }
    },
    async getParameters(documentId) {
      calls.push(`parameters:${documentId || ''}`)
      return { parameters: [{ name: 'water_level', expression: '140 mm', comment: '', unit: 'mm' }] }
    },
    async getStructure(documentId) {
      calls.push(`structure:${documentId || ''}`)
      return { nodes, designIntent: { material_hint: 'PETG' } }
    },
    async applyParameters(params, backup, expectedDocumentId) {
      calls.push(`apply:${backup}:${expectedDocumentId || ''}:${JSON.stringify(params)}`)
      return { ok: true }
    },
    async restoreParameters(expectedDocumentId) {
      calls.push(`restore:${expectedDocumentId || ''}`)
      return { ok: true }
    },
    async previewMesh(_params, _restore, expectedDocumentId) {
      calls.push(`previewMesh:${expectedDocumentId || ''}`)
      return { ok: true, elapsedMs: 1, parts: [] }
    },
    async exportMesh(_dir, expectedDocumentId) {
      calls.push(`exportMesh:${expectedDocumentId || ''}`)
      const path = '/tmp/fusion-mesh.3mf'
      files.set(path, mesh3mf([
        { id: '1', name: '挂壁滑轨', z: '0' },
        { id: '2', name: '滑块托架', z: '5' },
      ]))
      return { path }
    },
    async exportF3d(path, expectedDocumentId) {
      calls.push(`exportF3d:${expectedDocumentId || ''}:${path}`)
      files.set(path, strToU8('fake-f3d'))
      return { ok: true, path, documentId: expectedDocumentId || 'urn:adsk.wipprod:dm.lineage:valve1', versionNumber: 5 }
    },
    async setAttributes(path, attributes, expectedDocumentId) {
      calls.push(`setAttributes:${path}:${expectedDocumentId || ''}:${JSON.stringify(attributes)}`)
      return { ok: true, path, attributes }
    },
    async openDocument(req) {
      calls.push(`openDocument:${req.documentId || req.documentName || ''}`)
      return {
        ok: true,
        action: 'opened',
        document: {
          id: req.documentId || 'urn:adsk.wipprod:dm.lineage:valve1',
          name: req.documentName || '水位阀挂架',
          projectName: req.projectName || 'Admin Project',
          projectId: 'proj-1',
          folderName: '杂七杂八',
          versionNumber: 5,
          isActive: true,
          isSaved: true,
          isModified: false,
          hasDesign: true,
          hasExternalRefs: false,
        },
      }
    },
    async closeDocument(req) {
      calls.push(`closeDocument:${req?.documentId || ''}:${Boolean(req?.forceDiscard)}`)
      return { ok: true, closed: true, documentName: '水位阀挂架' }
    },
    ...overrides,
  }
}

const sampleNodes: StructureNode[] = [
  {
    kind: 'component',
    name: '挂壁滑轨:1',
    componentName: '挂壁滑轨',
    path: '挂壁滑轨:1',
    printIntent: { wall_loops: '5', sparse_infill_pattern: 'gyroid', material_hint: 'PETG' },
    children: [
      {
        kind: 'body',
        name: '挂壁滑轨',
        componentName: '挂壁滑轨',
        path: '挂壁滑轨:1/挂壁滑轨',
        printIntent: { wall_loops: '5', sparse_infill_pattern: 'gyroid', material_hint: 'PETG' },
        children: [],
      },
    ],
  },
  {
    kind: 'component',
    name: '滑块托架:1',
    componentName: '滑块托架',
    path: '滑块托架:1',
    printIntent: {},
    children: [
      {
        kind: 'body',
        name: '滑块托架',
        componentName: '滑块托架',
        path: '滑块托架:1/滑块托架',
        printIntent: {},
        children: [],
      },
    ],
  },
]

describe('headless workflow', () => {
  it('creates a 3mf seeded with Fusion print intents and backs up on save', async () => {
    const { fs, files } = createMemoryFs()
    const bridge = createMockBridge(files, sampleNodes)

    const created = await createProjectFromModel(fs, bridge, '/work/valve.3mf')
    expect(created.seededCount).toBe(1)
    expect(created.partCount).toBe(2)
    expect(files.has('/work/valve.3mf')).toBe(true)
    expect(files.has('/work/valve.3mf.bak')).toBe(false)

    const xml = strFromU8(unzipSync(files.get('/work/valve.3mf')!)['Metadata/model_settings.config'])
    expect(xml).toContain('key="wall_loops" value="5"')
    expect(xml).toContain('key="sparse_infill_pattern" value="gyroid"')
    expect(xml).not.toContain('material_hint')

    await saveProject(fs, '/work/valve.3mf', created.project, sampleNodes)
    expect(files.has('/work/valve.3mf.bak')).toBe(true)

    const reopened = await openProject(fs, '/work/valve.3mf', sampleNodes)
    const summary = summarizeProject(reopened.project, '/work/valve.3mf', sampleNodes, { material_hint: 'PETG' })
    expect(summary.parts[0]?.intentDiff).toEqual([])
    expect(summary.designIntent.material_hint).toBe('PETG')
  })

  it('supports exclude, include with intent seed, patch, adopt, and writeback', async () => {
    const { fs, files } = createMemoryFs()
    const bridge = createMockBridge(files, sampleNodes)
    const { project } = await createProjectFromModel(fs, bridge, '/work/valve.3mf')

    excludeFusionNode(project, sampleNodes, '挂壁滑轨:1/挂壁滑轨')
    expect(project.objects).toHaveLength(1)

    const included = await includeFusionNode(fs, bridge, project, sampleNodes, '挂壁滑轨:1/挂壁滑轨')
    expect(included.intentApplied).toBe(true)
    const rail = project.objects.flatMap((o) => o.parts).find((p) => p.metadata.name === '挂壁滑轨')!
    expect(rail.metadata.wall_loops).toBe('5')

    patchProjectPart(project, rail.id, { metadata: { wall_loops: '6' } })
    expect(rail.metadata.wall_loops).toBe('6')

    await writeBackPartIntent(bridge, rail, '挂壁滑轨:1/挂壁滑轨', { material_hint: 'PETG', print_note: '侧躺' }, project.sourceFusion?.documentId)
    expect(bridge.calls.some((c) => c.startsWith('setAttributes:挂壁滑轨:1/挂壁滑轨:urn:adsk.wipprod:dm.lineage:valve1:') && c.includes('"wall_loops":"6"'))).toBe(true)

    expect(adoptPartIntent(project, rail.id, { wall_loops: '5' })).toBe(true)
    expect(rail.metadata.wall_loops).toBe('5')
  })

  it('exports original and variants and always restores parameters on error or cancel', async () => {
    const { fs, files } = createMemoryFs()
    let exportCount = 0
    const bridge = createMockBridge(files, sampleNodes, {
      async exportMesh() {
        exportCount += 1
        if (exportCount === 2) throw new Error('boom')
        const path = '/tmp/fusion-mesh.3mf'
        files.set(path, mesh3mf([
          { id: '1', name: '挂壁滑轨', z: '0' },
          { id: '2', name: '滑块托架', z: '5' },
        ]))
        return { path }
      },
    })
    const { project } = await createProjectFromModel(fs, bridge, '/work/valve.3mf')
    project.variants = [
      { name: '低水位', parameters: { water_level: '100 mm' } },
      { name: '高水位', parameters: { water_level: '180 mm' } },
    ]
    exportCount = 0
    const res = await exportProjectBatch(fs, bridge, project, '/work/valve.3mf', {
      original: true,
      variantNames: ['低水位', '高水位'],
      hasParameters: true,
    })
    expect(res.jobs).toHaveLength(3)
    expect(res.jobs[0].ok).toBe(true)
    expect(res.jobs[1].ok).toBe(false)
    expect(res.jobs[2].ok).toBe(true)
    expect(res.failed).toBe(1)
    expect(bridge.calls.at(-1)).toBe('restore:urn:adsk.wipprod:dm.lineage:valve1')

    let cancelAfterFirst = false
    const cancelled = await exportProjectBatch(fs, bridge, project, '/work/valve.3mf', {
      original: false,
      variantNames: ['低水位', '高水位'],
      hasParameters: true,
      fusionVersion: 5,
      onProgress: () => { cancelAfterFirst = true },
      shouldCancel: () => cancelAfterFirst,
    })
    expect(cancelled.cancelled).toBe(true)
    expect(cancelled.jobs).toHaveLength(1)
    expect(bridge.calls.at(-1)).toBe('restore:urn:adsk.wipprod:dm.lineage:valve1')
    expect(project.variantExports?.['低水位']?.fusionVersion).toBe(5)
  })

  it('resolves all 5 binding states, caches schema, checks export freshness, and backs up f3d incrementally', async () => {
    const { fs, files } = createMemoryFs()
    const bridge = createMockBridge(files, sampleNodes)
    const { project } = await createProjectFromModel(fs, bridge, '/work/valve.3mf')
    expect(project.sourceFusion?.documentId).toBe('urn:adsk.wipprod:dm.lineage:valve1')
    expect(project.parameterSchema).toHaveLength(1)

    const valveDoc: FusionDocumentInfo = {
      id: 'urn:adsk.wipprod:dm.lineage:valve1',
      name: '水位阀挂架',
      projectName: 'Admin Project',
      projectId: 'p1',
      folderName: '杂七杂八',
      versionNumber: 5,
      isActive: true,
      isSaved: true,
      isModified: false,
      hasDesign: true,
      hasExternalRefs: false,
    }
    const dryboxDoc: FusionDocumentInfo = {
      ...valveDoc,
      id: 'urn:adsk.wipprod:dm.lineage:drybox1',
      name: '推拉干燥盒',
      isActive: true,
    }
    const makeHealth = (active: FusionDocumentInfo, open: FusionDocumentInfo[]): Health => ({
      ok: true,
      version: '0.2.0',
      documentId: active.id,
      documentName: active.name,
      hasDesign: true,
      activeDocument: active,
      openDocuments: open,
    })

    // 1. offline
    expect(resolveBindingState(project, null).status).toBe('offline')
    // 2. active
    expect(resolveBindingState(project, makeHealth(valveDoc, [valveDoc])).status).toBe('active')
    // 3. background
    const bgState = resolveBindingState(project, makeHealth(dryboxDoc, [{ ...valveDoc, isActive: false }, dryboxDoc]))
    expect(bgState.status).toBe('background')
    expect(bgState.canOperateOnFusion).toBe(true)
    expect(bgState.isMismatch).toBe(false)
    // 4. closed (mismatch)
    const closedState = resolveBindingState(project, makeHealth(dryboxDoc, [dryboxDoc]))
    expect(closedState.status).toBe('closed')
    expect(closedState.canOperateOnFusion).toBe(false)
    expect(closedState.isMismatch).toBe(true)
    // 5. unbound
    project.sourceFusion = null
    expect(resolveBindingState(project, makeHealth(dryboxDoc, [dryboxDoc])).status).toBe('unbound')

    const bound = bindProjectToDocument(project, valveDoc)
    expect(bound.documentId).toBe(valveDoc.id)
    expect(syncParameterSchema(project, [{ name: 'water_level', expression: '140 mm', comment: '', unit: 'mm' }])).toBe(false)
    expect(syncParameterSchema(project, [{ name: 'water_level', expression: '160 mm', comment: '水位', unit: 'mm' }])).toBe(true)

    // Incremental f3d backup
    const first = await backupProjectF3d(bridge, project, '/work/valve.3mf', { currentVersion: 5 })
    expect(first.skipped).toBe(false)
    expect(files.has('/work/valve.f3d')).toBe(true)
    expect(first.versionNumber).toBe(5)
    expect((project as { sourceFusion?: { lastBackedUpVersion?: number | null } }).sourceFusion?.lastBackedUpVersion).toBe(5)
    const skipped = await backupProjectF3d(bridge, project, '/work/valve.3mf', { currentVersion: 5 })
    expect(skipped.skipped).toBe(true)
    const forced = await backupProjectF3d(bridge, project, '/work/valve.3mf', { force: true, currentVersion: 5 })
    expect(forced.skipped).toBe(false)

    // Freshness check
    const schema = project.parameterSchema || []
    project.variants = [{ name: '高水位', parameters: { water_level: '180 mm' } }]
    await exportProjectBatch(fs, bridge, project, '/work/valve.3mf', {
      original: false,
      variantNames: ['高水位'],
      fusionVersion: 5,
      parameterSchema: schema,
    })
    expect(isVariantExportFresh(project, '高水位', { water_level: '180 mm' }, schema, 5).fresh).toBe(true)
    expect(isVariantExportFresh(project, '高水位', { water_level: '190 mm' }, schema, 5).fresh).toBe(false)
    expect(isVariantExportFresh(project, '高水位', { water_level: '180 mm' }, schema, 6).fresh).toBe(false)
  })

  it('evaluates bind candidates safely and supports creating from a background documentId', async () => {
    const { fs, files } = createMemoryFs()
    const valveDoc: FusionDocumentInfo = {
      id: 'urn:valve',
      name: '水位阀挂架',
      projectName: 'Admin Project',
      projectId: 'p1',
      folderName: '杂七杂八',
      versionNumber: 5,
      isActive: false,
      isSaved: true,
      isModified: false,
      hasDesign: true,
      hasExternalRefs: false,
    }
    const dryboxDoc: FusionDocumentInfo = {
      ...valveDoc,
      id: 'urn:drybox',
      name: '推拉干燥盒',
      isActive: true,
    }
    const dryboxNodes: StructureNode[] = [
      {
        kind: 'component',
        name: '盒子:1',
        componentName: '盒子',
        path: '盒子:1',
        children: [{ kind: 'body', name: '盒子', componentName: '盒子', path: '盒子:1/盒子', children: [] }],
      },
    ]

    const bridge = createMockBridge(files, sampleNodes, {
      async getHealth() {
        return {
          ok: true,
          version: '0.2.0',
          documentId: dryboxDoc.id,
          documentName: dryboxDoc.name,
          hasDesign: true,
          activeDocument: dryboxDoc,
          openDocuments: [valveDoc, dryboxDoc],
        }
      },
    })

    // Creating explicitly from background valveDoc binds to valveDoc, not active dryboxDoc
    const { project } = await createProjectFromModel(fs, bridge, '/ws/水位阀挂架/水位阀挂架.3mf', undefined, {
      documentId: valveDoc.id,
    })
    expect(project.sourceFusion?.documentId).toBe(valveDoc.id)
    expect(bridge.calls.some((c) => c === `exportMesh:${valveDoc.id}`)).toBe(true)

    // Matching name + matching parts => safeAutoBind
    const clean = evaluateBindCandidates(project, '/ws/水位阀挂架/水位阀挂架.3mf', [valveDoc, dryboxDoc], {
      [valveDoc.id]: sampleNodes,
      [dryboxDoc.id]: dryboxNodes,
    })
    expect(clean[0].doc.id).toBe(valveDoc.id)
    expect(clean[0].safeAutoBind).toBe(true)

    // Misnamed file (named 水位阀挂架.3mf, but parts match 推拉干燥盒) => NOT safeAutoBind, surfaces 推拉干燥盒 first
    const dryboxProj = (await createProjectFromModel(fs, createMockBridge(files, dryboxNodes, {
      async exportMesh() {
        const path = '/tmp/drybox.3mf'
        files.set(path, mesh3mf([{ id: '1', name: '盒子', z: '0' }]))
        return { path }
      },
    }), '/ws/误命名/水位阀挂架.3mf')).project
    const conflicted = evaluateBindCandidates(dryboxProj, '/ws/误命名/水位阀挂架.3mf', [valveDoc, dryboxDoc], {
      [valveDoc.id]: sampleNodes,
      [dryboxDoc.id]: dryboxNodes,
    })
    expect(conflicted[0].doc.id).toBe(dryboxDoc.id)
    expect(conflicted[0].alignedParts).toBe(1)
    expect(conflicted[0].safeAutoBind).toBe(false)
  })
})
