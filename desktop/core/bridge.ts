export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:17890'

export type Health = {
  ok: boolean
  version: string
  documentName: string
  hasDesign: boolean
}

export type ParameterInfo = {
  name: string
  expression: string
  comment: string
  unit: string
}

export type StructureNode = {
  kind: 'component' | 'body'
  name: string
  componentName: string
  path: string
  printIntent?: Record<string, string>
  children: StructureNode[]
}

export type HiddenNode = {
  kind: 'component' | 'body'
  name: string
  componentName: string
  path: string
  reason: 'hidden' | 'suppressed'
}

export type StructureResponse = {
  nodes: StructureNode[]
  hiddenNodes?: HiddenNode[]
  designIntent?: Record<string, string>
}

export type SetAttributesResponse = {
  ok: boolean
  path: string
  attributes: Record<string, string>
}

export type PreviewMeshPart = {
  id: string
  name: string
  path: string
  vertexCount: number
  triangleCount: number
  bboxMm: [number, number, number, number, number, number]
  verticesB64: string
  indicesB64: string
}

export type PreviewMeshResponse = {
  ok: boolean
  elapsedMs: number
  parts: PreviewMeshPart[]
}

export interface BridgeClient {
  getHealth(): Promise<Health>
  getParameters(): Promise<{ parameters: ParameterInfo[]; allParameters?: (ParameterInfo & { isFavorite?: boolean })[] }>
  getStructure(): Promise<StructureResponse>
  applyParameters(parameters: Record<string, string>, backup: boolean): Promise<{ ok: boolean }>
  restoreParameters(): Promise<{ ok: boolean }>
  exportMesh(directory?: string): Promise<{ path: string }>
  previewMesh(parameters?: Record<string, string>, restore?: boolean): Promise<PreviewMeshResponse>
  setAttributes(path: string, attributes: Record<string, string>): Promise<SetAttributesResponse>
}

export function createHttpBridge(baseUrl: string = DEFAULT_BRIDGE_URL): BridgeClient {
  const base = baseUrl.replace(/\/+$/, '')

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const payload = await response.json() as { error?: string } & T
    if (!response.ok) throw new Error(payload.error || response.statusText)
    return payload
  }

  return {
    getHealth: () => request<Health>('GET', '/health'),
    getParameters: () => request<{ parameters: ParameterInfo[]; allParameters?: (ParameterInfo & { isFavorite?: boolean })[] }>('GET', '/parameters'),
    getStructure: () => request<StructureResponse>('GET', '/structure'),
    applyParameters: (parameters, backup) => request<{ ok: boolean }>('POST', '/parameters/apply', { parameters, backup }),
    restoreParameters: () => request<{ ok: boolean }>('POST', '/parameters/restore'),
    exportMesh: (directory) => request<{ path: string }>('POST', '/export/mesh3mf', directory ? { directory } : {}),
    previewMesh: (parameters, restore = true) => request<PreviewMeshResponse>('POST', '/preview/mesh', { parameters: parameters || {}, restore }),
    setAttributes: (path, attributes) => request<SetAttributesResponse>('POST', '/attributes/set', { path, attributes }),
  }
}

const defaultBridge = createHttpBridge()

export const getHealth = () => defaultBridge.getHealth()
export const getParameters = () => defaultBridge.getParameters()
export const getStructure = () => defaultBridge.getStructure()
export const applyParameters = (parameters: Record<string, string>, backup: boolean) => defaultBridge.applyParameters(parameters, backup)
export const restoreParameters = () => defaultBridge.restoreParameters()
export const exportMesh = (directory?: string) => defaultBridge.exportMesh(directory)
export const previewMesh = (parameters?: Record<string, string>, restore = true) => defaultBridge.previewMesh(parameters, restore)
export const setAttributes = (path: string, attributes: Record<string, string>) => defaultBridge.setAttributes(path, attributes)
