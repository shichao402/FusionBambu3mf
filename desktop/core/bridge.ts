export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:17890'

export type FusionDocumentInfo = {
  id: string
  name: string
  projectName: string
  projectId: string
  folderName: string
  versionNumber: number | null
  isActive: boolean
  isSaved: boolean
  isModified: boolean
  hasDesign: boolean
  hasExternalRefs: boolean
}

export type Health = {
  ok: boolean
  version: string
  documentId?: string
  documentName: string
  hasDesign: boolean
  activeDocument?: FusionDocumentInfo | null
  openDocuments?: FusionDocumentInfo[]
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

export type OpenDocumentRequest = {
  documentId?: string
  documentName?: string
  projectName?: string
  f3dPath?: string
}

export type OpenDocumentResponse = {
  ok: boolean
  action: 'activated' | 'opened' | 'imported_f3d'
  document: FusionDocumentInfo
}

export type CloseDocumentRequest = {
  documentId?: string
  forceDiscard?: boolean
}

export type CloseDocumentResponse = {
  ok: boolean
  closed: boolean
  alreadyClosed?: boolean
  documentName?: string
}

export type ExportF3dResponse = {
  ok: boolean
  path: string
  documentId: string
  versionNumber: number | null
}

export type BridgeHttpError = Error & {
  status?: number
  code?: string
  payload?: Record<string, unknown>
}

export interface BridgeClient {
  getHealth(): Promise<Health>
  getParameters(documentId?: string): Promise<{ parameters: ParameterInfo[]; allParameters?: (ParameterInfo & { isFavorite?: boolean })[] }>
  getStructure(documentId?: string): Promise<StructureResponse>
  applyParameters(parameters: Record<string, string>, backup: boolean, expectedDocumentId?: string): Promise<{ ok: boolean }>
  restoreParameters(expectedDocumentId?: string): Promise<{ ok: boolean }>
  exportMesh(directory?: string, expectedDocumentId?: string): Promise<{ path: string }>
  exportF3d(path: string, expectedDocumentId?: string): Promise<ExportF3dResponse>
  previewMesh(parameters?: Record<string, string>, restore?: boolean, expectedDocumentId?: string): Promise<PreviewMeshResponse>
  setAttributes(path: string, attributes: Record<string, string>, expectedDocumentId?: string): Promise<SetAttributesResponse>
  openDocument(req: OpenDocumentRequest): Promise<OpenDocumentResponse>
  closeDocument(req?: CloseDocumentRequest): Promise<CloseDocumentResponse>
}

function docQuery(documentId?: string): string {
  return documentId ? `?documentId=${encodeURIComponent(documentId)}` : ''
}

export function createHttpBridge(baseUrl: string = DEFAULT_BRIDGE_URL): BridgeClient {
  const base = baseUrl.replace(/\/+$/, '')

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const payload = await response.json() as { error?: string; code?: string } & T
    if (!response.ok) {
      const err = new Error(payload.error || response.statusText) as BridgeHttpError
      err.status = response.status
      if (typeof payload.code === 'string') err.code = payload.code
      err.payload = payload as unknown as Record<string, unknown>
      throw err
    }
    return payload
  }

  return {
    getHealth: () => request<Health>('GET', '/health'),
    getParameters: (documentId) => request<{ parameters: ParameterInfo[]; allParameters?: (ParameterInfo & { isFavorite?: boolean })[] }>('GET', `/parameters${docQuery(documentId)}`),
    getStructure: (documentId) => request<StructureResponse>('GET', `/structure${docQuery(documentId)}`),
    applyParameters: (parameters, backup, expectedDocumentId) => request<{ ok: boolean }>('POST', '/parameters/apply', {
      parameters,
      backup,
      ...(expectedDocumentId ? { expectedDocumentId } : {}),
    }),
    restoreParameters: (expectedDocumentId) => request<{ ok: boolean }>('POST', '/parameters/restore', expectedDocumentId ? { expectedDocumentId } : {}),
    exportMesh: (directory, expectedDocumentId) => request<{ path: string }>('POST', '/export/mesh3mf', {
      ...(directory ? { directory } : {}),
      ...(expectedDocumentId ? { expectedDocumentId } : {}),
    }),
    exportF3d: (path, expectedDocumentId) => request<ExportF3dResponse>('POST', '/export/f3d', {
      path,
      ...(expectedDocumentId ? { expectedDocumentId } : {}),
    }),
    previewMesh: (parameters, restore = true, expectedDocumentId) => request<PreviewMeshResponse>('POST', '/preview/mesh', {
      parameters: parameters || {},
      restore,
      ...(expectedDocumentId ? { expectedDocumentId } : {}),
    }),
    setAttributes: (path, attributes, expectedDocumentId) => request<SetAttributesResponse>('POST', '/attributes/set', {
      path,
      attributes,
      ...(expectedDocumentId ? { expectedDocumentId } : {}),
    }),
    openDocument: (req) => request<OpenDocumentResponse>('POST', '/document/open', req),
    closeDocument: (req) => request<CloseDocumentResponse>('POST', '/document/close', req || {}),
  }
}

const defaultBridge = createHttpBridge()

export const getHealth = () => defaultBridge.getHealth()
export const getParameters = (documentId?: string) => defaultBridge.getParameters(documentId)
export const getStructure = (documentId?: string) => defaultBridge.getStructure(documentId)
export const applyParameters = (parameters: Record<string, string>, backup: boolean, expectedDocumentId?: string) => defaultBridge.applyParameters(parameters, backup, expectedDocumentId)
export const restoreParameters = (expectedDocumentId?: string) => defaultBridge.restoreParameters(expectedDocumentId)
export const exportMesh = (directory?: string, expectedDocumentId?: string) => defaultBridge.exportMesh(directory, expectedDocumentId)
export const exportF3d = (path: string, expectedDocumentId?: string) => defaultBridge.exportF3d(path, expectedDocumentId)
export const previewMesh = (parameters?: Record<string, string>, restore = true, expectedDocumentId?: string) => defaultBridge.previewMesh(parameters, restore, expectedDocumentId)
export const setAttributes = (path: string, attributes: Record<string, string>, expectedDocumentId?: string) => defaultBridge.setAttributes(path, attributes, expectedDocumentId)
export const openDocument = (req: OpenDocumentRequest) => defaultBridge.openDocument(req)
export const closeDocument = (req?: CloseDocumentRequest) => defaultBridge.closeDocument(req)
