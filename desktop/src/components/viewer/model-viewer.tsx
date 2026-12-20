import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { cn } from '@/lib/cn'
import type { PreviewMeshPart } from '@/bridge'
import type { BBox6, MeshPart } from '../../../threemf/layout'

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

export function decodePreviewMeshParts(parts: PreviewMeshPart[]): MeshPart[] {
  return parts.map((part) => {
    const vb = decodeBase64ToBytes(part.verticesB64)
    const ib = decodeBase64ToBytes(part.indicesB64)
    return {
      id: part.id,
      name: part.name,
      vertices: new Float32Array(vb.buffer, vb.byteOffset, Math.floor(vb.byteLength / 4)),
      indices: new Uint32Array(ib.buffer, ib.byteOffset, Math.floor(ib.byteLength / 4)),
      bbox: part.bboxMm,
    }
  })
}

const PALETTE: [number, number, number][] = [
  [0.54, 0.62, 0.72],
  [0.44, 0.64, 0.74],
  [0.56, 0.54, 0.70],
  [0.44, 0.66, 0.60],
  [0.66, 0.59, 0.48],
  [0.64, 0.52, 0.60],
]
const SELECTED_COLOR: [number, number, number] = [0.05, 0.76, 0.34]

const VERT_SHADER = `
attribute vec3 aPos;
attribute vec3 aNormal;
uniform mat4 uMVP;
varying vec3 vNormal;
varying vec3 vWorldPos;
void main() {
  vNormal = aNormal;
  vWorldPos = aPos;
  gl_Position = uMVP * vec4(aPos, 1.0);
}
`

const FRAG_SHADER = `
precision mediump float;
uniform vec3 uColor;
uniform float uUnlit;
varying vec3 vNormal;
varying vec3 vWorldPos;
void main() {
  if (uUnlit > 0.5) {
    gl_FragColor = vec4(uColor, 1.0);
    return;
  }
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec3 l1 = normalize(vec3(0.55, -0.65, 0.85));
  vec3 l2 = normalize(vec3(-0.7, 0.5, 0.45));
  float d1 = max(dot(n, l1), 0.0);
  float d2 = max(dot(n, l2), 0.0);
  float hemi = 0.5 + 0.5 * n.z;
  float shade = 0.24 + 0.14 * hemi + 0.56 * d1 + 0.22 * d2;
  vec3 col = uColor * shade;
  // Subtle specular sheen for crisp CAD edges
  vec3 h = normalize(l1 + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(n, h), 0.0), 28.0) * 0.12;
  gl_FragColor = vec4(min(col + spec, 1.0), 1.0);
}
`

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)
  if (!s) throw new Error('无法创建着色器')
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(s) || 'shader compile failed'
    gl.deleteShader(s)
    throw new Error(info)
  }
  return s
}

function buildProgram(gl: WebGLRenderingContext): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SHADER)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SHADER)
  const prog = gl.createProgram()
  if (!prog) throw new Error('无法创建着色器程序')
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'program link failed'
    gl.deleteProgram(prog)
    throw new Error(info)
  }
  return prog
}

function expandFlatTriangles(part: MeshPart): { positions: Float32Array; normals: Float32Array; count: number } {
  const { vertices, indices } = part
  const triCount = Math.floor(indices.length / 3)
  const positions = new Float32Array(triCount * 9)
  const normals = new Float32Array(triCount * 9)
  let out = 0
  for (let i = 0; i < triCount; i += 1) {
    const i0 = indices[i * 3] * 3
    const i1 = indices[i * 3 + 1] * 3
    const i2 = indices[i * 3 + 2] * 3
    const ax = vertices[i0], ay = vertices[i0 + 1], az = vertices[i0 + 2]
    const bx = vertices[i1], by = vertices[i1 + 1], bz = vertices[i1 + 2]
    const cx = vertices[i2], cy = vertices[i2 + 1], cz = vertices[i2 + 2]
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
    let nx = e1y * e2z - e1z * e2y
    let ny = e1z * e2x - e1x * e2z
    let nz = e1x * e2y - e1y * e2x
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len
    positions[out] = ax; positions[out + 1] = ay; positions[out + 2] = az
    positions[out + 3] = bx; positions[out + 4] = by; positions[out + 5] = bz
    positions[out + 6] = cx; positions[out + 7] = cy; positions[out + 8] = cz
    normals[out] = nx; normals[out + 1] = ny; normals[out + 2] = nz
    normals[out + 3] = nx; normals[out + 4] = ny; normals[out + 5] = nz
    normals[out + 6] = nx; normals[out + 7] = ny; normals[out + 8] = nz
    out += 9
  }
  return { positions, normals, count: triCount * 3 }
}

function mulMat4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16)
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3]
    }
  }
  return out
}

function perspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovRad / 2)
  const nf = 1 / (near - far)
  const out = new Float32Array(16)
  out[0] = f / aspect
  out[5] = f
  out[10] = (far + near) * nf
  out[11] = -1
  out[14] = 2 * far * near * nf
  return out
}

function lookAt(eye: [number, number, number], target: [number, number, number], up: [number, number, number]): Float32Array {
  let fx = eye[0] - target[0], fy = eye[1] - target[1], fz = eye[2] - target[2]
  const fl = Math.hypot(fx, fy, fz) || 1
  fx /= fl; fy /= fl; fz /= fl
  let rx = up[1] * fz - up[2] * fy
  let ry = up[2] * fx - up[0] * fz
  let rz = up[0] * fy - up[1] * fx
  const rl = Math.hypot(rx, ry, rz) || 1
  rx /= rl; ry /= rl; rz /= rl
  const ux = fy * rz - fz * ry
  const uy = fz * rx - fx * rz
  const uz = fx * ry - fy * rx
  const out = new Float32Array(16)
  out[0] = rx; out[4] = ry; out[8] = rz
  out[1] = ux; out[5] = uy; out[9] = uz
  out[2] = fx; out[6] = fy; out[10] = fz
  out[12] = -(rx * eye[0] + ry * eye[1] + rz * eye[2])
  out[13] = -(ux * eye[0] + uy * eye[1] + uz * eye[2])
  out[14] = -(fx * eye[0] + fy * eye[1] + fz * eye[2])
  out[15] = 1
  return out
}

function combinedBBox(parts: MeshPart[]): BBox6 | null {
  if (!parts.length) return null
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (const p of parts) {
    if (p.bbox[0] < minX) minX = p.bbox[0]
    if (p.bbox[1] < minY) minY = p.bbox[1]
    if (p.bbox[2] < minZ) minZ = p.bbox[2]
    if (p.bbox[3] > maxX) maxX = p.bbox[3]
    if (p.bbox[4] > maxY) maxY = p.bbox[4]
    if (p.bbox[5] > maxZ) maxZ = p.bbox[5]
  }
  return [minX, minY, minZ, maxX, maxY, maxZ]
}

type GpuMesh = {
  id: string
  name: string
  posBuf: WebGLBuffer
  normBuf: WebGLBuffer
  count: number
}

type CameraState = {
  yaw: number
  pitch: number
  dist: number
  target: [number, number, number]
}

export function ModelViewer(props: {
  parts: MeshPart[]
  selectedId?: string
  selectedName?: string
  plateSize?: [number, number]
  showPlate?: boolean
  viewKey?: string
  diffs?: string[]
  loading?: boolean
  statusText?: string
  errorText?: string
  emptyText?: string
  className?: string
  actions?: ReactNode
}) {
  const plateSize = props.plateSize ?? [256, 256]
  const showPlate = props.showPlate ?? true
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const glRef = useRef<{
    gl: WebGLRenderingContext
    prog: WebGLProgram
    aPos: number
    aNormal: number
    uMVP: WebGLUniformLocation | null
    uColor: WebGLUniformLocation | null
    uUnlit: WebGLUniformLocation | null
    meshes: GpuMesh[]
  } | null>(null)
  const propsRef = useRef({
    selectedId: props.selectedId,
    selectedName: props.selectedName,
    showPlate,
    plateSize,
  })
  propsRef.current = {
    selectedId: props.selectedId,
    selectedName: props.selectedName,
    showPlate,
    plateSize,
  }
  const camRef = useRef<CameraState>({ yaw: -0.78, pitch: 0.56, dist: 320, target: [128, 128, 16] })
  const framedRef = useRef(false)
  const lastViewKeyRef = useRef(props.viewKey)
  const lastBoundsRef = useRef<{ cx: number; cy: number; cz: number; size: number } | null>(null)
  const dragRef = useRef<{ mode: 'orbit' | 'pan'; x: number; y: number } | null>(null)
  const [webglError, setWebglError] = useState('')

  const totalTriangles = useMemo(
    () => props.parts.reduce((sum, p) => sum + Math.floor(p.indices.length / 3), 0),
    [props.parts],
  )
  const activePart = useMemo(
    () => props.parts.find((p) => (
      (props.selectedId && p.id === props.selectedId)
      || (props.selectedName && p.name === props.selectedName)
    )),
    [props.parts, props.selectedId, props.selectedName],
  )
  const displayBBox = useMemo(
    () => (activePart ? activePart.bbox : combinedBBox(props.parts)),
    [activePart, props.parts],
  )

  const renderScene = useCallback(() => {
    const ctx = glRef.current
    const canvas = canvasRef.current
    if (!ctx || !canvas) return
    const { gl, prog, aPos, aNormal, uMVP, uColor, uUnlit, meshes } = ctx

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr))
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }

    gl.viewport(0, 0, w, h)
    gl.clearColor(0.055, 0.066, 0.086, 1)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.enable(gl.DEPTH_TEST)
    gl.useProgram(prog)

    const cam = camRef.current
    const cp = Math.cos(cam.pitch)
    const sp = Math.sin(cam.pitch)
    const cy = Math.cos(cam.yaw)
    const sy = Math.sin(cam.yaw)
    const eye: [number, number, number] = [
      cam.target[0] + cam.dist * cp * cy,
      cam.target[1] + cam.dist * cp * sy,
      cam.target[2] + cam.dist * sp,
    ]
    const proj = perspective((40 * Math.PI) / 180, w / h, Math.max(1, cam.dist * 0.01), Math.max(3000, cam.dist * 12))
    const view = lookAt(eye, cam.target, [0, 0, 1])
    const mvp = mulMat4(proj, view)
    gl.uniformMatrix4fv(uMVP, false, mvp)

    // Build plate grid on Z=0
    const { showPlate: curShowPlate, plateSize: curPlateSize, selectedId: curSelId, selectedName: curSelName } = propsRef.current
    if (curShowPlate) {
      const [pw, pd] = curPlateSize
      gl.uniform1f(uUnlit, 1)
      gl.disableVertexAttribArray(aNormal)
      gl.vertexAttrib3f(aNormal, 0, 0, 1)

      // Plate fill quad slightly below Z=0 to prevent z-fighting with bottom faces
      const quad = new Float32Array([
        0, 0, -0.15, pw, 0, -0.15, pw, pd, -0.15,
        0, 0, -0.15, pw, pd, -0.15, 0, pd, -0.15,
      ])
      const qb = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, qb)
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STREAM_DRAW)
      gl.enableVertexAttribArray(aPos)
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0)
      gl.uniform3f(uColor, 0.095, 0.11, 0.14)
      gl.drawArrays(gl.TRIANGLES, 0, 6)

      const minorLines: number[] = []
      const majorLines: number[] = []
      for (let x = 0; x <= pw; x += 10) {
        const dest = x % 50 === 0 || x === pw ? majorLines : minorLines
        dest.push(x, 0, -0.05, x, pd, -0.05)
      }
      for (let y = 0; y <= pd; y += 10) {
        const dest = y % 50 === 0 || y === pd ? majorLines : minorLines
        dest.push(0, y, -0.05, pw, y, -0.05)
      }

      const lb = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, lb)
      if (minorLines.length) {
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(minorLines), gl.STREAM_DRAW)
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0)
        gl.uniform3f(uColor, 0.14, 0.16, 0.20)
        gl.drawArrays(gl.LINES, 0, minorLines.length / 3)
      }
      if (majorLines.length) {
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(majorLines), gl.STREAM_DRAW)
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0)
        gl.uniform3f(uColor, 0.21, 0.24, 0.30)
        gl.drawArrays(gl.LINES, 0, majorLines.length / 3)
      }
      // Accent X/Y origin border
      const border = new Float32Array([
        0, 0, 0, pw, 0, 0,
        0, 0, 0, 0, pd, 0,
        pw, 0, 0, pw, pd, 0,
        0, pd, 0, pw, pd, 0,
      ])
      gl.bufferData(gl.ARRAY_BUFFER, border, gl.STREAM_DRAW)
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0)
      gl.uniform3f(uColor, 0.0, 0.62, 0.26)
      gl.drawArrays(gl.LINES, 0, 4)
      gl.uniform3f(uColor, 0.28, 0.32, 0.38)
      gl.drawArrays(gl.LINES, 4, 4)

      gl.deleteBuffer(qb)
      gl.deleteBuffer(lb)
    }

    // Draw mesh parts
    const hasSelection = Boolean(curSelId || curSelName)
    gl.uniform1f(uUnlit, 0)
    gl.enableVertexAttribArray(aPos)
    gl.enableVertexAttribArray(aNormal)

    meshes.forEach((mesh, idx) => {
      const selected = Boolean(
        (curSelId && mesh.id === curSelId)
        || (curSelName && mesh.name === curSelName),
      )
      const base = selected ? SELECTED_COLOR : PALETTE[idx % PALETTE.length]
      const dim = hasSelection && !selected ? 0.65 : 1.0
      gl.uniform3f(uColor, base[0] * dim, base[1] * dim, base[2] * dim)

      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuf)
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0)
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.normBuf)
      gl.vertexAttribPointer(aNormal, 3, gl.FLOAT, false, 0, 0)
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count)
    })
  }, [])

  const frameCamera = useCallback((preset: 'iso' | 'top' | 'front' = 'iso', keepAngles = false) => {
    const bbox = combinedBBox(props.parts)
    if (bbox) {
      const cx = (bbox[0] + bbox[3]) / 2
      const cy = (bbox[1] + bbox[4]) / 2
      const cz = (bbox[2] + bbox[5]) / 2
      const size = Math.max(bbox[3] - bbox[0], bbox[4] - bbox[1], bbox[5] - bbox[2], 40)
      const dist = size * 1.65
      lastBoundsRef.current = { cx, cy, cz, size }
      if (keepAngles) {
        camRef.current = { ...camRef.current, dist, target: [cx, cy, cz] }
      } else {
        camRef.current = preset === 'top'
          ? { yaw: -Math.PI / 2, pitch: 1.48, dist, target: [cx, cy, cz] }
          : preset === 'front'
            ? { yaw: -Math.PI / 2, pitch: 0.08, dist, target: [cx, cy, cz] }
            : { yaw: -0.78, pitch: 0.54, dist, target: [cx, cy, cz] }
      }
    } else if (showPlate) {
      camRef.current = {
        yaw: -0.78,
        pitch: 0.56,
        dist: Math.max(plateSize[0], plateSize[1]) * 1.55,
        target: [plateSize[0] / 2, plateSize[1] / 2, 10],
      }
    }
    framedRef.current = true
    renderScene()
  }, [plateSize, props.parts, renderScene, showPlate])

  // Init WebGL context once
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const gl = canvas.getContext('webgl', { antialias: true, alpha: false })
    if (!gl) {
      setWebglError('当前环境不支持 WebGL 3D 预览')
      return
    }
    try {
      const prog = buildProgram(gl)
      glRef.current = {
        gl,
        prog,
        aPos: gl.getAttribLocation(prog, 'aPos'),
        aNormal: gl.getAttribLocation(prog, 'aNormal'),
        uMVP: gl.getUniformLocation(prog, 'uMVP'),
        uColor: gl.getUniformLocation(prog, 'uColor'),
        uUnlit: gl.getUniformLocation(prog, 'uUnlit'),
        meshes: [],
      }
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : String(err))
    }
    return () => {
      const ctx = glRef.current
      if (!ctx) return
      ctx.meshes.forEach((m) => {
        ctx.gl.deleteBuffer(m.posBuf)
        ctx.gl.deleteBuffer(m.normBuf)
      })
      ctx.gl.deleteProgram(ctx.prog)
      glRef.current = null
    }
  }, [])

  // Upload mesh buffers when parts change
  useEffect(() => {
    const ctx = glRef.current
    if (!ctx) return
    const { gl } = ctx
    ctx.meshes.forEach((m) => {
      gl.deleteBuffer(m.posBuf)
      gl.deleteBuffer(m.normBuf)
    })
    ctx.meshes = props.parts.map((part) => {
      const expanded = expandFlatTriangles(part)
      const posBuf = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf)
      gl.bufferData(gl.ARRAY_BUFFER, expanded.positions, gl.STATIC_DRAW)
      const normBuf = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf)
      gl.bufferData(gl.ARRAY_BUFFER, expanded.normals, gl.STATIC_DRAW)
      return { id: part.id, name: part.name, posBuf, normBuf, count: expanded.count }
    })
    if (!framedRef.current && props.parts.length > 0) {
      lastViewKeyRef.current = props.viewKey
      frameCamera('iso')
      return
    }
    if (lastViewKeyRef.current !== props.viewKey && props.parts.length > 0) {
      lastViewKeyRef.current = props.viewKey
      frameCamera('iso')
      return
    }
    const bbox = combinedBBox(props.parts)
    if (bbox && lastBoundsRef.current) {
      const cx = (bbox[0] + bbox[3]) / 2
      const cy = (bbox[1] + bbox[4]) / 2
      const cz = (bbox[2] + bbox[5]) / 2
      const size = Math.max(bbox[3] - bbox[0], bbox[4] - bbox[1], bbox[5] - bbox[2], 40)
      const prev = lastBoundsRef.current
      const shifted = Math.hypot(cx - prev.cx, cy - prev.cy, cz - prev.cz)
      const scaled = Math.abs(size - prev.size) / Math.max(prev.size, 1)
      if (shifted > 25 || scaled > 0.25) {
        frameCamera('iso', true)
        return
      }
    }
    renderScene()
  }, [frameCamera, props.parts, props.viewKey, renderScene])

  // Redraw when selection/plate toggles
  useEffect(() => {
    renderScene()
  }, [renderScene, props.selectedId, props.selectedName, showPlate])

  // Resize observer
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => renderScene())
    ro.observe(el)
    return () => ro.disconnect()
  }, [renderScene])

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      mode: event.button === 2 || event.shiftKey ? 'pan' : 'orbit',
      x: event.clientX,
      y: event.clientY,
    }
  }

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    drag.x = event.clientX
    drag.y = event.clientY
    const cam = camRef.current
    if (drag.mode === 'orbit') {
      cam.yaw -= dx * 0.008
      cam.pitch = Math.max(-1.45, Math.min(1.52, cam.pitch + dy * 0.008))
    } else {
      const scale = cam.dist * 0.0014
      const rightX = -Math.sin(cam.yaw)
      const rightY = Math.cos(cam.yaw)
      const sp = Math.sin(cam.pitch)
      const cp = Math.cos(cam.pitch)
      const upX = -sp * Math.cos(cam.yaw)
      const upY = -sp * Math.sin(cam.yaw)
      const upZ = cp
      cam.target = [
        cam.target[0] - (dx * rightX - dy * upX) * scale,
        cam.target[1] - (dx * rightY - dy * upY) * scale,
        cam.target[2] - (-dy * upZ) * scale,
      ]
    }
    renderScene()
  }

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    dragRef.current = null
  }

  const onWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    event.preventDefault()
    const cam = camRef.current
    const factor = event.deltaY > 0 ? 1.12 : 0.89
    cam.dist = Math.max(25, Math.min(1800, cam.dist * factor))
    renderScene()
  }

  const bboxText = displayBBox
    ? `${(displayBBox[3] - displayBBox[0]).toFixed(1)} × ${(displayBBox[4] - displayBBox[1]).toFixed(1)} × ${(displayBBox[5] - displayBBox[2]).toFixed(1)} mm`
    : ''

  return (
    <div
      ref={containerRef}
      className={cn('relative flex h-full min-h-[200px] w-full flex-col overflow-hidden rounded-xl border border-line bg-[#0e1116]', props.className)}
    >
      {webglError ? (
        <div className="flex flex-1 items-center justify-center px-4 text-center text-[12px] text-warn">{webglError}</div>
      ) : (
        <canvas
          ref={canvasRef}
          className="h-full w-full cursor-grab touch-none active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
          onContextMenu={(e) => e.preventDefault()}
        />
      )}

      {/* Top overlay: view buttons + caller actions */}
      <div className="pointer-events-none absolute inset-x-2.5 top-2.5 flex items-start justify-between gap-2">
        <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-line/80 bg-panel/85 p-0.5 backdrop-blur-sm">
          {([
            ['iso', '等轴'],
            ['top', '顶视'],
            ['front', '前视'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => frameCamera(key)}
              className="rounded-md px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-panel-hi hover:text-ink"
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            title="重置视角"
            onClick={() => frameCamera('iso')}
            className="rounded-md p-1 text-muted transition-colors hover:bg-panel-hi hover:text-ink"
          >
            <RotateCcw className="size-3.5" />
          </button>
        </div>
        {props.actions && (
          <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5">
            {props.actions}
          </div>
        )}
      </div>

      {/* Empty / error overlay */}
      {!props.loading && props.diffs && props.diffs.length > 0 && (
        <div className="pointer-events-none absolute inset-x-2.5 bottom-9 flex flex-wrap gap-1">
          {props.diffs.slice(0, 4).map((label) => (
            <span
              key={label}
              className="rounded border border-accent/45 bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent-hi backdrop-blur-sm tnum"
            >
              {label}
            </span>
          ))}
        </div>
      )}
      {!props.loading && props.errorText && (
        <div className="pointer-events-none absolute inset-x-3 bottom-9 rounded-lg border border-bad/40 bg-bad/15 px-3 py-1.5 text-[12px] text-bad backdrop-blur-sm">
          {props.errorText}
        </div>
      )}
      {!props.loading && !props.errorText && props.parts.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6 text-center text-[12px] text-faint">
          {props.emptyText || '暂无可预览的网格'}
        </div>
      )}

      {/* Bottom HUD */}
      <div className="pointer-events-none absolute inset-x-2.5 bottom-2 flex items-center justify-between gap-2 text-[11px] text-muted">
        <div className="flex items-center gap-2 rounded-md border border-line/70 bg-panel/80 px-2 py-0.5 backdrop-blur-sm tnum">
          {activePart && <span className="max-w-[10rem] truncate font-medium text-accent-hi">{activePart.name}</span>}
          {bboxText && <span>{bboxText}</span>}
          {totalTriangles > 0 && <span className="text-faint">{totalTriangles.toLocaleString()} 面</span>}
        </div>
        {(props.loading || props.statusText) && (
          <div className="rounded-md border border-line/70 bg-panel/80 px-2 py-0.5 text-ink backdrop-blur-sm tnum">
            {props.loading ? '预览计算中...' : props.statusText}
          </div>
        )}
      </div>
    </div>
  )
}
