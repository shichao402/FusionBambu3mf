import { strFromU8, strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  applyTransform12,
  autoLayoutProject,
  chooseBestRotation,
  detMat3,
  detectLayoutStatus,
  extractProjectMeshes,
  parseTransform12,
  readBuildItemTransforms,
  writeBuildItemTransforms,
} from './layout'
import { readProject, toBytes, type Project3mf } from './package'

function makeBoxMesh(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number) {
  const vertices = new Float32Array([
    minX, minY, minZ, maxX, minY, minZ, maxX, maxY, minZ, minX, maxY, minZ,
    minX, minY, maxZ, maxX, minY, maxZ, maxX, maxY, maxZ, minX, maxY, maxZ,
  ])
  // Outward-facing CCW triangles
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    1, 2, 6, 1, 6, 5, // +X
    3, 0, 4, 3, 4, 7, // -X
  ])
  return { vertices, indices }
}

function modelXmlForBoxes(boxes: { id: string; name: string; min: [number, number, number]; max: [number, number, number] }[]) {
  const objects = boxes.map((b) => {
    const m = makeBoxMesh(b.min[0], b.min[1], b.min[2], b.max[0], b.max[1], b.max[2])
    const vs: string[] = []
    for (let i = 0; i < m.vertices.length; i += 3) {
      vs.push(`<vertex x="${m.vertices[i]}" y="${m.vertices[i + 1]}" z="${m.vertices[i + 2]}"/>`)
    }
    const ts: string[] = []
    for (let i = 0; i < m.indices.length; i += 3) {
      ts.push(`<triangle v1="${m.indices[i]}" v2="${m.indices[i + 1]}" v3="${m.indices[i + 2]}"/>`)
    }
    return `<object id="${b.id}" name="${b.name}" type="model"><mesh><vertices>${vs.join('')}</vertices><triangles>${ts.join('')}</triangles></mesh></object>`
  }).join('')
  const items = boxes.map((b) => `<item objectid="${b.id}" printable="1"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objects}</resources><build>${items}</build></model>`
}

function makeProject(boxes: { id: string; name: string; min: [number, number, number]; max: [number, number, number] }[]): Project3mf {
  const modelXml = modelXmlForBoxes(boxes)
  const zip = zipSync({
    '3D/3dmodel.model': strToU8(modelXml),
  })
  const project: Project3mf = {
    files: { '3D/3dmodel.model': strToU8(modelXml) },
    objects: boxes.map((b) => ({
      id: b.id,
      metadata: { name: b.name, extruder: '1' },
      parts: [{ id: b.id, subtype: 'normal_part', metadata: { name: b.name, matrix: '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1' } }],
    })),
    plateXml: '',
    assembleXml: boxes.map((b) => `<assemble_item object_id="${b.id}" instance_id="0" transform="1 0 0 0 1 0 0 0 1 0 0 0" offset="0 0 0"/>`).join('\n'),
    variants: [],
    exportDir: '变体',
    members: null,
    autoLayout: null,
  }
  void zip
  project.assembleXml = `<assemble>\n${project.assembleXml}\n</assemble>`
  return project
}

describe('threemf layout', () => {
  it('chooses proper orthonormal rotations (det = +1) laying flat slabs down on Z=0', () => {
    // Tall thin standing plate: X=9, Y=21, Z=21 -> should lay flat so height is 9mm
    const nut = makeBoxMesh(-4.5, -10.5, -10.5, 4.5, 10.5, 10.5)
    const rot = chooseBestRotation(nut.vertices, nut.indices)
    expect(Math.abs(detMat3(rot) - 1)).toBeLessThan(1e-5)
    const rotated = applyTransform12(nut.vertices, [...rot, 0, 0, 0])
    const zs: number[] = []
    for (let i = 2; i < rotated.length; i += 3) zs.push(rotated[i])
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(9, 2)
  })

  it('auto-arranges without overlap, persists autoLayout, and preserves manual edits', () => {
    const project = makeProject([
      { id: '1', name: '滑轨', min: [0, 0, 0], max: [40, 30, 120] },
      { id: '2', name: '螺母A', min: [0, 0, 0], max: [9, 21, 21] },
      { id: '3', name: '螺母B', min: [0, 0, 0], max: [21, 9, 21] },
    ])
    expect(detectLayoutStatus(project)).toBe('none')

    expect(autoLayoutProject(project, { plateSize: [256, 256], gap: 8 })).toBe(true)
    expect(detectLayoutStatus(project)).toBe('auto')

    const meshes = extractProjectMeshes(project)
    expect(meshes).toHaveLength(3)
    for (const m of meshes) {
      expect(m.bbox[2]).toBeCloseTo(0, 2)
      expect(m.bbox[0]).toBeGreaterThanOrEqual(0)
      expect(m.bbox[1]).toBeGreaterThanOrEqual(0)
      expect(m.bbox[3]).toBeLessThanOrEqual(256)
      expect(m.bbox[4]).toBeLessThanOrEqual(256)
    }
    // Check zero pairwise XY overlap
    for (let i = 0; i < meshes.length; i += 1) {
      for (let j = i + 1; j < meshes.length; j += 1) {
        const a = meshes[i].bbox, b = meshes[j].bbox
        const overlapX = a[0] < b[3] && a[3] > b[0]
        const overlapY = a[1] < b[4] && a[4] > b[1]
        expect(overlapX && overlapY).toBe(false)
      }
    }

    // Roundtrip through 3MF zip preserves auto status
    const reloaded = readProject(toBytes(project))
    expect(detectLayoutStatus(reloaded)).toBe('auto')

    // Simulate user moving object 1 in Bambu Studio
    const xml = strFromU8(reloaded.files['3D/3dmodel.model'])
    const trs = readBuildItemTransforms(xml)
    const moved = parseTransform12(trs.get('1'))
    moved[9] += 25
    trs.set('1', moved.join(' '))
    reloaded.files['3D/3dmodel.model'] = strToU8(writeBuildItemTransforms(xml, trs))

    expect(detectLayoutStatus(reloaded)).toBe('manual')
    expect(autoLayoutProject(reloaded)).toBe(false)
  })
})
