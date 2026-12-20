import { invoke } from '@tauri-apps/api/core'
import { ExternalLink, FilePlus2, FolderOpen, Play } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  closeDocument,
  createHttpBridge,
  getHealth,
  getParameters,
  getStructure,
  openDocument,
  type BridgeHttpError,
  type FusionDocumentInfo,
  type Health,
  type HiddenNode,
  type ParameterInfo,
  type StructureNode,
} from '@/bridge'
import { tauriFileStore } from '@/tauriFs'
import { Button } from '@/components/ui/button'
import { Busy, ToastList } from '@/components/ui/feedback'
import { Sidebar } from '@/components/shell/sidebar'
import { TopBar } from '@/components/shell/top-bar'
import { subtypeLabel } from '@/bambuLabels'
import { cn } from '@/lib/cn'
import {
  findEntryByDocumentId,
  isPathInsideDir,
  loadLibrary,
  mergeWorkspaceEntries,
  removeLibraryEntry,
  saveLibrary,
  upsertLibraryEntry,
  type LibraryEntry,
  type ScannedWorkspaceProject,
} from '@/lib/project-library'
import {
  createSession,
  markSessionSaved,
  mutateSession,
  shouldFlushSession,
  type ProjectSession,
} from '@/lib/project-session'
import { VIEW_CRUMBS, type View } from '@/lib/views'
import { ExportPage } from '@/pages/export-page'
import { LinkPage } from '@/pages/link-page'
import { OverviewPage } from '@/pages/overview-page'
import { PartsPage } from '@/pages/parts-page'
import { VariantsPage } from '@/pages/variants-page'
import { fileStem, joinFilePath, safeFileName } from '../core/fs'
import {
  adoptPartIntent,
  backupProjectF3d,
  bindProjectToDocument,
  buildIntentByPath,
  buildPartTree,
  computeAlignment,
  createProjectFromModel,
  deleteProjectPart,
  evaluateBindCandidates,
  excludeFusionNode,
  exportProjectBatch,
  f3dBackupPath,
  includeFusionNode,
  isVariantExportFresh,
  openProject,
  patchProjectPart,
  resolveBindingState,
  saveProject,
  setProjectExportDir,
  syncParameterSchema,
  writeBackPartIntent,
  type BindCandidate,
  type ExportJobResult,
} from '../core/workflow'
import { diffPartIntent, type PrintIntentMap } from '../threemf/intent'
import { autoLayoutProject, detectLayoutStatus, plateSizeForPrinter } from '../threemf/layout'
import {
  DEFAULT_EXPORT_DIR,
  listParts,
  printChoice,
  readProjectMetaFast,
  resolveExportDir,
  setPrintChoice,
  type Project3mf,
} from '../threemf/package'
import { detectPlatform, parentDir, setPlatform } from '../threemf/paths'

type BridgeStatus = {
  sourceHash: string
  installedHash: string
  dest: string
  copied: boolean
  version: string
}

type Toast = { id: number; tone: 'good' | 'bad' | 'warn'; text: string }

const bridgeClient = createHttpBridge()

function inShell(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

function cloneProjectSnapshot(next: Project3mf): Project3mf {
  return {
    ...next,
    files: { ...next.files },
    members: next.members ? next.members.map((item) => ({ ...item })) : null,
    autoLayout: next.autoLayout
      ? { mode: next.autoLayout.mode, transforms: { ...next.autoLayout.transforms } }
      : null,
    sourceFusion: next.sourceFusion ? { ...next.sourceFusion } : null,
    parameterSchema: next.parameterSchema ? next.parameterSchema.map((item) => ({ ...item })) : undefined,
    variantExports: next.variantExports
      ? Object.fromEntries(Object.entries(next.variantExports).map(([k, v]) => [k, { ...v }]))
      : undefined,
    objects: next.objects.map((objectNode) => ({
      ...objectNode,
      parts: objectNode.parts.map((part) => ({ ...part, metadata: { ...part.metadata } })),
    })),
  }
}

export default function App() {
  const [health, setHealth] = useState<Health | null>(null)
  const [healthError, setHealthError] = useState('')
  const [bridge, setBridge] = useState<BridgeStatus | null>(null)
  const [liveParameters, setLiveParameters] = useState<ParameterInfo[]>([])
  const [structure, setStructure] = useState<StructureNode[]>([])
  const [hiddenNodes, setHiddenNodes] = useState<HiddenNode[]>([])
  const [designIntent, setDesignIntent] = useState<PrintIntentMap>({})
  const [savingIntent, setSavingIntent] = useState(false)
  const [workspaceDir, setWorkspaceDir] = useState('')
  const [sourcePath, setSourcePath] = useState('')
  const [project, setProject] = useState<Project3mf | null>(null)
  const [library, setLibrary] = useState<LibraryEntry[]>(() => loadLibrary())
  const [bindCandidates, setBindCandidates] = useState<BindCandidate[]>([])
  const [dismissedDiscoveryIds, setDismissedDiscoveryIds] = useState<string[]>([])
  const [selectedPartId, setSelectedPartId] = useState('')
  const [selectedVariants, setSelectedVariants] = useState<string[]>([])
  const [exportOriginal, setExportOriginal] = useState(true)
  const [autoLayoutOnExport, setAutoLayoutOnExport] = useState(true)
  const [autoOpenBambu, setAutoOpenBambu] = useState(true)
  const [autoBackupF3d, setAutoBackupF3d] = useState(true)
  const [backingUpF3d, setBackingUpF3d] = useState(false)
  const [busyDocAction, setBusyDocAction] = useState(false)
  const [switchingPath, setSwitchingPath] = useState('')
  const [syncingFusion, setSyncingFusion] = useState(false)
  const [creatingName, setCreatingName] = useState('')
  const [savingNow, setSavingNow] = useState(false)
  const [closeWarning, setCloseWarning] = useState('')
  const [f3dExists, setF3dExists] = useState(false)
  const [readyCachePaths, setReadyCachePaths] = useState<Record<string, string>>({})
  const [lastExportJobs, setLastExportJobs] = useState<ExportJobResult[]>([])
  const [progress, setProgress] = useState('')
  const [including, setIncluding] = useState('')
  const [justCopied, setJustCopied] = useState(false)
  const [view, setView] = useState<View>('overview')
  const [toasts, setToasts] = useState<Toast[]>([])
  const toastId = useRef(0)
  const cancelExport = useRef(false)
  const includingRef = useRef('')
  const sessionRef = useRef<ProjectSession | null>(null)
  const nextSessionIdRef = useRef(1)
  const switchSeqRef = useRef(0)
  const workspaceDirRef = useRef('')
  const structureRef = useRef<StructureNode[]>([])
  const lastHealthJsonRef = useRef('')
  const lastParamsJsonRef = useRef('')
  const lastStructureJsonRef = useRef('')
  const lastHiddenJsonRef = useRef('')
  const lastDesignIntentJsonRef = useRef('')
  const lastBindEvalKeyRef = useRef('')
  const saveTimer = useRef<number | null>(null)
  const saving = useRef<Promise<void> | null>(null)
  const flushRef = useRef<() => Promise<boolean>>(async () => true)
  const openPathRef = useRef<(path: string) => Promise<void>>(async () => undefined)
  structureRef.current = structure
  workspaceDirRef.current = workspaceDir

  const notify = useCallback((tone: Toast['tone'], text: string) => {
    const id = toastId.current + 1
    toastId.current = id
    setToasts((items) => [...items, { id, tone, text }])
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 4200)
  }, [])

  const recordInLibrary = useCallback((path: string, proj?: Project3mf | null) => {
    setLibrary((prev) => {
      const next = upsertLibraryEntry(prev, path, proj, { workspaceDir: workspaceDirRef.current || undefined })
      saveLibrary(next)
      return next
    })
  }, [])

  const removeFromLibrary = useCallback((path: string) => {
    setLibrary((prev) => {
      const next = removeLibraryEntry(prev, path)
      saveLibrary(next)
      return next
    })
  }, [])

  const refreshWorkspace = useCallback(async (dir?: string): Promise<LibraryEntry[]> => {
    if (!inShell()) return loadLibrary()
    const targetDir = dir ?? workspaceDirRef.current
    if (!targetDir) return loadLibrary()
    const scanned = await invoke<ScannedWorkspaceProject[]>('scan_workspace', { dir: targetDir }).catch(() => [])
    const existing = loadLibrary()
    let merged = mergeWorkspaceEntries(existing, scanned, targetDir)
    const hydrated = await Promise.all(merged.map(async (entry) => {
      if (!entry.inWorkspace || entry.documentId) return entry
      try {
        const bytes = await tauriFileStore.readBytes(entry.sourcePath)
        const meta = readProjectMetaFast(bytes)
        if (meta.sourceFusion?.documentId) {
          return {
            ...entry,
            documentId: meta.sourceFusion.documentId,
            documentName: meta.sourceFusion.documentName || entry.name,
            projectName: meta.sourceFusion.projectName,
          }
        }
      } catch {
        // Ignore unreadable 3mf during background scan
      }
      return entry
    }))
    merged = hydrated
    saveLibrary(merged)
    setLibrary(merged)
    return merged
  }, [])

  const clearLiveDesignData = useCallback(() => {
    if (lastParamsJsonRef.current !== '[]') {
      lastParamsJsonRef.current = '[]'
      setLiveParameters([])
    }
    if (lastStructureJsonRef.current !== '[]') {
      lastStructureJsonRef.current = '[]'
      setStructure([])
    }
    if (lastHiddenJsonRef.current !== '[]') {
      lastHiddenJsonRef.current = '[]'
      setHiddenNodes([])
    }
    if (lastDesignIntentJsonRef.current !== '{}') {
      lastDesignIntentJsonRef.current = '{}'
      setDesignIntent({})
    }
  }, [])

  const refreshBridge = useCallback(async () => {
    if (!inShell()) return
    const status = await invoke<BridgeStatus>('sync_bridge')
    setBridge(status)
    if (status.copied) setJustCopied(true)
  }, [])

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      void flushRef.current()
    }, 400)
  }, [])

  const remember = useCallback((next: Project3mf, path: string, dirty = false) => {
    const id = nextSessionIdRef.current + 1
    nextSessionIdRef.current = id
    sessionRef.current = createSession(id, path, next, dirty)
    setProject(next)
    setSourcePath(path)
    if (path) recordInLibrary(path, next)
    if (dirty) scheduleSave()
  }, [recordInLibrary, scheduleSave])

  const commitMutation = useCallback((expectedSessionId: number, next: Project3mf): boolean => {
    const updated = mutateSession(sessionRef.current, expectedSessionId, next)
    if (!updated) return false
    sessionRef.current = updated
    setProject(next)
    if (updated.sourcePath) recordInLibrary(updated.sourcePath, next)
    scheduleSave()
    return true
  }, [recordInLibrary, scheduleSave])

  const mark = useCallback((next: Project3mf) => {
    const current = sessionRef.current
    if (!current) return
    commitMutation(current.id, next)
  }, [commitMutation])

  const refreshHealth = useCallback(async (): Promise<Health | null> => {
    const startSession = sessionRef.current
    const startSessionId = startSession?.id ?? 0
    const startProject = startSession?.project ?? null
    try {
      const next = await getHealth()
      const healthJson = JSON.stringify(next)
      if (healthJson !== lastHealthJsonRef.current) {
        lastHealthJsonRef.current = healthJson
        setHealth(next)
      }
      setHealthError((prev) => (prev ? '' : prev))

      // Discard stale Fusion context if user switched projects while /health was in flight
      if ((sessionRef.current?.id ?? 0) !== startSessionId) {
        return next
      }

      const curBinding = resolveBindingState(startProject, next)
      if (curBinding.status === 'active' || curBinding.status === 'background' || (curBinding.status === 'unbound' && next.hasDesign)) {
        const targetDocId = (curBinding.status === 'active' || curBinding.status === 'background')
          ? curBinding.boundDoc?.documentId
          : undefined
        const [params, tree] = await Promise.all([
          getParameters(targetDocId),
          getStructure(targetDocId),
        ])

        // Re-check atomic session identity after async fetch!
        if ((sessionRef.current?.id ?? 0) !== startSessionId) {
          return next
        }

        const paramsJson = JSON.stringify(params.parameters)
        if (paramsJson !== lastParamsJsonRef.current) {
          lastParamsJsonRef.current = paramsJson
          setLiveParameters(params.parameters)
        }
        const structureJson = JSON.stringify(tree.nodes)
        if (structureJson !== lastStructureJsonRef.current) {
          lastStructureJsonRef.current = structureJson
          setStructure(tree.nodes)
        }
        const nextHidden = tree.hiddenNodes || []
        const hiddenJson = JSON.stringify(nextHidden)
        if (hiddenJson !== lastHiddenJsonRef.current) {
          lastHiddenJsonRef.current = hiddenJson
          setHiddenNodes(nextHidden)
        }
        const nextIntent = tree.designIntent || {}
        const intentJson = JSON.stringify(nextIntent)
        if (intentJson !== lastDesignIntentJsonRef.current) {
          lastDesignIntentJsonRef.current = intentJson
          setDesignIntent(nextIntent)
        }

        const liveSession = sessionRef.current
        if (
          liveSession
          && liveSession.id === startSessionId
          && (curBinding.status === 'active' || curBinding.status === 'background')
        ) {
          const candidate = cloneProjectSnapshot(liveSession.project)
          if (syncParameterSchema(candidate, params.parameters)) {
            commitMutation(startSessionId, candidate)
          }
        }
      } else {
        clearLiveDesignData()
      }
      return next
    } catch (error) {
      lastHealthJsonRef.current = ''
      setHealth(null)
      setHealthError(error instanceof Error ? error.message : String(error))
      if ((sessionRef.current?.id ?? 0) === startSessionId) {
        clearLiveDesignData()
      }
      return null
    }
  }, [clearLiveDesignData, commitMutation])

  useEffect(() => {
    invoke<string>('host_platform')
      .then((platform) => setPlatform(platform === 'windows' ? 'windows' : 'posix'))
      .catch(() => setPlatform(detectPlatform()))
      .then(async () => {
        if (!inShell()) return
        let merged = loadLibrary()
        try {
          const ws = await invoke<string>('get_workspace_dir')
          workspaceDirRef.current = ws
          setWorkspaceDir(ws)
          merged = await refreshWorkspace(ws)
        } catch (error) {
          notify('warn', `工作目录初始化失败：${error instanceof Error ? error.message : String(error)}`)
        }
        const initialPath = await invoke<string | null>('initial_file')
        if (initialPath) {
          await openPathRef.current(initialPath)
          return
        }
        const preferred = merged.find((e) => e.inWorkspace) || merged[0]
        if (preferred) {
          const exists = await invoke<boolean>('file_exists', { path: preferred.sourcePath }).catch(() => false)
          if (exists) {
            await openPathRef.current(preferred.sourcePath)
          }
        }
      })
      .catch((error) => notify('bad', error instanceof Error ? error.message : String(error)))
    refreshBridge().catch((error) => notify('bad', String(error)))
    const timer = window.setInterval(() => {
      refreshHealth().catch(() => undefined)
    }, 3000)
    refreshHealth().catch(() => undefined)
    const onHide = () => { void flushRef.current() }
    window.addEventListener('blur', onHide)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('blur', onHide)
    }
  }, [notify, refreshBridge, refreshHealth, refreshWorkspace])

  const binding = useMemo(() => resolveBindingState(project, health), [project, health])

  // Smart auto-binding & candidate evaluation for unbound projects
  useEffect(() => {
    const activeSession = sessionRef.current
    const curProject = project
    const curPath = sourcePath
    const openSaved = binding.openDocuments.filter((doc) => Boolean(doc.id && doc.hasDesign))
    if (!activeSession || !curProject || !curPath || !openSaved.length || switchingPath) {
      setBindCandidates([])
      lastBindEvalKeyRef.current = ''
      return
    }
    const startSessionId = activeSession.id
    const evalKey = `${startSessionId}::${curPath}::${curProject.sourceFusion?.documentId || ''}::${openSaved.map((d) => d.id).sort().join(',')}`
    if (evalKey === lastBindEvalKeyRef.current) return
    lastBindEvalKeyRef.current = evalKey

    let cancelled = false
    Promise.all(openSaved.map(async (doc) => {
      try {
        const tree = await getStructure(doc.id)
        return [doc.id, tree.nodes] as const
      } catch {
        return [doc.id, [] as StructureNode[]] as const
      }
    })).then((pairs) => {
      if (cancelled || (sessionRef.current?.id ?? 0) !== startSessionId) return
      const structuresByDocId: Record<string, StructureNode[]> = {}
      pairs.forEach(([id, nodes]) => { structuresByDocId[id] = nodes })
      const evaluated = evaluateBindCandidates(curProject, curPath, openSaved, structuresByDocId)
      setBindCandidates(evaluated)

      if (binding.status === 'unbound' && evaluated[0]?.safeAutoBind) {
        const doc = evaluated[0].doc
        const next = cloneProjectSnapshot(curProject)
        bindProjectToDocument(next, doc)
        if (commitMutation(startSessionId, next)) {
          notify('good', `已自动绑定到 Fusion「${doc.name}」`)
          void refreshHealth()
        }
      }
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [binding.openDocuments, binding.status, project?.sourceFusion?.documentId, sourcePath, switchingPath])

  const effectiveParameters = useMemo(
    () => (binding.canOperateOnFusion && liveParameters.length > 0
      ? liveParameters
      : (liveParameters.length > 0 && binding.status === 'unbound' ? liveParameters : (project?.parameterSchema || []))),
    [binding.canOperateOnFusion, binding.status, liveParameters, project?.parameterSchema],
  )
  const parts = useMemo(() => (project ? listParts(project) : []), [project])
  const includedPartNames = useMemo(
    () => parts.map((item) => item.part.metadata.name || item.objectName).filter(Boolean),
    [parts],
  )
  const selected = parts.find((item) => item.part.id === selectedPartId)
  const alignment = useMemo(
    () => (binding.canOperateOnFusion ? computeAlignment(project, structure) : []),
    [binding.canOperateOnFusion, project, structure],
  )
  const alignedCount = useMemo(
    () => alignment.filter((row) => row.status === '已对齐').length,
    [alignment],
  )
  const intentByPath = useMemo(() => buildIntentByPath(structure), [structure])
  const selectedAlign = useMemo(
    () => alignment.find((row) => row.status === '已对齐' && row.partId === selectedPartId && row.path),
    [alignment, selectedPartId],
  )
  const selectedFusionIntent = useMemo<PrintIntentMap | undefined>(
    () => (selectedAlign?.path ? intentByPath.get(selectedAlign.path) : undefined),
    [intentByPath, selectedAlign],
  )
  const selectedIntentDiff = useMemo(
    () => (selected ? diffPartIntent(selected.part, selectedFusionIntent) : []),
    [selected, selectedFusionIntent],
  )
  const partTree = useMemo(() => buildPartTree(project, subtypeLabel), [project])
  const layoutStatus = useMemo(() => (project ? detectLayoutStatus(project) : 'none'), [project])
  const printerId = project ? printChoice(project).printerId : ''
  const plateSize = useMemo(() => plateSizeForPrinter(printerId), [printerId])
  const openDocIds = useMemo(
    () => binding.openDocuments.map((doc) => doc.id).filter(Boolean),
    [binding.openDocuments],
  )
  const inWorkspace = useMemo(
    () => Boolean(workspaceDir && sourcePath && isPathInsideDir(sourcePath, workspaceDir)),
    [sourcePath, workspaceDir],
  )

  const activeDocLibraryMatch = useMemo(
    () => (binding.activeDoc?.id ? findEntryByDocumentId(library, binding.activeDoc.id) : undefined),
    [binding.activeDoc?.id, library],
  )

  const unregisteredOpenDocs = useMemo(
    () => binding.openDocuments.filter((doc) => (
      Boolean(doc.id && doc.hasDesign)
      && doc.id !== project?.sourceFusion?.documentId
      && !findEntryByDocumentId(library, doc.id)
      && !dismissedDiscoveryIds.includes(doc.id)
    )),
    [binding.openDocuments, dismissedDiscoveryIds, library, project?.sourceFusion?.documentId],
  )

  useEffect(() => {
    let cancelled = false
    if (!inShell() || !sourcePath || !project) {
      setF3dExists(false)
      return
    }
    const target = f3dBackupPath(sourcePath, project)
    invoke<boolean>('file_exists', { path: target })
      .then((exists) => { if (!cancelled) setF3dExists(exists) })
      .catch(() => { if (!cancelled) setF3dExists(false) })
    return () => { cancelled = true }
  }, [project, sourcePath, backingUpF3d])

  useEffect(() => {
    let cancelled = false
    if (!inShell() || !sourcePath || !project) {
      setReadyCachePaths({})
      return
    }
    const exportDir = resolveExportDir(sourcePath, project.exportDir || DEFAULT_EXPORT_DIR)
    const schema = effectiveParameters
    const version = binding.openMatch?.versionNumber ?? null
    const checks: Array<{ label: string; fullPath: string }> = []
    const orig = isVariantExportFresh(project, '原始模型', null, schema, version)
    if (orig.fresh && orig.fileName) {
      checks.push({ label: '原始模型', fullPath: joinFilePath(exportDir, orig.fileName) })
    }
    project.variants.forEach((variant) => {
      const hit = isVariantExportFresh(project, variant.name, variant.parameters, schema, version)
      if (hit.fresh && hit.fileName) {
        checks.push({ label: variant.name, fullPath: joinFilePath(exportDir, hit.fileName) })
      }
    })
    if (!checks.length) {
      setReadyCachePaths({})
      return
    }
    Promise.all(checks.map(async (item) => {
      const exists = await invoke<boolean>('file_exists', { path: item.fullPath }).catch(() => false)
      return exists ? item : null
    })).then((rows) => {
      if (cancelled) return
      const next: Record<string, string> = {}
      rows.forEach((row) => {
        if (row) next[row.label] = row.fullPath
      })
      setReadyCachePaths(next)
    })
    return () => { cancelled = true }
  }, [binding.openMatch?.versionNumber, effectiveParameters, lastExportJobs, project, sourcePath])

  async function saveSource(
    target: string,
    snapshot: Project3mf,
    options?: { silent?: boolean; sessionId?: number },
  ) {
    if (!inShell()) {
      if (!options?.silent) notify('warn', '保存要在桌面程序里进行。')
      return
    }
    const useStructure = (options?.sessionId === undefined || options.sessionId === sessionRef.current?.id)
      && binding.canOperateOnFusion
      ? structureRef.current
      : []
    await saveProject(tauriFileStore, target, snapshot, useStructure)
    if (!options?.silent) notify('good', '已写回工程')
  }

  async function flushSave(): Promise<boolean> {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    while (saving.current) {
      try {
        await saving.current
      } catch {
        // 上一轮失败时已经提示过。
      }
    }
    const snap = sessionRef.current
    if (!snap || !shouldFlushSession(snap)) return true

    const { id: snapId, sourcePath: snapPath, project: snapProject, saveSeq: snapSeq } = snap
    setSavingNow(true)
    const task = saveSource(snapPath, snapProject, { silent: true, sessionId: snapId })
    saving.current = task
    let ok = true
    try {
      await task
      sessionRef.current = markSessionSaved(sessionRef.current, snapId, snapSeq)
    } catch (error) {
      ok = false
      notify('bad', error instanceof Error ? error.message : String(error))
    } finally {
      if (saving.current === task) saving.current = null
      setSavingNow(false)
    }
    if (ok && sessionRef.current && sessionRef.current.id === snapId && shouldFlushSession(sessionRef.current)) {
      return flushSave()
    }
    return ok
  }
  flushRef.current = flushSave

  async function openPath(path: string) {
    const ticket = switchSeqRef.current + 1
    switchSeqRef.current = ticket
    setSwitchingPath(path)
    try {
      const { project: loaded, changed } = await openProject(tauriFileStore, path, [])
      if (switchSeqRef.current !== ticket) return
      clearLiveDesignData()
      setLastExportJobs([])
      setProgress('')
      setCloseWarning('')
      setBindCandidates([])
      lastBindEvalKeyRef.current = ''
      remember(loaded, path, changed)
      setSelectedPartId(loaded.objects[0]?.parts[0]?.id || '')
      setSelectedVariants(loaded.variants.map((variant) => variant.name))
      setExportOriginal(true)
    } finally {
      if (switchSeqRef.current === ticket) setSwitchingPath('')
    }
    setSyncingFusion(true)
    try {
      await refreshHealth()
    } finally {
      if (switchSeqRef.current === ticket) setSyncingFusion(false)
    }
  }
  openPathRef.current = openPath

  async function switchProject(path: string) {
    if (path === sourcePath && !switchingPath) return
    setSwitchingPath(path)
    if (!(await flushSave())) {
      setSwitchingPath('')
      return
    }
    try {
      await openPath(path)
    } catch (error) {
      setSwitchingPath('')
      notify('bad', error instanceof Error ? error.message : String(error))
    }
  }

  async function openSource() {
    if (!inShell()) {
      notify('warn', '打开文件要在桌面程序里进行。')
      return
    }
    if (!(await flushSave())) return
    const path = await invoke<string | null>('pick_open')
    if (!path) return
    try {
      await openPath(path)
    } catch (error) {
      setSwitchingPath('')
      notify('bad', error instanceof Error ? error.message : String(error))
    }
  }

  async function changeWorkspaceDir() {
    if (!inShell()) return
    const picked = await invoke<string | null>('pick_dir')
    if (!picked) return
    try {
      const saved = await invoke<string>('set_workspace_dir', { path: picked })
      workspaceDirRef.current = saved
      setWorkspaceDir(saved)
      await refreshWorkspace(saved)
      notify('good', `工作目录已切换至 ${saved}`)
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    }
  }

  async function importCurrentToWorkspace() {
    if (!inShell() || !sourcePath || !workspaceDir) return
    if (!(await flushSave())) return
    try {
      const newPath = await invoke<string>('import_to_workspace', { source3mf: sourcePath, workspaceDir })
      await refreshWorkspace(workspaceDir)
      await openPath(newPath)
      notify('good', `已收入工作目录：${newPath}`)
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    }
  }

  async function saveAs() {
    if (!inShell()) {
      notify('warn', '另存为要在桌面程序里进行。')
      return
    }
    const cur = sessionRef.current
    if (!cur) return
    const path = await invoke<string | null>('pick_save')
    if (!path) return
    const snapshot = cloneProjectSnapshot(cur.project)
    await saveSource(path, snapshot, { sessionId: cur.id })
    remember(snapshot, path, false)
    if (workspaceDir && isPathInsideDir(path, workspaceDir)) {
      await refreshWorkspace(workspaceDir)
    }
  }

  async function createFromModel(targetDoc?: FusionDocumentInfo) {
    if (!inShell()) {
      notify('warn', '从当前模型新建要在桌面程序里进行。')
      return
    }
    if (!(await flushSave())) return
    const chosenDoc = targetDoc || binding.activeDoc
    if (!chosenDoc?.hasDesign && !health?.hasDesign) {
      notify('warn', '先连接 Fusion 并打开设计')
      return
    }
    const docName = chosenDoc?.name || health?.documentName || '未命名项目'
    let path: string | null = null
    if (workspaceDir) {
      try {
        path = await invoke<string>('create_workspace_project_path', { workspaceDir, projectName: docName })
      } catch (error) {
        notify('bad', error instanceof Error ? error.message : String(error))
        return
      }
    } else {
      path = await invoke<string | null>('pick_save')
    }
    if (!path) return
    const ticket = switchSeqRef.current + 1
    switchSeqRef.current = ticket
    setCreatingName(docName)
    try {
      const { project: created, seededCount } = await createProjectFromModel(
        tauriFileStore,
        bridgeClient,
        path,
        undefined,
        { documentId: chosenDoc?.id || undefined },
      )
      if (switchSeqRef.current !== ticket) return
      clearLiveDesignData()
      setLastExportJobs([])
      setProgress('')
      setCloseWarning('')
      setBindCandidates([])
      lastBindEvalKeyRef.current = ''
      remember(created, path, false)
      setSelectedPartId(created.objects[0]?.parts[0]?.id || '')
      setSelectedVariants([])
      setExportOriginal(true)
      if (workspaceDir) await refreshWorkspace(workspaceDir)
      notify('good', seededCount > 0 ? `已在工作目录创建「${docName}」，带入 ${seededCount} 个零件意图并完成绑定` : `已在工作目录创建「${docName}」并完成绑定`)
      void refreshHealth()
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    } finally {
      if (switchSeqRef.current === ticket) setCreatingName('')
    }
  }

  function bindToDoc(doc: FusionDocumentInfo) {
    const cur = sessionRef.current
    if (!cur) return
    if (!doc.id) {
      notify('warn', '该 Fusion 文档尚未保存，请先在 Fusion 中保存一次再绑定')
      return
    }
    const next = cloneProjectSnapshot(cur.project)
    bindProjectToDocument(next, doc)
    lastBindEvalKeyRef.current = ''
    if (commitMutation(cur.id, next)) {
      notify('good', `已绑定到 Fusion「${doc.name}」`)
      void refreshHealth()
    }
  }

  async function launchFusionApp() {
    if (!inShell()) {
      notify('warn', '启动 Fusion 要在桌面程序里进行。')
      return
    }
    try {
      const name = await invoke<string>('launch_fusion')
      notify('good', `正在启动 ${name}，就绪后会自动连接`)
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    }
  }

  async function openBoundInFusion(useF3dFallback = false): Promise<boolean> {
    const cur = sessionRef.current
    if (!cur) return false
    if (!health) {
      await launchFusionApp()
      return false
    }
    const sf = cur.project.sourceFusion
    const f3dPath = useF3dFallback && cur.sourcePath ? f3dBackupPath(cur.sourcePath, cur.project) : undefined
    setBusyDocAction(true)
    try {
      const res = await openDocument({
        documentId: useF3dFallback ? undefined : sf?.documentId,
        documentName: sf?.documentName || fileStem(cur.sourcePath),
        projectName: sf?.projectName,
        f3dPath,
      })
      const label = res.action === 'activated' ? '已切到前台' : res.action === 'imported_f3d' ? '已从本地 .f3d 应急打开' : '已在 Fusion 打开'
      notify('good', `${label}：${res.document.name}`)
      await refreshHealth()
      return true
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
      return false
    } finally {
      setBusyDocAction(false)
    }
  }

  async function closeBoundInFusion(forceDiscard = false) {
    const docId = sessionRef.current?.project.sourceFusion?.documentId || binding.openMatch?.id
    if (!docId) return
    setBusyDocAction(true)
    try {
      const res = await closeDocument({ documentId: docId, forceDiscard })
      setCloseWarning('')
      if (res.alreadyClosed) {
        notify('warn', '该文档在 Fusion 中已经关闭')
      } else {
        notify('good', `已在 Fusion 中关闭：${res.documentName || ''}`)
      }
      await refreshHealth()
    } catch (error) {
      const err = error as BridgeHttpError
      if (err.code === 'UNSAVED_CHANGES') {
        setCloseWarning(err.message)
      } else {
        notify('bad', err.message || String(error))
      }
    } finally {
      setBusyDocAction(false)
    }
  }

  async function backupF3dNow(force = true) {
    const cur = sessionRef.current
    if (!cur || !cur.sourcePath || !binding.canOperateOnFusion) return
    const startSessionId = cur.id
    setBackingUpF3d(true)
    try {
      const snapshot = cloneProjectSnapshot(cur.project)
      const res = await backupProjectF3d(bridgeClient, snapshot, cur.sourcePath, {
        force,
        currentVersion: binding.openMatch?.versionNumber ?? null,
      })
      if (!res.skipped && commitMutation(startSessionId, snapshot)) {
        if (workspaceDir) await refreshWorkspace(workspaceDir)
        notify('good', `已备份离线 .f3d${res.versionNumber !== null ? `（v${res.versionNumber}）` : ''}`)
      }
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    } finally {
      setBackingUpF3d(false)
    }
  }

  function patchPart(metadata: Record<string, string>, subtype?: string) {
    const cur = sessionRef.current
    if (!cur || !selected) return
    const next = cloneProjectSnapshot(cur.project)
    patchProjectPart(next, selected.part.id, { metadata, subtype })
    commitMutation(cur.id, next)
  }

  async function includeNode(path: string, meshName: string) {
    const cur = sessionRef.current
    if (!cur || !binding.canOperateOnFusion) {
      notify('warn', '请先打开绑定的 Fusion 文档')
      return
    }
    if (includingRef.current) return
    const startSessionId = cur.id
    includingRef.current = path
    setIncluding(path)
    try {
      const next = cloneProjectSnapshot(cur.project)
      const { intentApplied } = await includeFusionNode(tauriFileStore, bridgeClient, next, structureRef.current, path, meshName)
      if (commitMutation(startSessionId, next)) {
        notify('good', intentApplied ? `已纳入「${meshName}」并带入打印意图` : `已纳入「${meshName}」`)
      }
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    } finally {
      includingRef.current = ''
      setIncluding('')
    }
  }

  function excludeNode(path: string, partId: string) {
    const cur = sessionRef.current
    if (!cur || includingRef.current) return
    const next = cloneProjectSnapshot(cur.project)
    excludeFusionNode(next, structureRef.current, path, partId)
    if (selectedPartId === partId) setSelectedPartId('')
    commitMutation(cur.id, next)
  }

  function deletePart(partId: string) {
    const cur = sessionRef.current
    if (!cur) return
    const next = cloneProjectSnapshot(cur.project)
    deleteProjectPart(next, partId)
    if (selectedPartId === partId) setSelectedPartId('')
    commitMutation(cur.id, next)
  }

  function adoptFusionIntent() {
    const cur = sessionRef.current
    if (!cur || !selected || !selectedFusionIntent) return
    const next = cloneProjectSnapshot(cur.project)
    if (!adoptPartIntent(next, selected.part.id, selectedFusionIntent)) return
    if (commitMutation(cur.id, next)) {
      notify('good', '已从 Fusion 采纳打印意图')
    }
  }

  async function writeFusionIntent(extras: { material_hint: string; print_note: string }) {
    const cur = sessionRef.current
    if (!cur || !selected || !selectedAlign?.path) return
    if (!binding.canOperateOnFusion) {
      notify('warn', '请先打开绑定的 Fusion 文档')
      return
    }
    const startSessionId = cur.id
    setSavingIntent(true)
    try {
      const expectedDocId = cur.project.sourceFusion?.documentId || undefined
      const tree = await writeBackPartIntent(bridgeClient, selected.part, selectedAlign.path, extras, expectedDocId)
      if ((sessionRef.current?.id ?? 0) === startSessionId) {
        setStructure(tree.nodes)
        setDesignIntent(tree.designIntent || {})
      }
      notify('good', '已写回 Fusion 设计属性，请在 Fusion 中保存文档')
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    } finally {
      setSavingIntent(false)
    }
  }

  function changePrint(patch: { printerId?: string; processId?: string; filamentId?: string; bed?: string }) {
    const cur = sessionRef.current
    if (!cur) return
    const next = cloneProjectSnapshot(cur.project)
    setPrintChoice(next, patch)
    commitMutation(cur.id, next)
  }

  function changeExportDir(absolute: string) {
    const cur = sessionRef.current
    if (!cur || !cur.sourcePath) return
    const next = cloneProjectSnapshot(cur.project)
    const result = setProjectExportDir(next, cur.sourcePath, absolute)
    if (!result.ok) {
      notify('warn', result.error)
      return
    }
    commitMutation(cur.id, next)
  }

  async function openInBambu(targetPath: string) {
    if (!targetPath) return
    if (!inShell()) {
      notify('warn', '打开 Bambu Studio 要在桌面程序里进行。')
      return
    }
    try {
      const appName = await invoke<string>('open_in_bambu', { path: targetPath })
      notify('good', `已用 ${appName} 打开 ${targetPath.split(/[/\\]/).pop() || targetPath}`)
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    }
  }

  async function revealInExplorer(targetPath: string) {
    if (!targetPath || !inShell()) return
    try {
      await invoke('reveal_path', { path: targetPath })
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    }
  }

  function runAutoLayout() {
    const cur = sessionRef.current
    if (!cur) return
    const next = cloneProjectSnapshot(cur.project)
    const ok = autoLayoutProject(next, { force: true, plateSize })
    if (!ok) {
      notify('warn', '当前工程里没有可摆放的网格')
      return
    }
    if (commitMutation(cur.id, next)) {
      notify('good', `已自动放平并排版到 ${plateSize[0]}×${plateSize[1]} mm 热床`)
    }
  }

  async function runExport(override?: { original?: boolean; variantNames?: string[]; openFirst?: boolean }) {
    if (!(await flushSave())) return
    const cur = sessionRef.current
    if (!cur || !cur.sourcePath) {
      notify('warn', '需要已打开的工程和导出目录')
      return
    }
    if (!health) {
      notify('warn', 'Fusion 未启动，正在拉起 Fusion')
      await launchFusionApp()
      return
    }
    const startSessionId = cur.id
    const target = cur.sourcePath
    const recipe = cur.project
    let currentVersion = binding.openMatch?.versionNumber ?? null
    if (binding.status === 'closed') {
      const opened = await openBoundInFusion(false)
      if (!opened) return
      const refreshed = await refreshHealth()
      const refreshedBinding = resolveBindingState(recipe, refreshed)
      currentVersion = refreshedBinding.openMatch?.versionNumber ?? null
    }
    cancelExport.current = false
    try {
      const working = cloneProjectSnapshot(recipe)
      const result = await exportProjectBatch(tauriFileStore, bridgeClient, working, target, {
        original: override?.original ?? exportOriginal,
        variantNames: override?.variantNames ?? selectedVariants,
        hasParameters: effectiveParameters.length > 0,
        documentName: working.sourceFusion?.documentName || health.documentName || fileStem(target),
        expectedDocumentId: working.sourceFusion?.documentId || undefined,
        fusionVersion: currentVersion,
        parameterSchema: effectiveParameters,
        autoLayout: autoLayoutOnExport,
        onProgress: setProgress,
        shouldCancel: () => cancelExport.current,
        onWarning: (msg) => notify('warn', msg),
        onError: (label, error) => notify('bad', `${label}：${error.message}`),
      })
      if (autoBackupF3d && !result.cancelled && result.failed === 0 && working.sourceFusion?.documentId) {
        try {
          const bk = await backupProjectF3d(bridgeClient, working, target, {
            force: false,
            currentVersion,
          })
          if (!bk.skipped) {
            if (workspaceDir) await refreshWorkspace(workspaceDir)
            notify('good', `已顺手更新 .f3d 离线备份${bk.versionNumber !== null ? `（v${bk.versionNumber}）` : ''}`)
          }
        } catch (err) {
          notify('warn', `离线 .f3d 备份跳过：${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (commitMutation(startSessionId, working)) {
        setLastExportJobs(result.jobs)
      }
      setProgress(result.cancelled ? `已取消，失败 ${result.failed} 个` : `完成，失败 ${result.failed} 个`)
      const firstOk = result.jobs.find((job) => job.ok)
      if (!result.cancelled && firstOk && (override?.openFirst ?? autoOpenBambu)) {
        await openInBambu(firstOk.outputPath)
      }
    } catch (error) {
      notify('warn', error instanceof Error ? error.message : String(error))
    }
  }

  const fileName = sourcePath ? sourcePath.split(/[/\\]/).pop() || '未打开工程' : '未打开工程'
  const hashOk = bridge ? bridge.sourceHash === bridge.installedHash : null
  const busyLabel = switchingPath
    ? `正在打开「${fileStem(switchingPath)}」...`
    : creatingName
      ? `正在创建「${creatingName}」...`
      : busyDocAction
        ? '正在联动 Fusion...'
        : syncingFusion
          ? '正在核对 Fusion 状态...'
          : savingNow
            ? '正在保存...'
            : ''

  return (
    <div className="flex h-full min-h-0 bg-canvas text-ink">
      <Sidebar
        view={view}
        partCount={parts.length}
        variantCount={project?.variants.length || 0}
        connected={Boolean(health)}
        openDocCount={binding.openDocuments.length}
        bridgeVersion={bridge?.version || health?.version || ''}
        workspaceDir={workspaceDir}
        library={library}
        openDocIds={openDocIds}
        currentSourcePath={sourcePath}
        switchingPath={switchingPath}
        onSelectProject={(path) => { void switchProject(path) }}
        onRemoveProject={removeFromLibrary}
        onOpenProject={openSource}
        onOpenWorkspaceDir={() => { if (workspaceDir) void revealInExplorer(workspaceDir) }}
        onChangeWorkspaceDir={() => { void changeWorkspaceDir() }}
        onRevealProjectDir={(dir) => { void revealInExplorer(dir) }}
        onView={setView}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          crumbs={[fileName, ...VIEW_CRUMBS[view]]}
          status={busyLabel ? <Busy text={busyLabel} /> : undefined}
          right={(
            <>
              <Button variant="outline" disabled={Boolean(switchingPath || creatingName)} onClick={openSource}><FolderOpen className="size-3.5" />打开外部</Button>
              <Button variant="outline" disabled={!project || Boolean(switchingPath)} onClick={saveAs}>另存为</Button>
              <Button variant="outline" disabled={!sourcePath || Boolean(switchingPath)} onClick={() => void openInBambu(sourcePath)}><ExternalLink className="size-3.5" />在 Bambu 打开</Button>
              <Button variant="secondary" disabled={!binding.activeDoc?.hasDesign || Boolean(creatingName)} onClick={() => void createFromModel()}><FilePlus2 className="size-3.5" />新建当前模型项目</Button>
            </>
          )}
        />

        {/* Suppress flashing stale banners during initial project switch + Fusion sync */}
        {!switchingPath && !syncingFusion && project && binding.status === 'unbound' && binding.openDocuments.some((d) => d.id && d.hasDesign) && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warn/40 bg-warn/10 px-5 py-2 text-xs text-warn">
            <span>
              当前工程尚未绑定 Fusion 文档
              {bindCandidates[0] && bindCandidates[0].alignedParts > 0
                ? `（内容最匹配「${bindCandidates[0].doc.name}」${bindCandidates[0].alignedParts}/${bindCandidates[0].totalParts} 零件，因文件名不同未自动绑定）`
                : '：'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {(bindCandidates.length > 0 ? bindCandidates : binding.openDocuments.filter((d) => d.id && d.hasDesign).map((doc) => ({ doc, alignedParts: 0, totalParts: 0, exactName: false, safeAutoBind: false }))).map((item) => (
                <Button key={item.doc.id} size="sm" variant="outline" onClick={() => bindToDoc(item.doc)}>
                  绑定到「{item.doc.name}」{item.totalParts > 0 ? `(${item.alignedParts}/${item.totalParts})` : ''}
                </Button>
              ))}
            </div>
          </div>
        )}

        {!switchingPath && !syncingFusion && unregisteredOpenDocs.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-accent/35 bg-accent/10 px-5 py-2 text-xs text-accent-hi">
            <span>
              检测到 Fusion 中尚未建立配套项目的模型：{unregisteredOpenDocs.map((d) => `「${d.name}」`).join('、')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {unregisteredOpenDocs.map((doc) => (
                <Button key={doc.id} size="sm" variant="accent" disabled={Boolean(creatingName)} onClick={() => void createFromModel(doc)}>
                  创建「{doc.name}」项目
                </Button>
              ))}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDismissedDiscoveryIds((prev) => [...prev, ...unregisteredOpenDocs.map((d) => d.id)])}
              >
                忽略
              </Button>
            </div>
          </div>
        )}

        {!switchingPath && !syncingFusion && project && binding.status === 'closed' && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warn/35 bg-warn/10 px-5 py-2 text-xs text-warn">
            <span>
              本工程绑定「{binding.boundDoc?.documentName}」，但 Fusion 中未打开该文档
              {binding.activeDoc?.name ? `（当前活动：${binding.activeDoc.name}）` : ''}。已锁定写入与预览以防串台。
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled={busyDocAction} onClick={() => void openBoundInFusion(false)}>
                在 Fusion 打开「{binding.boundDoc?.documentName}」
              </Button>
              {activeDocLibraryMatch && (
                <Button size="sm" variant="secondary" onClick={() => void switchProject(activeDocLibraryMatch.sourcePath)}>
                  切换到「{activeDocLibraryMatch.name}」工程
                </Button>
              )}
            </div>
          </div>
        )}

        {!switchingPath && !syncingFusion && project && binding.status === 'background' && activeDocLibraryMatch && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-5 py-1.5 text-xs text-muted">
            <span>Fusion 当前活动是「{binding.activeDoc?.name}」，本工程绑定文档「{binding.boundDoc?.documentName}」已在后台标签页对齐。</span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled={busyDocAction} onClick={() => void openBoundInFusion(false)}>
                切到前台
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void switchProject(activeDocLibraryMatch.sourcePath)}>
                切换到「{activeDocLibraryMatch.name}」工程
              </Button>
            </div>
          </div>
        )}

        {!switchingPath && !syncingFusion && project && binding.status === 'offline' && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-5 py-1.5 text-xs text-muted">
            <span>离线模式：可浏览工程、编辑打印配方与变体参数表，并直接打开已就绪的成品 3MF。</span>
            <Button size="sm" variant="outline" onClick={() => void launchFusionApp()}>
              <Play className="size-3" />
              启动 Fusion
            </Button>
          </div>
        )}

        <div className={cn('min-h-0 flex-1 transition-opacity duration-150', switchingPath && 'pointer-events-none opacity-60')}>
          {view === 'overview' && (
            <OverviewPage
              project={project}
              sourcePath={sourcePath}
              workspaceDir={workspaceDir}
              inWorkspace={inWorkspace}
              binding={binding}
              bindCandidates={bindCandidates}
              alignedCount={alignedCount}
              partCount={parts.length}
              variantCount={project?.variants.length || 0}
              layoutStatus={layoutStatus}
              library={library}
              f3dExists={f3dExists}
              autoBackupF3d={autoBackupF3d}
              backingUpF3d={backingUpF3d}
              busyDocAction={busyDocAction}
              closeWarning={closeWarning}
              onToggleAutoBackupF3d={() => setAutoBackupF3d((v) => !v)}
              onSelectProject={(path) => { void switchProject(path) }}
              onOpen={openSource}
              onCreate={(doc) => void createFromModel(doc)}
              onOpenBambu={() => void openInBambu(sourcePath)}
              onRevealProjectFolder={() => { if (sourcePath) void revealInExplorer(parentDir(sourcePath)) }}
              onImportToWorkspace={() => void importCurrentToWorkspace()}
              onLaunchFusion={() => void launchFusionApp()}
              onOpenBoundInFusion={(useF3d) => void openBoundInFusion(useF3d)}
              onCloseBoundInFusion={(force) => void closeBoundInFusion(force)}
              onDismissCloseWarning={() => setCloseWarning('')}
              onBindToDoc={bindToDoc}
              onBackupF3d={() => void backupF3dNow(true)}
              onView={setView}
              onPrint={changePrint}
            />
          )}
          {view === 'parts' && (
            <PartsPage
              project={project}
              sourcePath={sourcePath}
              tree={partTree}
              selectedId={selectedPartId}
              selected={selected ? { subtype: selected.part.subtype, metadata: selected.part.metadata } : null}
              alignment={alignment}
              hiddenNodes={hiddenNodes}
              layoutStatus={layoutStatus}
              onSelect={setSelectedPartId}
              onSubtype={(subtype) => patchPart({}, subtype)}
              onMeta={(key, value) => patchPart({ [key]: value })}
              including={including}
              onInclude={includeNode}
              onExclude={excludeNode}
              onDelete={deletePart}
              onAutoLayout={runAutoLayout}
              onOpenBambu={() => void openInBambu(sourcePath)}
              designIntent={designIntent}
              fusionPath={selectedAlign?.path || ''}
              fusionIntent={selectedFusionIntent}
              intentDiff={selectedIntentDiff}
              connected={binding.canOperateOnFusion}
              savingIntent={savingIntent}
              onAdoptIntent={adoptFusionIntent}
              onWriteIntent={writeFusionIntent}
              onEnsureFusion={() => void openBoundInFusion(false)}
              onOpen={openSource}
              onCreate={() => void createFromModel()}
            />
          )}
          {view === 'variants' && (
            <VariantsPage
              project={project}
              ready={Boolean(project)}
              connected={binding.canOperateOnFusion}
              expectedDocumentId={project?.sourceFusion?.documentId || undefined}
              includedNames={includedPartNames}
              parameters={effectiveParameters}
              variants={project?.variants || []}
              plateSize={plateSize}
              onEnsureFusion={() => void openBoundInFusion(false)}
              onAdd={() => {
                if (!project) return
                const parametersSeed = Object.fromEntries(effectiveParameters.map((parameter) => [parameter.name, parameter.expression]))
                mark({ ...project, variants: [...project.variants, { name: `变体${project.variants.length + 1}`, parameters: parametersSeed }] })
              }}
              onRename={(index, name) => {
                if (!project) return
                mark({ ...project, variants: project.variants.map((variant, variantIndex) => variantIndex === index ? { ...variant, name } : variant) })
              }}
              onParam={(index, name, value) => {
                if (!project) return
                mark({
                  ...project,
                  variants: project.variants.map((variant, variantIndex) => variantIndex === index ? { ...variant, parameters: { ...variant.parameters, [name]: value } } : variant),
                })
              }}
              onResetVariant={(index) => {
                if (!project) return
                const parametersSeed = Object.fromEntries(effectiveParameters.map((parameter) => [parameter.name, parameter.expression]))
                mark({
                  ...project,
                  variants: project.variants.map((variant, variantIndex) => variantIndex === index ? { ...variant, parameters: parametersSeed } : variant),
                })
              }}
              onCopy={(index) => {
                if (!project) return
                const source = project.variants[index]
                if (!source) return
                const variants = [...project.variants]
                variants.splice(index + 1, 0, { name: `${source.name} 副本`, parameters: { ...source.parameters } })
                mark({ ...project, variants })
              }}
              onDelete={(index) => {
                if (!project) return
                mark({ ...project, variants: project.variants.filter((_, variantIndex) => variantIndex !== index) })
              }}
              onExportOne={(variantName) => { void runExport({ original: false, variantNames: [variantName], openFirst: true }) }}
              onOpen={openSource}
              onCreate={() => void createFromModel()}
            />
          )}
          {view === 'export' && (
            <ExportPage
              ready={Boolean(project)}
              canOperateOnFusion={binding.canOperateOnFusion}
              fusionOnline={Boolean(health)}
              parametersReady={effectiveParameters.length > 0}
              parameters={effectiveParameters}
              exportDir={project ? resolveExportDir(sourcePath, project.exportDir || DEFAULT_EXPORT_DIR) : ''}
              exportRelative={project?.exportDir || DEFAULT_EXPORT_DIR}
              originalFile={safeFileName(fileStem(sourcePath))}
              exportOriginal={exportOriginal}
              variants={project?.variants || []}
              selected={selectedVariants}
              progress={progress}
              layoutStatus={layoutStatus}
              autoLayout={autoLayoutOnExport}
              autoOpenBambu={autoOpenBambu}
              autoBackupF3d={autoBackupF3d}
              readyCachePaths={readyCachePaths}
              lastJobs={lastExportJobs}
              onToggleAutoLayout={() => setAutoLayoutOnExport((v) => !v)}
              onToggleAutoOpenBambu={() => setAutoOpenBambu((v) => !v)}
              onToggleAutoBackupF3d={() => setAutoBackupF3d((v) => !v)}
              onToggleOriginal={() => setExportOriginal((current) => !current)}
              onOpenOrLaunchFusion={() => void openBoundInFusion(false)}
              onPickDir={async () => {
                if (!inShell()) {
                  notify('warn', '选择文件夹要在桌面程序里进行。')
                  return
                }
                const path = await invoke<string | null>('pick_dir')
                if (path) changeExportDir(path)
              }}
              onRevealDir={() => {
                if (!project || !sourcePath) return
                void revealInExplorer(resolveExportDir(sourcePath, project.exportDir || DEFAULT_EXPORT_DIR))
              }}
              onOpenFile={(path) => void openInBambu(path)}
              onToggle={(name) => setSelectedVariants((current) => current.includes(name) ? current.filter((item) => item !== name) : [...current, name])}
              onToggleAll={() => {
                const names = effectiveParameters.length ? (project?.variants.map((variant) => variant.name) || []) : []
                const all = exportOriginal && names.every((name) => selectedVariants.includes(name))
                setExportOriginal(!all)
                setSelectedVariants(all ? [] : names)
              }}
              onExport={() => void runExport()}
              onCancel={() => { cancelExport.current = true }}
              onOpen={openSource}
              onCreate={() => void createFromModel()}
            />
          )}
          {view === 'link' && (
            <LinkPage
              health={health}
              healthError={healthError}
              dest={bridge?.dest || ''}
              hashText={inShell() ? '正在检测' : '桌面程序启动后会自动检测'}
              hashOk={hashOk}
              justCopied={justCopied}
              onSync={() => refreshBridge().then(refreshHealth).catch((error) => notify('bad', String(error)))}
            />
          )}
        </div>
      </div>
      <ToastList items={toasts} />
    </div>
  )
}
