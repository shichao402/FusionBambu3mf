import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { BridgeClient, StructureNode } from './bridge'
import type { FileStore } from './fs'
import {
  adoptPartIntent,
  createProjectFromModel,
  excludeFusionNode,
  exportProjectBatch,
  includeFusionNode,
  openProject,
  patchProjectPart,
  saveProject,
  summarizeProject,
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
      return { ok: true, version: '0.1.2', documentName: '水位阀挂架', hasDesign: true }
    },
    async getParameters() {
      calls.push('parameters')
      return { parameters: [{ name: 'water_level', expression: '140 mm', comment: '', unit: 'mm' }] }
    },
    async getStructure() {
      calls.push('structure')
      return { nodes, designIntent: { material_hint: 'PETG' } }
    },
    async applyParameters(params, backup) {
      calls.push(`apply:${backup}:${JSON.stringify(params)}`)
      return { ok: true }
    },
    async restoreParameters() {
      calls.push('restore')
      return { ok: true }
    },
    async previewMesh() {
      calls.push('previewMesh')
      return { ok: true, elapsedMs: 1, parts: [] }
    },
    async exportMesh() {
      calls.push('exportMesh')
      const path = '/tmp/fusion-mesh.3mf'
      files.set(path, mesh3mf([
        { id: '1', name: '挂壁滑轨', z: '0' },
        { id: '2', name: '滑块托架', z: '5' },
      ]))
      return { path }
    },
    async setAttributes(path, attributes) {
      calls.push(`setAttributes:${path}:${JSON.stringify(attributes)}`)
      return { ok: true, path, attributes }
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

    await writeBackPartIntent(bridge, rail, '挂壁滑轨:1/挂壁滑轨', { material_hint: 'PETG', print_note: '侧躺' })
    expect(bridge.calls.some((c) => c.startsWith('setAttributes:挂壁滑轨:1/挂壁滑轨:') && c.includes('"wall_loops":"6"'))).toBe(true)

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
    expect(bridge.calls.at(-1)).toBe('restore')

    let cancelAfterFirst = false
    const cancelled = await exportProjectBatch(fs, bridge, project, '/work/valve.3mf', {
      original: false,
      variantNames: ['低水位', '高水位'],
      hasParameters: true,
      onProgress: () => { cancelAfterFirst = true },
      shouldCancel: () => cancelAfterFirst,
    })
    expect(cancelled.cancelled).toBe(true)
    expect(cancelled.jobs).toHaveLength(1)
    expect(bridge.calls.at(-1)).toBe('restore')
  })
})
