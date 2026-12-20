import { strFromU8, strToU8 } from 'fflate'
import type { Project3mf } from './package'

const MODEL = '3D/3dmodel.model'
const IDENTITY_12 = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
export const IDENTITY_TRANSFORM_12 = '1 0 0 0 1 0 0 0 1 0 0 0'
const IDENTITY_MATRIX_16 = '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1'

export type BBox6 = [number, number, number, number, number, number]

export type MeshPart = {
  id: string
  name: string
  vertices: Float32Array
  indices: Uint32Array
  bbox: BBox6
}

export type AutoLayoutRecord = {
  mode: 'auto' | 'manual'
  transforms: Record<string, string>
}

export type LayoutStatus = 'none' | 'auto' | 'manual'

export function plateSizeForPrinter(printerId: string): [number, number] {
  const lower = (printerId || '').toLowerCase()
  if (lower.includes('a1 mini')) return [180, 180]
  if (lower.includes('h2d')) return [350, 320]
  return [256, 256]
}

export function parseTransform12(raw?: string | null): number[] {
  if (!raw) return IDENTITY_12.slice()
  const nums = raw.trim().split(/\s+/).map(Number)
  if (nums.length !== 12 || nums.some((n) => !Number.isFinite(n))) return IDENTITY_12.slice()
  return nums
}

function fmtNum(n: number): string {
  const cleaned = Math.abs(n) < 1e-6 ? 0 : n
  const fixed = cleaned.toFixed(5)
  return fixed.replace(/\.?0+$/, '') || '0'
}

export function formatTransform12(m: number[]): string {
  return m.slice(0, 12).map(fmtNum).join(' ')
}

export function isIdentityTransform12(m: number[], eps = 1e-3): boolean {
  for (let i = 0; i < 12; i += 1) {
    if (Math.abs(m[i] - IDENTITY_12[i]) > eps) return false
  }
  return true
}

export function isIdentityMatrix16(raw?: string | null, eps = 1e-3): boolean {
  if (!raw) return true
  const nums = raw.trim().split(/\s+/).map(Number)
  if (nums.length !== 16 || nums.some((n) => !Number.isFinite(n))) return true
  const ident = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  for (let i = 0; i < 16; i += 1) {
    if (Math.abs(nums[i] - ident[i]) > eps) return false
  }
  return true
}

export function transformsEqual(a?: string | null, b?: string | null, eps = 1e-2): boolean {
  const ma = parseTransform12(a)
  const mb = parseTransform12(b)
  for (let i = 0; i < 12; i += 1) {
    if (Math.abs(ma[i] - mb[i]) > eps) return false
  }
  return true
}

// 3MF uses row-vector 3x4 transforms: [x' y' z'] = [x y z] * R + [tx ty tz]
export function applyTransform12(vertices: Float32Array, m: number[]): Float32Array {
  const out = new Float32Array(vertices.length)
  const m0 = m[0], m1 = m[1], m2 = m[2]
  const m3 = m[3], m4 = m[4], m5 = m[5]
  const m6 = m[6], m7 = m[7], m8 = m[8]
  const tx = m[9], ty = m[10], tz = m[11]
  for (let i = 0; i < vertices.length; i += 3) {
    const x = vertices[i]
    const y = vertices[i + 1]
    const z = vertices[i + 2]
    out[i] = x * m0 + y * m3 + z * m6 + tx
    out[i + 1] = x * m1 + y * m4 + z * m7 + ty
    out[i + 2] = x * m2 + y * m5 + z * m8 + tz
  }
  return out
}

export function mulMat3(a: number[], b: number[]): number[] {
  // Row-vector composition: (v * a) * b = v * (a * b)
  const out = new Array<number>(9)
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[r * 3 + c] =
        a[r * 3] * b[c] +
        a[r * 3 + 1] * b[3 + c] +
        a[r * 3 + 2] * b[6 + c]
    }
  }
  return out
}

export function mulTransform12(a: number[], b: number[]): number[] {
  // Apply a first, then b: (v * Ra + ta) * Rb + tb = v * (Ra * Rb) + (ta * Rb + tb)
  const r = mulMat3(a.slice(0, 9), b.slice(0, 9))
  const tx = a[9] * b[0] + a[10] * b[3] + a[11] * b[6] + b[9]
  const ty = a[9] * b[1] + a[10] * b[4] + a[11] * b[7] + b[10]
  const tz = a[9] * b[2] + a[10] * b[5] + a[11] * b[8] + b[11]
  return [...r, tx, ty, tz]
}

export function detMat3(r: number[]): number {
  return (
    r[0] * (r[4] * r[8] - r[5] * r[7]) -
    r[1] * (r[3] * r[8] - r[5] * r[6]) +
    r[2] * (r[3] * r[7] - r[4] * r[6])
  )
}

export function computeBBox(vertices: Float32Array): BBox6 {
  if (vertices.length === 0) return [0, 0, 0, 0, 0, 0]
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < vertices.length; i += 3) {
    const x = vertices[i]
    const y = vertices[i + 1]
    const z = vertices[i + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  return [minX, minY, minZ, maxX, maxY, maxZ]
}

function getAttr(tagAttrs: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = tagAttrs.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*"([^"]*)"`))
  return match ? match[1] : null
}

function setAttr(tag: string, name: string, value: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(\\s${escaped}\\s*=\\s*)"[^"]*"`)
  if (re.test(tag)) return tag.replace(re, `$1"${value}"`)
  if (tag.endsWith('/>')) return `${tag.slice(0, -2)} ${name}="${value}"/>`
  if (tag.endsWith('>')) return `${tag.slice(0, -1)} ${name}="${value}">`
  return tag
}

type RawObjectData = {
  id: string
  name: string
  vertices?: Float32Array
  indices?: Uint32Array
  components?: { objectId: string; path?: string; transform: number[] }[]
}

function parseModelObjects(modelXml: string): Map<string, RawObjectData> {
  const map = new Map<string, RawObjectData>()
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g
  let match: RegExpExecArray | null
  while ((match = objRe.exec(modelXml)) !== null) {
    const attrs = match[1]
    const body = match[2]
    const id = getAttr(attrs, 'id')
    if (!id) continue
    const name = getAttr(attrs, 'name') || id

    if (body.includes('<mesh')) {
      const verts: number[] = []
      const vRe = /<vertex\b([^>]*)\/>/g
      let vm: RegExpExecArray | null
      while ((vm = vRe.exec(body)) !== null) {
        const va = vm[1]
        verts.push(
          Number(getAttr(va, 'x') || 0),
          Number(getAttr(va, 'y') || 0),
          Number(getAttr(va, 'z') || 0),
        )
      }
      const tris: number[] = []
      const tRe = /<triangle\b([^>]*)\/>/g
      let tm: RegExpExecArray | null
      while ((tm = tRe.exec(body)) !== null) {
        const ta = tm[1]
        tris.push(
          Number(getAttr(ta, 'v1') || 0),
          Number(getAttr(ta, 'v2') || 0),
          Number(getAttr(ta, 'v3') || 0),
        )
      }
      map.set(id, {
        id,
        name,
        vertices: new Float32Array(verts),
        indices: new Uint32Array(tris),
      })
    } else if (body.includes('<component')) {
      const comps: { objectId: string; path?: string; transform: number[] }[] = []
      const cRe = /<component\b([^>]*)\/>/g
      let cm: RegExpExecArray | null
      while ((cm = cRe.exec(body)) !== null) {
        const ca = cm[1]
        const oid = getAttr(ca, 'objectid')
        if (!oid) continue
        const p = getAttr(ca, 'p:path') || undefined
        const tr = parseTransform12(getAttr(ca, 'transform'))
        comps.push({ objectId: oid, path: p, transform: tr })
      }
      map.set(id, { id, name, components: comps })
    }
  }
  return map
}

function mergeGeometry(chunks: { vertices: Float32Array; indices: Uint32Array }[]): { vertices: Float32Array; indices: Uint32Array } {
  let totalVerts = 0
  let totalIdx = 0
  for (const ch of chunks) {
    totalVerts += ch.vertices.length
    totalIdx += ch.indices.length
  }
  const vertices = new Float32Array(totalVerts)
  const indices = new Uint32Array(totalIdx)
  let vOff = 0
  let iOff = 0
  let baseVert = 0
  for (const ch of chunks) {
    vertices.set(ch.vertices, vOff)
    for (let k = 0; k < ch.indices.length; k += 1) {
      indices[iOff + k] = ch.indices[k] + baseVert
    }
    vOff += ch.vertices.length
    iOff += ch.indices.length
    baseVert += ch.vertices.length / 3
  }
  return { vertices, indices }
}

function resolveObjectGeometry(
  id: string,
  modelPath: string,
  project: Project3mf,
  cache: Map<string, Map<string, RawObjectData>>,
  accTransform: number[],
): { vertices: Float32Array; indices: Uint32Array } {
  const key = modelPath.replace(/^\//, '')
  let objects = cache.get(key)
  if (!objects) {
    const raw = project.files[key]
    objects = raw ? parseModelObjects(strFromU8(raw)) : new Map()
    cache.set(key, objects)
  }
  const obj = objects.get(id)
  if (!obj) return { vertices: new Float32Array(0), indices: new Uint32Array(0) }
  if (obj.vertices && obj.indices) {
    const transformed = isIdentityTransform12(accTransform)
      ? obj.vertices.slice()
      : applyTransform12(obj.vertices, accTransform)
    return { vertices: transformed, indices: obj.indices.slice() }
  }
  if (obj.components?.length) {
    const chunks: { vertices: Float32Array; indices: Uint32Array }[] = []
    for (const comp of obj.components) {
      const nextTr = mulTransform12(comp.transform, accTransform)
      chunks.push(resolveObjectGeometry(comp.objectId, comp.path || key, project, cache, nextTr))
    }
    return mergeGeometry(chunks)
  }
  return { vertices: new Float32Array(0), indices: new Uint32Array(0) }
}

export function readBuildItemTransforms(modelXml: string): Map<string, string> {
  const result = new Map<string, string>()
  const buildMatch = modelXml.match(/<build\b[^>]*>([\s\S]*?)<\/build>/)
  if (!buildMatch) return result
  const itemRe = /<item\b([^>]*)\/>/g
  let match: RegExpExecArray | null
  while ((match = itemRe.exec(buildMatch[1])) !== null) {
    const attrs = match[1]
    const objectId = getAttr(attrs, 'objectid')
    if (!objectId) continue
    result.set(objectId, getAttr(attrs, 'transform') || IDENTITY_TRANSFORM_12)
  }
  return result
}

export function writeBuildItemTransforms(modelXml: string, transforms: Map<string, string>): string {
  return modelXml.replace(/(<build\b[^>]*>)([\s\S]*?)(<\/build>)/, (_all, open, inner, close) => {
    const updated = inner.replace(/<item\b([^>]*)\/>/g, (tag: string, attrs: string) => {
      const objectId = getAttr(attrs, 'objectid')
      if (!objectId || !transforms.has(objectId)) return tag
      return setAttr(tag, 'transform', transforms.get(objectId) || IDENTITY_TRANSFORM_12)
    })
    return `${open}${updated}${close}`
  })
}

export function extractProjectMeshes(project: Project3mf, options?: { raw?: boolean }): MeshPart[] {
  const raw = project.files[MODEL]
  if (!raw) return []
  const modelXml = strFromU8(raw)
  const buildTransforms = readBuildItemTransforms(modelXml)
  const cache = new Map<string, Map<string, RawObjectData>>()
  cache.set(MODEL, parseModelObjects(modelXml))

  const parts: MeshPart[] = []
  for (const obj of project.objects) {
    const itemTr = options?.raw ? IDENTITY_12.slice() : parseTransform12(buildTransforms.get(obj.id))
    const geom = resolveObjectGeometry(obj.id, MODEL, project, cache, itemTr)
    if (geom.vertices.length === 0) continue
    parts.push({
      id: obj.id,
      name: obj.metadata.name || obj.parts[0]?.metadata.name || obj.id,
      vertices: geom.vertices,
      indices: geom.indices,
      bbox: computeBBox(geom.vertices),
    })
  }
  return parts
}

function assembleHasNonIdentity(assembleXml: string): boolean {
  if (!assembleXml) return false
  const itemRe = /<assemble_item\b([^>]*)\/>/g
  let match: RegExpExecArray | null
  while ((match = itemRe.exec(assembleXml)) !== null) {
    const tr = getAttr(match[1], 'transform')
    if (tr && !isIdentityTransform12(parseTransform12(tr))) return true
    const off = getAttr(match[1], 'offset')
    if (off) {
      const nums = off.trim().split(/\s+/).map(Number)
      if (nums.some((n) => Math.abs(n) > 1e-2)) return true
    }
  }
  return false
}

export function detectLayoutStatus(project: Project3mf): LayoutStatus {
  const raw = project.files[MODEL]
  const modelXml = raw ? strFromU8(raw) : ''
  const buildTransforms = readBuildItemTransforms(modelXml)

  const hasBuildNonIdent = project.objects.some((obj) => !isIdentityTransform12(parseTransform12(buildTransforms.get(obj.id))))
  const hasPartNonIdent = project.objects.some((obj) => obj.parts.some((p) => !isIdentityMatrix16(p.metadata.matrix)))
  const hasAssembleNonIdent = assembleHasNonIdentity(project.assembleXml)

  if (!hasBuildNonIdent && !hasPartNonIdent && !hasAssembleNonIdent) {
    return 'none'
  }
  if (project.autoLayout?.mode === 'auto' && !hasPartNonIdent && !hasAssembleNonIdent) {
    const recorded = project.autoLayout.transforms || {}
    const allMatch = project.objects.every((obj) => {
      const name = obj.metadata.name || obj.parts[0]?.metadata.name || obj.id
      const expected = recorded[name]
      if (!expected) return false
      return transformsEqual(buildTransforms.get(obj.id) || IDENTITY_TRANSFORM_12, expected, 1e-2)
    })
    if (allMatch) return 'auto'
  }
  return 'manual'
}

// 6 cardinal row-vector 3x3 rotations (all det = +1) mapping ±X, ±Y, ±Z to -Z
const CARDINAL_ROTATIONS: number[][] = [
  [1, 0, 0, 0, 1, 0, 0, 0, 1],    // -Z -> -Z
  [1, 0, 0, 0, -1, 0, 0, 0, -1],  // +Z -> -Z
  [1, 0, 0, 0, 0, 1, 0, -1, 0],   // -Y -> -Z (side-lying with -Y on bed, +Y up)
  [1, 0, 0, 0, 0, -1, 0, 1, 0],   // +Y -> -Z
  [0, 0, -1, 0, 1, 0, 1, 0, 0],   // +X -> -Z
  [0, 0, 1, 0, 1, 0, -1, 0, 0],   // -X -> -Z
]

const ROT_Z_90 = [0, 1, 0, -1, 0, 0, 0, 0, 1] // row-vector +90° around Z, det = +1

function rotationMappingVectorToNegZ(nx: number, ny: number, nz: number): number[] {
  // Build proper orthonormal row-vector matrix R (det = +1) such that [nx, ny, nz] * R = [0, 0, -1]
  // Equivalent to column-vector Rodrigues for mapping n -> (0,0,-1), then transposing!
  const len = Math.hypot(nx, ny, nz)
  if (len < 1e-8) return CARDINAL_ROTATIONS[0].slice()
  const ax = nx / len, ay = ny / len, az = nz / len
  const dot = -az
  if (dot > 0.9995) return CARDINAL_ROTATIONS[0].slice()
  if (dot < -0.9995) return CARDINAL_ROTATIONS[1].slice()

  const k = 1 / (1 + dot)
  // Column-vector Rodrigues M = I + [v]x + [v]x^2 * k with v = a × (0, 0, -1) = (-ay, ax, 0)
  // [v]x = [[0, 0, ax], [0, 0, ay], [-ax, -ay, 0]]
  const m00 = 1 - ax * ax * k
  const m01 = -ax * ay * k
  const m02 = ax
  const m10 = -ax * ay * k
  const m11 = 1 - ay * ay * k
  const m12 = ay
  const m20 = -ax
  const m21 = -ay
  const m22 = 1 - (ax * ax + ay * ay) * k
  // Row-vector matrix is M^T
  return [m00, m10, m20, m01, m11, m21, m02, m12, m22]
}

function gatherCandidateRotations(vertices: Float32Array, indices: Uint32Array): number[][] {
  const candidates = CARDINAL_ROTATIONS.map((r) => r.slice())
  const clusters: { nx: number; ny: number; nz: number; area: number }[] = []

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3
    const b = indices[i + 1] * 3
    const c = indices[i + 2] * 3
    const e1x = vertices[b] - vertices[a]
    const e1y = vertices[b + 1] - vertices[a + 1]
    const e1z = vertices[b + 2] - vertices[a + 2]
    const e2x = vertices[c] - vertices[a]
    const e2y = vertices[c + 1] - vertices[a + 1]
    const e2z = vertices[c + 2] - vertices[a + 2]
    const cx = e1y * e2z - e1z * e2y
    const cy = e1z * e2x - e1x * e2z
    const cz = e1x * e2y - e1y * e2x
    const len = Math.hypot(cx, cy, cz)
    if (len < 1e-6) continue
    const nx = cx / len, ny = cy / len, nz = cz / len
    // Skip normals already close to cardinal axes
    if (Math.abs(nx) > 0.99 || Math.abs(ny) > 0.99 || Math.abs(nz) > 0.99) continue
    const area = 0.5 * len
    let matched = false
    for (const cl of clusters) {
      if (cl.nx * nx + cl.ny * ny + cl.nz * nz > 0.995) {
        cl.area += area
        matched = true
        break
      }
    }
    if (!matched && clusters.length < 32) {
      clusters.push({ nx, ny, nz, area })
    }
  }

  clusters.sort((x, y) => y.area - x.area)
  for (const cl of clusters.slice(0, 4)) {
    candidates.push(rotationMappingVectorToNegZ(cl.nx, cl.ny, cl.nz))
  }
  return candidates
}

function scoreOrientation(vertices: Float32Array, indices: Uint32Array, rot: number[]): { score: number; height: number } {
  const m2 = rot[2]
  const m5 = rot[5]
  const m8 = rot[8]

  const nVerts = vertices.length / 3
  const rotZ = new Float32Array(nVerts)
  let minZ = Infinity
  let maxZ = -Infinity
  for (let i = 0; i < nVerts; i += 1) {
    const x = vertices[i * 3]
    const y = vertices[i * 3 + 1]
    const z = vertices[i * 3 + 2]
    const rz = x * m2 + y * m5 + z * m8
    rotZ[i] = rz
    if (rz < minZ) minZ = rz
    if (rz > maxZ) maxZ = rz
  }

  let contactArea = 0
  let overhangPenalty = 0
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i]
    const i1 = indices[i + 1]
    const i2 = indices[i + 2]
    const a = i0 * 3, b = i1 * 3, c = i2 * 3
    const e1x = vertices[b] - vertices[a]
    const e1y = vertices[b + 1] - vertices[a + 1]
    const e1z = vertices[b + 2] - vertices[a + 2]
    const e2x = vertices[c] - vertices[a]
    const e2y = vertices[c + 1] - vertices[a + 1]
    const e2z = vertices[c + 2] - vertices[a + 2]
    const cx = e1y * e2z - e1z * e2y
    const cy = e1z * e2x - e1x * e2z
    const cz = e1x * e2y - e1y * e2x
    const len = Math.hypot(cx, cy, cz)
    if (len < 1e-6) continue
    const nz = (cx * m2 + cy * m5 + cz * m8) / len
    const area = 0.5 * len
    const z0 = rotZ[i0], z1 = rotZ[i1], z2 = rotZ[i2]
    const avgZ = (z0 + z1 + z2) / 3
    const triMaxZ = Math.max(z0, z1, z2)

    if (nz < -0.95 && triMaxZ <= minZ + 0.30) {
      contactArea += area
    } else if (nz < -0.73 && avgZ > minZ + 0.35) {
      // Slope > 47 deg from vertical (45° self-supporting features incur zero penalty)
      overhangPenalty += area * (-nz) * (1 + (avgZ - minZ) * 0.04)
    }
  }

  const height = maxZ - minZ
  const score = overhangPenalty * 120 - contactArea * 2.5 + height * 0.15
  return { score, height }
}

export function chooseBestRotation(vertices: Float32Array, indices: Uint32Array): number[] {
  if (vertices.length === 0 || indices.length === 0) return CARDINAL_ROTATIONS[0].slice()
  const candidates = gatherCandidateRotations(vertices, indices)
  let bestRot = candidates[0]
  let bestScore = Infinity
  let bestHeight = Infinity
  for (const rot of candidates) {
    const { score, height } = scoreOrientation(vertices, indices, rot)
    if (score < bestScore - 1e-4 || (Math.abs(score - bestScore) <= 1e-4 && height < bestHeight)) {
      bestScore = score
      bestHeight = height
      bestRot = rot
    }
  }
  return bestRot
}

type PackedItem = {
  id: string
  name: string
  rot: number[]
  bbox: BBox6
  w: number
  d: number
  x: number
  y: number
}

function packItems(items: PackedItem[], plateSize: [number, number], gap: number): PackedItem[] {
  const [plateW, plateD] = plateSize
  const sorted = items.slice().sort((a, b) => Math.max(b.w, b.d) - Math.max(a.w, a.d) || (b.w * b.d - a.w * a.d))

  let curX = 0
  let curY = 0
  let rowH = 0
  let usedW = 0
  let usedH = 0

  for (const item of sorted) {
    // Orient long axis along X on the shelf when that yields a tighter height
    if (item.d > item.w * 1.15) {
      const nextRot = mulMat3(item.rot, ROT_Z_90)
      item.rot = nextRot
      const tmp = item.w
      item.w = item.d
      item.d = tmp
    }
    if (curX > 0 && curX + item.w > plateW - 8) {
      // Try 90° Z-rotation if it fits the remaining space on this shelf
      if (item.d <= plateW - 8 - curX && item.w <= rowH + 12) {
        item.rot = mulMat3(item.rot, ROT_Z_90)
        const tmp = item.w
        item.w = item.d
        item.d = tmp
      } else {
        curX = 0
        curY += rowH + gap
        rowH = 0
      }
    }
    item.x = curX
    item.y = curY
    curX += item.w + gap
    if (item.d > rowH) rowH = item.d
    if (curX - gap > usedW) usedW = curX - gap
    if (curY + rowH > usedH) usedH = curY + rowH
  }

  // Center packed cluster on the build plate (plateW/2, plateD/2)
  const offX = (plateW - usedW) / 2
  const offY = (plateD - usedH) / 2
  for (const item of sorted) {
    item.x += offX
    item.y += offY
  }
  return sorted
}

function computePackedTransform(vertices: Float32Array, rot: number[], packX: number, packY: number): number[] {
  const rot12 = [...rot, 0, 0, 0]
  const rotated = applyTransform12(vertices, rot12)
  const bbox = computeBBox(rotated)
  const tx = packX - bbox[0]
  const ty = packY - bbox[1]
  const tz = -bbox[2]
  return [...rot, tx, ty, tz]
}

export function autoLayoutMeshParts(
  parts: MeshPart[],
  plateSize: [number, number] = [256, 256],
  gap = 8,
): MeshPart[] {
  if (!parts.length) return []
  const items: PackedItem[] = parts.map((part) => {
    const rot = chooseBestRotation(part.vertices, part.indices)
    const rotated = applyTransform12(part.vertices, [...rot, 0, 0, 0])
    const bbox = computeBBox(rotated)
    return {
      id: part.id,
      name: part.name,
      rot,
      bbox,
      w: bbox[3] - bbox[0],
      d: bbox[4] - bbox[1],
      x: 0,
      y: 0,
    }
  })
  const packed = packItems(items, plateSize, gap)
  const byId = new Map(parts.map((p) => [p.id, p]))
  return packed.map((item) => {
    const src = byId.get(item.id)!
    const tr = computePackedTransform(src.vertices, item.rot, item.x, item.y)
    const vertices = applyTransform12(src.vertices, tr)
    return {
      id: src.id,
      name: src.name,
      vertices,
      indices: src.indices,
      bbox: computeBBox(vertices),
    }
  })
}

function resetAssembleTransforms(assembleXml: string): string {
  if (!assembleXml) return assembleXml
  return assembleXml.replace(/<assemble_item\b([^>]*)\/>/g, (tag) => {
    let next = setAttr(tag, 'transform', IDENTITY_TRANSFORM_12)
    if (next.includes('offset=')) {
      next = setAttr(next, 'offset', '0 0 0')
    }
    return next
  })
}

export function autoLayoutProject(
  project: Project3mf,
  options?: { plateSize?: [number, number]; gap?: number; force?: boolean },
): boolean {
  if (!options?.force && detectLayoutStatus(project) === 'manual') {
    return false
  }
  const rawModel = project.files[MODEL]
  if (!rawModel || !project.objects.length) return false

  let plateSize = options?.plateSize
  if (!plateSize) {
    const projRaw = project.files['Metadata/project_settings.config']
    let printerId = ''
    if (projRaw) {
      try {
        const parsed = JSON.parse(strFromU8(projRaw)) as { printer_settings_id?: string }
        printerId = parsed.printer_settings_id || ''
      } catch {
        // Fallback to default plate
      }
    }
    plateSize = plateSizeForPrinter(printerId)
  }
  const gap = options?.gap ?? 8

  const rawMeshes = extractProjectMeshes(project, { raw: true })
  if (!rawMeshes.length) return false

  const items: PackedItem[] = rawMeshes.map((mesh) => {
    const rot = chooseBestRotation(mesh.vertices, mesh.indices)
    const rotated = applyTransform12(mesh.vertices, [...rot, 0, 0, 0])
    const bbox = computeBBox(rotated)
    return {
      id: mesh.id,
      name: mesh.name,
      rot,
      bbox,
      w: bbox[3] - bbox[0],
      d: bbox[4] - bbox[1],
      x: 0,
      y: 0,
    }
  })

  const packed = packItems(items, plateSize, gap)
  const meshById = new Map(rawMeshes.map((m) => [m.id, m]))
  const idTransforms = new Map<string, string>()
  const nameTransforms: Record<string, string> = {}

  for (const item of packed) {
    const mesh = meshById.get(item.id)!
    const tr = formatTransform12(computePackedTransform(mesh.vertices, item.rot, item.x, item.y))
    idTransforms.set(item.id, tr)
    nameTransforms[item.name] = tr
  }

  project.files[MODEL] = strToU8(writeBuildItemTransforms(strFromU8(rawModel), idTransforms))
  project.assembleXml = resetAssembleTransforms(project.assembleXml)
  project.objects.forEach((obj) => {
    obj.parts.forEach((part) => {
      part.metadata = { ...part.metadata, matrix: IDENTITY_MATRIX_16 }
    })
  })
  project.autoLayout = { mode: 'auto', transforms: nameTransforms }
  return true
}
