import { invoke } from '@tauri-apps/api/core'
import { ExternalLink, FilePlus2, FolderOpen } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createHttpBridge,
  getHealth,
  getParameters,
  getStructure,
  type Health,
  type HiddenNode,
  type ParameterInfo,
  type StructureNode,
} from '@/bridge'
import { tauriFileStore } from '@/tauriFs'
import { Button } from '@/components/ui/button'
import { ToastList } from '@/components/ui/feedback'
import { Sidebar } from '@/components/shell/sidebar'
import { TopBar } from '@/components/shell/top-bar'
import { subtypeLabel } from '@/bambuLabels'
import { VIEW_CRUMBS, type View } from '@/lib/views'
import { ExportPage } from '@/pages/export-page'
import { LinkPage } from '@/pages/link-page'
import { OverviewPage } from '@/pages/overview-page'
import { PartsPage } from '@/pages/parts-page'
import { VariantsPage } from '@/pages/variants-page'
import { fileStem, safeFileName } from '../core/fs'
import {
  adoptPartIntent,
  buildIntentByPath,
  buildPartTree,
  computeAlignment,
  createProjectFromModel,
  deleteProjectPart,
  excludeFusionNode,
  exportProjectBatch,
  includeFusionNode,
  openProject,
  patchProjectPart,
  saveProject,
  setProjectExportDir,
  writeBackPartIntent,
  type ExportJobResult,
} from '../core/workflow'
import { diffPartIntent, type PrintIntentMap } from '../threemf/intent'
import { autoLayoutProject, detectLayoutStatus, plateSizeForPrinter } from '../threemf/layout'
import {
  DEFAULT_EXPORT_DIR,
  listParts,
  printChoice,
  resolveExportDir,
  setPrintChoice,
  type Project3mf,
} from '../threemf/package'
import { detectPlatform, setPlatform } from '../threemf/paths'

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
  const [parameters, setParameters] = useState<ParameterInfo[]>([])
  const [structure, setStructure] = useState<StructureNode[]>([])
  const [hiddenNodes, setHiddenNodes] = useState<HiddenNode[]>([])
  const [designIntent, setDesignIntent] = useState<PrintIntentMap>({})
  const [savingIntent, setSavingIntent] = useState(false)
  const [sourcePath, setSourcePath] = useState('')
  const [project, setProject] = useState<Project3mf | null>(null)
  const [selectedPartId, setSelectedPartId] = useState('')
  const [selectedVariants, setSelectedVariants] = useState<string[]>([])
  const [exportOriginal, setExportOriginal] = useState(true)
  const [autoLayoutOnExport, setAutoLayoutOnExport] = useState(true)
  const [autoOpenBambu, setAutoOpenBambu] = useState(true)
  const [lastExportJobs, setLastExportJobs] = useState<ExportJobResult[]>([])
  const [progress, setProgress] = useState('')
  const [including, setIncluding] = useState('')
  const [justCopied, setJustCopied] = useState(false)
  const [view, setView] = useState<View>('overview')
  const [toasts, setToasts] = useState<Toast[]>([])
  const toastId = useRef(0)
  const cancelExport = useRef(false)
  const includingRef = useRef('')
  const projectRef = useRef<Project3mf | null>(null)
  const sourcePathRef = useRef('')
  const structureRef = useRef<StructureNode[]>([])
  const lastHealthJsonRef = useRef('')
  const lastParamsJsonRef = useRef('')
  const lastStructureJsonRef = useRef('')
  const lastHiddenJsonRef = useRef('')
  const lastDesignIntentJsonRef = useRef('')
  const saveTimer = useRef<number | null>(null)
  const saving = useRef<Promise<void> | null>(null)
  const flushRef = useRef<() => Promise<boolean>>(async () => true)
  const openPathRef = useRef<(path: string) => Promise<void>>(async () => undefined)
  structureRef.current = structure

  const notify = useCallback((tone: Toast['tone'], text: string) => {
    const id = toastId.current + 1
    toastId.current = id
    setToasts((items) => [...items, { id, tone, text }])
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 4200)
  }, [])

  const refreshBridge = useCallback(async () => {
    if (!inShell()) return
    const status = await invoke<BridgeStatus>('sync_bridge')
    setBridge(status)
    if (status.copied) setJustCopied(true)
  }, [])

  const refreshHealth = useCallback(async () => {
    try {
      const next = await getHealth()
      const healthJson = JSON.stringify(next)
      if (healthJson !== lastHealthJsonRef.current) {
        lastHealthJsonRef.current = healthJson
        setHealth(next)
      }
      setHealthError((prev) => (prev ? '' : prev))
      if (next.hasDesign) {
        const [params, tree] = await Promise.all([getParameters(), getStructure()])
        const paramsJson = JSON.stringify(params.parameters)
        if (paramsJson !== lastParamsJsonRef.current) {
          lastParamsJsonRef.current = paramsJson
          setParameters(params.parameters)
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
      }
    } catch (error) {
      lastHealthJsonRef.current = ''
      setHealth(null)
      setHealthError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    invoke<string>('host_platform')
      .then((platform) => setPlatform(platform === 'windows' ? 'windows' : 'posix'))
      .catch(() => setPlatform(detectPlatform()))
      .then(() => (inShell() ? invoke<string | null>('initial_file') : null))
      .then((path) => (path ? openPathRef.current(path) : undefined))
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
  }, [notify, refreshBridge, refreshHealth])

  const parts = useMemo(() => (project ? listParts(project) : []), [project])
  const includedPartNames = useMemo(
    () => parts.map((item) => item.part.metadata.name || item.objectName).filter(Boolean),
    [parts],
  )
  const selected = parts.find((item) => item.part.id === selectedPartId)
  const alignment = useMemo(() => computeAlignment(project, structure), [project, structure])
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

  function remember(next: Project3mf, path = sourcePathRef.current) {
    projectRef.current = next
    sourcePathRef.current = path
    setProject(next)
    setSourcePath(path)
  }

  function scheduleSave() {
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      void flushSave()
    }, 400)
  }

  function mark(next: Project3mf) {
    projectRef.current = next
    setProject(next)
    scheduleSave()
  }

  async function openPath(path: string) {
    const { project: loaded, changed } = await openProject(tauriFileStore, path, structureRef.current)
    remember(loaded, path)
    setSelectedPartId(loaded.objects[0]?.parts[0]?.id || '')
    setSelectedVariants(loaded.variants.map((variant) => variant.name))
    setExportOriginal(true)
    if (changed) scheduleSave()
  }
  openPathRef.current = openPath

  async function openSource() {
    if (!inShell()) {
      notify('warn', '打开文件要在桌面程序里进行。')
      return
    }
    if (!(await flushSave())) return
    const path = await invoke<string | null>('pick_open')
    if (!path) return
    await openPath(path)
  }

  async function saveSource(target = sourcePathRef.current, snapshot: Project3mf | null = projectRef.current, options?: { silent?: boolean }) {
    if (!snapshot) return
    if (!inShell()) {
      if (!options?.silent) notify('warn', '保存要在桌面程序里进行。')
      return
    }
    if (!target) {
      if (!options?.silent) await saveAs()
      return
    }
    await saveProject(tauriFileStore, target, snapshot, structure)
    sourcePathRef.current = target
    setSourcePath(target)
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
    const snapshot = projectRef.current
    const target = sourcePathRef.current
    if (!snapshot || !target) return true
    const task = saveSource(target, snapshot, { silent: true })
    saving.current = task
    let ok = true
    try {
      await task
    } catch (error) {
      ok = false
      notify('bad', error instanceof Error ? error.message : String(error))
    } finally {
      if (saving.current === task) saving.current = null
    }
    if (ok && projectRef.current !== snapshot) return flushSave()
    return ok
  }
  flushRef.current = flushSave

  async function saveAs() {
    if (!inShell()) {
      notify('warn', '另存为要在桌面程序里进行。')
      return
    }
    const path = await invoke<string | null>('pick_save')
    if (!path || !projectRef.current) return
    await saveSource(path, projectRef.current)
  }

  async function createFromModel() {
    if (!inShell()) {
      notify('warn', '从当前模型新建要在桌面程序里进行。')
      return
    }
    if (!(await flushSave())) return
    if (!health?.hasDesign) {
      notify('warn', '先连接 Fusion')
      return
    }
    const path = await invoke<string | null>('pick_save')
    if (!path) return
    try {
      const { project: created, seededCount } = await createProjectFromModel(tauriFileStore, bridgeClient, path, structure)
      remember(created, path)
      setSelectedPartId(created.objects[0]?.parts[0]?.id || '')
      setSelectedVariants([])
      setExportOriginal(true)
      notify('good', seededCount > 0 ? `已写回工程，并从 Fusion 带入 ${seededCount} 个零件的打印意图` : '已写回工程')
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    }
  }

  function patchPart(metadata: Record<string, string>, subtype?: string) {
    if (!project || !selected) return
    patchProjectPart(project, selected.part.id, { metadata, subtype })
    mark(cloneProjectSnapshot(project))
  }

  async function includeNode(path: string, meshName: string) {
    if (!project || !health?.hasDesign) {
      notify('warn', '先连接 Fusion')
      return
    }
    if (includingRef.current) return
    includingRef.current = path
    setIncluding(path)
    try {
      const { intentApplied } = await includeFusionNode(tauriFileStore, bridgeClient, project, structure, path, meshName)
      mark(cloneProjectSnapshot(project))
      notify('good', intentApplied ? `已纳入「${meshName}」并带入打印意图` : `已纳入「${meshName}」`)
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    } finally {
      includingRef.current = ''
      setIncluding('')
    }
  }

  function excludeNode(path: string, partId: string) {
    if (!project || includingRef.current) return
    excludeFusionNode(project, structure, path, partId)
    if (selectedPartId === partId) setSelectedPartId('')
    mark(cloneProjectSnapshot(project))
  }

  function deletePart(partId: string) {
    if (!project) return
    deleteProjectPart(project, partId)
    if (selectedPartId === partId) setSelectedPartId('')
    mark(cloneProjectSnapshot(project))
  }

  function adoptFusionIntent() {
    if (!project || !selected || !selectedFusionIntent) return
    if (!adoptPartIntent(project, selected.part.id, selectedFusionIntent)) return
    mark(cloneProjectSnapshot(project))
    notify('good', '已从 Fusion 采纳打印意图')
  }

  async function writeFusionIntent(extras: { material_hint: string; print_note: string }) {
    if (!selected || !selectedAlign?.path) return
    if (!health?.hasDesign) {
      notify('warn', '先连接 Fusion')
      return
    }
    setSavingIntent(true)
    try {
      const tree = await writeBackPartIntent(bridgeClient, selected.part, selectedAlign.path, extras)
      setStructure(tree.nodes)
      setDesignIntent(tree.designIntent || {})
      notify('good', '已写回 Fusion 设计属性，请在 Fusion 中保存文档')
    } catch (error) {
      notify('bad', error instanceof Error ? error.message : String(error))
    } finally {
      setSavingIntent(false)
    }
  }

  function changePrint(patch: { printerId?: string; processId?: string; filamentId?: string; bed?: string }) {
    if (!project) return
    setPrintChoice(project, patch)
    mark({ ...project })
  }

  function changeExportDir(absolute: string) {
    if (!project || !sourcePath) return
    const result = setProjectExportDir(project, sourcePath, absolute)
    if (!result.ok) {
      notify('warn', result.error)
      return
    }
    mark({ ...project, exportDir: result.exportDir })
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
    if (!project) return
    const ok = autoLayoutProject(project, { force: true, plateSize })
    if (!ok) {
      notify('warn', '当前工程里没有可摆放的网格')
      return
    }
    mark(cloneProjectSnapshot(project))
    notify('good', `已自动放平并排版到 ${plateSize[0]}×${plateSize[1]} mm 热床`)
  }

  async function runExport(override?: { original?: boolean; variantNames?: string[]; openFirst?: boolean }) {
    if (!(await flushSave())) return
    const recipe = projectRef.current
    const target = sourcePathRef.current
    if (!recipe || !target) {
      notify('warn', '需要已打开的工程和导出目录')
      return
    }
    cancelExport.current = false
    try {
      const result = await exportProjectBatch(tauriFileStore, bridgeClient, recipe, target, {
        original: override?.original ?? exportOriginal,
        variantNames: override?.variantNames ?? selectedVariants,
        hasParameters: parameters.length > 0,
        documentName: health?.documentName || fileStem(target),
        autoLayout: autoLayoutOnExport,
        onProgress: setProgress,
        shouldCancel: () => cancelExport.current,
        onWarning: (msg) => notify('warn', msg),
        onError: (label, error) => notify('bad', `${label}：${error.message}`),
      })
      setLastExportJobs(result.jobs)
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

  return (
    <div className="flex h-full min-h-0 bg-canvas text-ink">
      <Sidebar
        view={view}
        partCount={parts.length}
        variantCount={project?.variants.length || 0}
        connected={Boolean(health)}
        documentName={health?.documentName || ''}
        bridgeVersion={bridge?.version || health?.version || ''}
        onView={setView}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          crumbs={[fileName, ...VIEW_CRUMBS[view]]}
          right={(
            <>
              <Button variant="outline" onClick={openSource}><FolderOpen className="size-3.5" />打开</Button>
              <Button variant="outline" disabled={!project} onClick={saveAs}>另存为</Button>
              <Button variant="outline" disabled={!sourcePath} onClick={() => void openInBambu(sourcePath)}><ExternalLink className="size-3.5" />在 Bambu 打开</Button>
              <Button variant="secondary" onClick={createFromModel}><FilePlus2 className="size-3.5" />从当前模型新建</Button>
            </>
          )}
        />
        <div className="min-h-0 flex-1">
          {view === 'overview' && (
            <OverviewPage
              project={project}
              sourcePath={sourcePath}
              health={health}
              healthError={healthError}
              partCount={parts.length}
              variantCount={project?.variants.length || 0}
              layoutStatus={layoutStatus}
              onOpen={openSource}
              onCreate={createFromModel}
              onOpenBambu={() => void openInBambu(sourcePath)}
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
              connected={Boolean(health?.hasDesign)}
              savingIntent={savingIntent}
              onAdoptIntent={adoptFusionIntent}
              onWriteIntent={writeFusionIntent}
              onOpen={openSource}
              onCreate={createFromModel}
            />
          )}
          {view === 'variants' && (
            <VariantsPage
              ready={Boolean(project)}
              connected={Boolean(health?.hasDesign)}
              includedNames={includedPartNames}
              parameters={parameters}
              variants={project?.variants || []}
              plateSize={plateSize}
              onAdd={() => {
                if (!project) return
                const parametersSeed = Object.fromEntries(parameters.map((parameter) => [parameter.name, parameter.expression]))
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
                const parametersSeed = Object.fromEntries(parameters.map((parameter) => [parameter.name, parameter.expression]))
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
              onCreate={createFromModel}
            />
          )}
          {view === 'export' && (
            <ExportPage
              ready={Boolean(project)}
              parametersReady={parameters.length > 0}
              parameters={parameters}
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
              lastJobs={lastExportJobs}
              onToggleAutoLayout={() => setAutoLayoutOnExport((v) => !v)}
              onToggleAutoOpenBambu={() => setAutoOpenBambu((v) => !v)}
              onToggleOriginal={() => setExportOriginal((current) => !current)}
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
                const names = parameters.length ? (project?.variants.map((variant) => variant.name) || []) : []
                const all = exportOriginal && names.every((name) => selectedVariants.includes(name))
                setExportOriginal(!all)
                setSelectedVariants(all ? [] : names)
              }}
              onExport={() => void runExport()}
              onCancel={() => { cancelExport.current = true }}
              onOpen={openSource}
              onCreate={createFromModel}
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
