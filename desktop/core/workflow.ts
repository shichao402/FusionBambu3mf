import {
  applyIntentsByMember,
  applyPartIntent,
  diffPartIntent,
  intentPayloadFromPart,
  type IntentDiffItem,
  type PrintIntentMap,
} from '../threemf/intent'
import {
  autoLayoutProject,
  detectLayoutStatus,
  type LayoutStatus,
} from '../threemf/layout'
import {
  createFromFusionMesh,
  DEFAULT_EXPORT_DIR,
  derivePackage,
  fusionMeshName,
  includeFusionMesh,
  listParts,
  membersFromAlignment,
  nestMembers,
  normalizeExportDir,
  paramsFingerprint,
  printChoice,
  readProject,
  relativeExportDir,
  removePart,
  resolveExportDir,
  toBytes,
  updatePart,
  type CachedParameterRecord,
  type MemberRecord,
  type PartRecord,
  type Project3mf,
  type SourceFusionRecord,
  type VariantExportRecord,
  type VariantRecord,
} from '../threemf/package'
import { isAbsolutePath, parentDir } from '../threemf/paths'
import type { PrintChoice } from '../threemf/presets'
import type { BridgeClient, FusionDocumentInfo, Health, ParameterInfo, StructureNode, StructureResponse } from './bridge'
import { fileStem, joinFilePath, safeFileName, type FileStore } from './fs'

export type BindingStatus = 'offline' | 'unbound' | 'active' | 'background' | 'closed'

export type FusionBindingState = {
  status: BindingStatus
  boundDoc: SourceFusionRecord | null
  openMatch: FusionDocumentInfo | null
  activeDoc: FusionDocumentInfo | null
  openDocuments: FusionDocumentInfo[]
  canOperateOnFusion: boolean
  isMismatch: boolean
}

export function resolveBindingState(project: Project3mf | null, health: Health | null): FusionBindingState {
  const openDocuments: FusionDocumentInfo[] = health?.openDocuments
    ? health.openDocuments
    : health?.activeDocument
      ? [health.activeDocument]
      : health?.hasDesign
        ? [{
          id: health.documentId || '',
          name: health.documentName || '',
          projectName: '',
          projectId: '',
          folderName: '',
          versionNumber: null,
          isActive: true,
          isSaved: Boolean(health.documentId),
          isModified: false,
          hasDesign: true,
          hasExternalRefs: false,
        }]
        : []
  const activeDoc = health?.activeDocument ?? openDocuments.find((doc) => doc.isActive) ?? null
  const boundDoc = project?.sourceFusion?.documentId ? project.sourceFusion : null

  if (!health) {
    return { status: 'offline', boundDoc, openMatch: null, activeDoc: null, openDocuments: [], canOperateOnFusion: false, isMismatch: false }
  }
  if (!boundDoc) {
    return { status: 'unbound', boundDoc: null, openMatch: activeDoc, activeDoc, openDocuments, canOperateOnFusion: Boolean(activeDoc?.hasDesign ?? health.hasDesign), isMismatch: false }
  }
  const openMatch = openDocuments.find((doc) => doc.id === boundDoc.documentId) || null
  if (!openMatch) {
    return {
      status: 'closed',
      boundDoc,
      openMatch: null,
      activeDoc,
      openDocuments,
      canOperateOnFusion: false,
      isMismatch: Boolean(activeDoc && activeDoc.id !== boundDoc.documentId),
    }
  }
  const isActive = openMatch.isActive || activeDoc?.id === openMatch.id
  return {
    status: isActive ? 'active' : 'background',
    boundDoc,
    openMatch,
    activeDoc,
    openDocuments,
    canOperateOnFusion: openMatch.hasDesign,
    isMismatch: false,
  }
}

export function bindProjectToDocument(project: Project3mf, doc: FusionDocumentInfo): SourceFusionRecord {
  const prev = project.sourceFusion
  const sameDoc = prev?.documentId === doc.id
  const next: SourceFusionRecord = {
    documentId: doc.id,
    documentName: doc.name,
    ...(doc.projectName ? { projectName: doc.projectName } : {}),
    ...(doc.folderName ? { folderName: doc.folderName } : {}),
    ...(sameDoc && prev?.f3dFile ? { f3dFile: prev.f3dFile } : {}),
    ...(sameDoc && prev?.lastBackedUpVersion !== undefined ? { lastBackedUpVersion: prev.lastBackedUpVersion } : {}),
    ...(sameDoc && prev?.lastBackedUpAt ? { lastBackedUpAt: prev.lastBackedUpAt } : {}),
  }
  project.sourceFusion = next
  return next
}

export function syncParameterSchema(project: Project3mf, params: ParameterInfo[]): boolean {
  const next: CachedParameterRecord[] = params.map((p) => ({
    name: p.name,
    expression: p.expression,
    comment: p.comment || '',
    unit: p.unit || '',
  }))
  const prevJson = JSON.stringify(project.parameterSchema || [])
  const nextJson = JSON.stringify(next)
  if (prevJson === nextJson) return false
  project.parameterSchema = next
  return true
}

export function defaultF3dFileName(sourcePath: string, project?: Project3mf | null): string {
  const existing = project?.sourceFusion?.f3dFile?.trim()
  if (existing) return existing
  return `${fileStem(sourcePath).replace(/[<>:"/\\|?*]/g, '_') || 'model'}.f3d`
}

export function f3dBackupPath(sourcePath: string, project?: Project3mf | null): string {
  const dir = parentDir(sourcePath)
  const fileName = defaultF3dFileName(sourcePath, project)
  return joinFilePath(dir, fileName)
}

export function isVariantExportFresh(
  project: Project3mf,
  label: string,
  params: Record<string, string> | null,
  schema: CachedParameterRecord[],
  currentFusionVersion: number | null,
): { fresh: boolean; fileName: string; record: VariantExportRecord | null } {
  const record = project.variantExports?.[label] || null
  const fileName = record?.fileName || ''
  if (!record) return { fresh: false, fileName, record: null }
  const expectedHash = paramsFingerprint(params, schema)
  if (record.paramsHash !== expectedHash) return { fresh: false, fileName, record }
  if (currentFusionVersion !== null && record.fusionVersion !== null && record.fusionVersion !== currentFusionVersion) {
    return { fresh: false, fileName, record }
  }
  return { fresh: true, fileName, record }
}

export async function backupProjectF3d(
  bridge: BridgeClient,
  project: Project3mf,
  sourcePath: string,
  options?: { force?: boolean; currentVersion?: number | null },
): Promise<{ ok: boolean; skipped: boolean; path: string; versionNumber: number | null }> {
  const targetPath = f3dBackupPath(sourcePath, project)
  const currentVersion = options?.currentVersion ?? null
  if (
    !options?.force
    && currentVersion !== null
    && project.sourceFusion?.lastBackedUpVersion === currentVersion
  ) {
    return { ok: true, skipped: true, path: targetPath, versionNumber: currentVersion }
  }
  const expectedDocumentId = project.sourceFusion?.documentId || undefined
  const res = await bridge.exportF3d(targetPath, expectedDocumentId)
  const fileName = defaultF3dFileName(sourcePath, project)
  const nowIso = new Date().toISOString()
  project.sourceFusion = {
    documentId: res.documentId || project.sourceFusion?.documentId || '',
    documentName: project.sourceFusion?.documentName || fileStem(sourcePath),
    ...(project.sourceFusion?.projectName ? { projectName: project.sourceFusion.projectName } : {}),
    ...(project.sourceFusion?.folderName ? { folderName: project.sourceFusion.folderName } : {}),
    f3dFile: fileName,
    lastBackedUpVersion: res.versionNumber,
    lastBackedUpAt: nowIso,
  }
  return { ok: res.ok, skipped: false, path: res.path, versionNumber: res.versionNumber }
}

export type AlignRow = {
  key: string
  status: '已对齐' | '仅 Fusion 有' | '仅工程有'
  label: string
  meshName: string
  path?: string
  partId?: string
}

export type PartTreeNode = {
  key: string
  title: string
  children?: { key: string; title: string }[]
}

export type ExportJobResult = {
  label: string
  fileName: string
  outputPath: string
  ok: boolean
  omitted: string[]
  error?: string
}

export type ExportBatchOptions = {
  original?: boolean
  variantNames?: string[]
  hasParameters?: boolean
  documentName?: string
  expectedDocumentId?: string
  fusionVersion?: number | null
  parameterSchema?: CachedParameterRecord[]
  autoLayout?: boolean
  onProgress?: (message: string) => void
  shouldCancel?: () => boolean
  onWarning?: (message: string) => void
  onError?: (label: string, error: Error) => void
}

export type ExportBatchResult = {
  exportDir: string
  jobs: ExportJobResult[]
  failed: number
  cancelled: boolean
}

export type ProjectPartSummary = {
  id: string
  objectId: string
  objectName: string
  name: string
  subtype: string
  metadata: Record<string, string>
  fusionPath: string | null
  fusionIntent: PrintIntentMap | null
  intentDiff: IntentDiffItem[]
}

export type ProjectSummary = {
  sourcePath: string
  exportDir: string
  resolvedExportDir: string
  print: PrintChoice
  layoutStatus: LayoutStatus
  sourceFusion: SourceFusionRecord | null
  parameterSchema: CachedParameterRecord[]
  parts: ProjectPartSummary[]
  alignment: AlignRow[]
  variants: VariantRecord[]
  designIntent: PrintIntentMap
}

export function flattenStructure(nodes: StructureNode[]): StructureNode[] {
  return nodes.flatMap((node) => [node, ...flattenStructure(node.children)])
}

export function alignLeaves(nodes: StructureNode[]): StructureNode[] {
  const bodies = flattenStructure(nodes).filter((node) => node.kind === 'body')
  return bodies.length ? bodies : flattenStructure(nodes).filter((node) => node.kind === 'component')
}

export function alignKeys(node: StructureNode): string[] {
  const last = node.path.split('/').pop() || node.name
  return [...new Set([last, last.replace(/:\d+$/, ''), node.name, node.componentName].filter((item): item is string => Boolean(item)))]
}

export function buildIntentByPath(structure: StructureNode[]): Map<string, PrintIntentMap> {
  const map = new Map<string, PrintIntentMap>()
  alignLeaves(structure).forEach((node) => {
    if (node.printIntent && Object.keys(node.printIntent).length > 0) {
      map.set(node.path, node.printIntent)
    }
  })
  return map
}

export function computeAlignment(project: Project3mf | null, structure: StructureNode[]): AlignRow[] {
  const parts = project ? listParts(project) : []
  const leaves = alignLeaves(structure)
  const used = new Set<string>()
  const rows: AlignRow[] = []
  const explicit = project?.members
  leaves.forEach((node) => {
    const keys = alignKeys(node)
    const meshName = fusionMeshName(node.path)
    const member = explicit?.find((item) => item.path === node.path)
    const part = explicit
      ? (member ? parts.find((row) => row.part.metadata.name === member.name) : undefined)
      : parts.find((row) => keys.includes(row.part.metadata.name || ''))
    if (part && (!explicit || member)) {
      used.add(part.part.id)
      rows.push({
        key: `both-${node.path}`,
        status: '已对齐',
        label: node.path,
        path: node.path,
        meshName: part.part.metadata.name || meshName,
        partId: part.part.id,
      })
    } else {
      rows.push({
        key: `fusion-${node.path}`,
        status: '仅 Fusion 有',
        label: node.path,
        path: node.path,
        meshName,
      })
    }
  })
  parts.forEach((row) => {
    if (used.has(row.part.id)) return
    rows.push({
      key: `3mf-${row.part.id}`,
      status: '仅工程有',
      label: row.part.metadata.name || row.part.id,
      meshName: row.part.metadata.name || '',
      partId: row.part.id,
    })
  })
  return rows
}

export function buildPartTree(project: Project3mf | null, formatSubtype: (subtype: string) => string): PartTreeNode[] {
  if (!project) return []
  return project.objects.map((objectNode) => {
    const lone = objectNode.parts.length === 1 && (objectNode.parts[0].metadata.name || '') === (objectNode.metadata.name || '')
    if (lone) {
      const part = objectNode.parts[0]
      return { key: part.id, title: `${part.metadata.name || part.id} · ${formatSubtype(part.subtype)}` }
    }
    return {
      key: `object-${objectNode.id}`,
      title: `对象 ${objectNode.metadata.name || objectNode.id}`,
      children: objectNode.parts.map((part) => ({
        key: part.id,
        title: `${part.metadata.name || part.id} · ${formatSubtype(part.subtype)}`,
      })),
    }
  })
}

export function recordedMembers(project: Project3mf, structure: StructureNode[]): MemberRecord[] {
  if (project.members) return project.members.map((item) => ({ ...item }))
  return membersFromAlignment(
    alignLeaves(structure).map((node) => ({ path: node.path, keys: alignKeys(node) })),
    listParts(project).map((row) => row.part.metadata.name || ''),
  )
}

export function applyHierarchy(project: Project3mf, structure: StructureNode[]): boolean {
  const previous = project.members
  if (!project.members && structure.length) {
    project.members = membersFromAlignment(
      alignLeaves(structure).map((node) => ({ path: node.path, keys: alignKeys(node) })),
      listParts(project).map((row) => row.part.metadata.name || ''),
    )
  }
  const changed = nestMembers(project)
  if (!changed && !previous) project.members = previous
  return changed
}

export async function openProject(
  fs: FileStore,
  sourcePath: string,
  structure: StructureNode[] = [],
): Promise<{ project: Project3mf; changed: boolean }> {
  const project = readProject(await fs.readBytes(sourcePath))
  const changed = applyHierarchy(project, structure)
  return { project, changed }
}

export async function saveProject(
  fs: FileStore,
  targetPath: string,
  project: Project3mf,
  structure: StructureNode[] = [],
): Promise<void> {
  const bak = `${targetPath}.bak`
  try {
    await fs.writeBytes(bak, await fs.readBytes(targetPath))
  } catch {
    // 新文件还没有可备份的内容。
  }
  applyHierarchy(project, structure)
  await fs.writeBytes(targetPath, toBytes(project))
}

export type BindCandidate = {
  doc: FusionDocumentInfo
  alignedParts: number
  totalParts: number
  exactName: boolean
  safeAutoBind: boolean
}

export function evaluateBindCandidates(
  project: Project3mf,
  sourcePath: string,
  openDocuments: FusionDocumentInfo[],
  structuresByDocId: Record<string, StructureNode[]>,
): BindCandidate[] {
  const totalParts = listParts(project).length
  const stem = fileStem(sourcePath).trim().toLowerCase()
  const savedDesigns = openDocuments.filter((doc) => Boolean(doc.id && doc.hasDesign))
  if (!savedDesigns.length) return []

  const candidates: BindCandidate[] = savedDesigns.map((doc) => {
    const nodes = structuresByDocId[doc.id] || []
    const alignedParts = nodes.length
      ? computeAlignment(project, nodes).filter((row) => row.status === '已对齐').length
      : 0
    const exactName = doc.name.trim().toLowerCase() === stem
    return {
      doc,
      alignedParts,
      totalParts,
      exactName,
      safeAutoBind: false,
    }
  })

  candidates.sort((a, b) => {
    if (b.alignedParts !== a.alignedParts) return b.alignedParts - a.alignedParts
    if (Number(b.exactName) !== Number(a.exactName)) return Number(b.exactName) - Number(a.exactName)
    return Number(b.doc.isActive) - Number(a.doc.isActive)
  })

  const top = candidates[0]
  const second = candidates[1]
  const hasAnyStructure = savedDesigns.some((doc) => (structuresByDocId[doc.id] || []).length > 0)
  const otherExactName = candidates.slice(1).some((item) => item.exactName)

  if (totalParts > 0 && hasAnyStructure) {
    const strictlyBetter = !second || top.alignedParts > second.alignedParts
    if (top.alignedParts > 0 && top.alignedParts * 2 >= totalParts && strictlyBetter && !otherExactName) {
      top.safeAutoBind = true
    }
  } else {
    const exactMatches = candidates.filter((item) => item.exactName)
    if (exactMatches.length === 1) {
      exactMatches[0].safeAutoBind = true
    }
  }

  return candidates
}

export async function createProjectFromModel(
  fs: FileStore,
  bridge: BridgeClient,
  targetPath: string,
  existingStructure?: StructureNode[],
  options?: { autoLayout?: boolean; documentId?: string },
): Promise<{ project: Project3mf; targetPath: string; seededCount: number; partCount: number }> {
  const health = await bridge.getHealth()
  const requestedId = options?.documentId?.trim() || ''
  const targetDoc = requestedId
    ? (health.openDocuments?.find((doc) => doc.id === requestedId)
      || (health.activeDocument?.id === requestedId ? health.activeDocument : null))
    : (health.activeDocument || null)
  if (!targetDoc && !health.hasDesign) {
    throw new Error('先连接 Fusion 并打开设计')
  }
  if (targetDoc && !targetDoc.hasDesign) {
    throw new Error('目标文档不包含设计工作空间')
  }
  const targetDocId = requestedId || targetDoc?.id || health.documentId || undefined
  const targetDocName = targetDoc?.name || health.documentName || '未命名'
  const structure = existingStructure && existingStructure.length
    ? existingStructure
    : (await bridge.getStructure(targetDocId)).nodes
  let parameterSchema: CachedParameterRecord[] = []
  try {
    const paramsRes = await bridge.getParameters(targetDocId)
    parameterSchema = paramsRes.parameters.map((p) => ({
      name: p.name,
      expression: p.expression,
      comment: p.comment || '',
      unit: p.unit || '',
    }))
  } catch {
    parameterSchema = []
  }
  const exported = await bridge.exportMesh(undefined, targetDocId)
  const created = createFromFusionMesh(await fs.readBytes(exported.path), targetDocName)
  if (targetDoc?.id) {
    bindProjectToDocument(created, targetDoc)
  } else if (targetDocId) {
    created.sourceFusion = { documentId: targetDocId, documentName: targetDocName }
  }
  if (parameterSchema.length > 0) {
    created.parameterSchema = parameterSchema
  }
  created.members = membersFromAlignment(
    alignLeaves(structure).map((node) => ({ path: node.path, keys: alignKeys(node) })),
    listParts(created).map((row) => row.part.metadata.name || ''),
  )
  const seededCount = applyIntentsByMember(created, buildIntentByPath(structure))
  nestMembers(created)
  if (options?.autoLayout !== false) {
    autoLayoutProject(created, { force: true })
  }
  await saveProject(fs, targetPath, created, structure)
  return {
    project: created,
    targetPath,
    seededCount,
    partCount: listParts(created).length,
  }
}

export function resolvePartByIdOrName(
  project: Project3mf,
  idOrName: string,
): { objectId: string; objectName: string; part: PartRecord } | undefined {
  const parts = listParts(project)
  const byId = parts.find((row) => row.part.id === idOrName)
  if (byId) return byId
  const byName = parts.filter((row) => (row.part.metadata.name || '') === idOrName)
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) {
    throw new Error(`零件名「${idOrName}」不唯一，请改用 partId`)
  }
  return undefined
}

export async function includeFusionNode(
  fs: FileStore,
  bridge: BridgeClient,
  project: Project3mf,
  structure: StructureNode[],
  path: string,
  meshName?: string,
): Promise<{ project: Project3mf; meshName: string; intentApplied: boolean }> {
  const resolvedName = meshName || fusionMeshName(path)
  const base = recordedMembers(project, structure).filter((item) => item.path !== path)
  const existing = listParts(project).find((row) => row.part.metadata.name === resolvedName)
  let intentApplied = false
  const expectedDocumentId = project.sourceFusion?.documentId || undefined
  if (!existing) {
    const mesh = await bridge.exportMesh(undefined, expectedDocumentId)
    includeFusionMesh(project, await fs.readBytes(mesh.path), resolvedName)
    const added = listParts(project).find((row) => row.part.metadata.name === resolvedName)
    if (added) {
      intentApplied = applyPartIntent(project, added.part.id, buildIntentByPath(structure).get(path))
    }
  }
  const latest = project.members ? project.members.filter((item) => item.path !== path) : base
  project.members = [...latest, { path, name: resolvedName }]
  nestMembers(project)
  return { project, meshName: resolvedName, intentApplied }
}

export function excludeFusionNode(
  project: Project3mf,
  structure: StructureNode[],
  path: string,
  partId?: string,
): Project3mf {
  const targetId = partId || computeAlignment(project, structure).find((row) => row.path === path)?.partId
  project.members = recordedMembers(project, structure).filter((item) => item.path !== path)
  if (targetId) removePart(project, targetId)
  return project
}

export function deleteProjectPart(project: Project3mf, partId: string): Project3mf {
  const name = listParts(project).find((row) => row.part.id === partId)?.part.metadata.name
  removePart(project, partId)
  if (project.members && name) {
    project.members = project.members.filter((item) => item.name !== name)
  }
  return project
}

export function patchProjectPart(
  project: Project3mf,
  partId: string,
  patch: { metadata?: Record<string, string>; subtype?: string },
): Project3mf {
  const metadata = patch.metadata || {}
  const removeKeys = Object.keys(metadata).filter((key) => metadata[key] === '')
  updatePart(project, partId, {
    metadata: Object.keys(metadata).length ? metadata : undefined,
    subtype: patch.subtype,
    removeKeys,
  })
  return project
}

export function adoptPartIntent(
  project: Project3mf,
  partId: string,
  intent: PrintIntentMap | undefined,
): boolean {
  return applyPartIntent(project, partId, intent)
}

export async function writeBackPartIntent(
  bridge: BridgeClient,
  part: PartRecord,
  fusionPath: string,
  extras?: { material_hint?: string; print_note?: string },
  expectedDocumentId?: string,
): Promise<StructureResponse> {
  await bridge.setAttributes(fusionPath, intentPayloadFromPart(part, extras), expectedDocumentId)
  return bridge.getStructure(expectedDocumentId)
}

export function setProjectExportDir(
  project: Project3mf,
  sourcePath: string,
  dir: string,
): { ok: true; exportDir: string; resolvedExportDir: string } | { ok: false; error: string } {
  const trimmed = dir.trim()
  if (!trimmed) return { ok: false, error: '导出目录不能为空' }
  const next = isAbsolutePath(trimmed)
    ? relativeExportDir(sourcePath, trimmed)
    : normalizeExportDir(trimmed)
  if (!next) {
    return { ok: false, error: '导出目录要和这份 3MF 在同一位置下，才能记成相对路径。' }
  }
  project.exportDir = next
  return {
    ok: true,
    exportDir: next,
    resolvedExportDir: resolveExportDir(sourcePath, next),
  }
}

export function summarizeProject(
  project: Project3mf,
  sourcePath: string,
  structure: StructureNode[] = [],
  designIntent: PrintIntentMap = {},
): ProjectSummary {
  const intentByPath = buildIntentByPath(structure)
  const alignment = computeAlignment(project, structure)
  const parts = listParts(project).map((row) => {
    const aligned = alignment.find((item) => item.status === '已对齐' && item.partId === row.part.id && item.path)
    const fusionPath = aligned?.path || null
    const fusionIntent = fusionPath ? (intentByPath.get(fusionPath) || null) : null
    return {
      id: row.part.id,
      objectId: row.objectId,
      objectName: row.objectName,
      name: row.part.metadata.name || row.part.id,
      subtype: row.part.subtype,
      metadata: { ...row.part.metadata },
      fusionPath,
      fusionIntent,
      intentDiff: diffPartIntent(row.part, fusionIntent || undefined),
    }
  })
  const exportDir = project.exportDir || DEFAULT_EXPORT_DIR
  return {
    sourcePath,
    exportDir,
    resolvedExportDir: resolveExportDir(sourcePath, exportDir),
    print: printChoice(project),
    layoutStatus: detectLayoutStatus(project),
    sourceFusion: project.sourceFusion ? { ...project.sourceFusion } : null,
    parameterSchema: project.parameterSchema ? project.parameterSchema.map((item) => ({ ...item })) : [],
    parts,
    alignment,
    variants: project.variants.map((variant) => ({ name: variant.name, parameters: { ...variant.parameters } })),
    designIntent: { ...designIntent },
  }
}

export async function exportProjectBatch(
  fs: FileStore,
  bridge: BridgeClient,
  recipe: Project3mf,
  sourcePath: string,
  options: ExportBatchOptions = {},
): Promise<ExportBatchResult> {
  const exportDir = resolveExportDir(sourcePath, recipe.exportDir || DEFAULT_EXPORT_DIR)
  const includeOriginal = options.original ?? true
  const hasParameters = options.hasParameters ?? true
  const variantFilter = options.variantNames
    ? new Set(options.variantNames)
    : null

  const jobsSpec: { label: string; fileName: string; parameters: Record<string, string> | null }[] = []
  if (includeOriginal) {
    jobsSpec.push({ label: '原始模型', fileName: safeFileName(fileStem(sourcePath)), parameters: null })
  }
  if (hasParameters) {
    recipe.variants
      .filter((variant) => (variantFilter ? variantFilter.has(variant.name) : true))
      .forEach((variant) => {
        jobsSpec.push({ label: variant.name, fileName: safeFileName(variant.name), parameters: variant.parameters })
      })
  }
  if (!jobsSpec.length) {
    throw new Error('没有要导出的文件')
  }

  let failed = 0
  let applied = false
  let cancelled = false
  const expectedDocumentId = options.expectedDocumentId || recipe.sourceFusion?.documentId || undefined
  const schemaForHash = options.parameterSchema || recipe.parameterSchema || []
  const fusionVersion = options.fusionVersion ?? null
  const results: ExportJobResult[] = []
  try {
    for (let index = 0; index < jobsSpec.length; index += 1) {
      if (options.shouldCancel?.()) {
        cancelled = true
        break
      }
      const job = jobsSpec[index]
      const outputPath = joinFilePath(exportDir, job.fileName)
      options.onProgress?.(job.parameters ? `${job.label}：套参数` : `${job.label}：导出网格`)
      try {
        if (job.parameters) {
          await bridge.applyParameters(job.parameters, !applied, expectedDocumentId)
          applied = true
          options.onProgress?.(`${job.label}：导出网格`)
        }
        const mesh = await bridge.exportMesh(undefined, expectedDocumentId)
        const derived = derivePackage(recipe, await fs.readBytes(mesh.path), options.documentName || fileStem(sourcePath))
        if (options.autoLayout !== false && detectLayoutStatus(recipe) !== 'manual') {
          autoLayoutProject(derived.project, { force: true })
        }
        if (derived.omitted.length) {
          options.onWarning?.(`${job.label}：这些零件这次网格里没有，已跳过：${derived.omitted.join('、')}`)
        }
        options.onProgress?.(`${job.label}：写入`)
        await fs.writeBytes(outputPath, toBytes(derived.project))
        recipe.variantExports = {
          ...(recipe.variantExports || {}),
          [job.label]: {
            fileName: job.fileName,
            paramsHash: paramsFingerprint(job.parameters, schemaForHash),
            fusionVersion,
            exportedAt: new Date().toISOString(),
          },
        }
        results.push({ label: job.label, fileName: job.fileName, outputPath, ok: true, omitted: derived.omitted })
      } catch (error) {
        failed += 1
        const err = error instanceof Error ? error : new Error(String(error))
        options.onError?.(job.label, err)
        results.push({ label: job.label, fileName: job.fileName, outputPath, ok: false, omitted: [], error: err.message })
      }
    }
  } finally {
    if (applied) {
      options.onProgress?.('恢复参数')
      try {
        await bridge.restoreParameters(expectedDocumentId)
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error))
        options.onError?.('恢复参数', err)
      }
    }
  }
  return { exportDir, jobs: results, failed, cancelled }
}
