import { Archive, Boxes, Download, ExternalLink, FolderInput, FolderOpen, Link2, Play, Power, SlidersHorizontal } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState, KeyValue, Notice, Stat } from '@/components/ui/feedback'
import { Field, Select } from '@/components/ui/input'
import { NavCard, NavCardGrid } from '@/components/ui/nav-card'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/panel'
import { Page, PageHeader, PageScroll } from '@/components/shell/page'
import type { FusionDocumentInfo } from '@/bridge'
import type { LibraryEntry } from '@/lib/project-library'
import type { View } from '@/lib/views'
import type { BindCandidate, FusionBindingState } from '../../core/workflow'
import type { LayoutStatus } from '../../threemf/layout'
import type { Project3mf } from '../../threemf/package'
import { printChoice } from '../../threemf/package'
import { BED_TYPES, PRINTERS, filamentsFor, processesFor, type FilamentPreset, type PrintPatch } from '../../threemf/presets'

function withCurrent(options: string[], current: string): string[] {
  if (!current || options.includes(current)) return options
  return [current, ...options]
}

function filamentGroups(filaments: FilamentPreset[], current: string): Array<[string, FilamentPreset[]]> {
  const rows = current && !filaments.some((filament) => filament.id === current)
    ? [{ id: current, type: '当前', vendor: '', filamentId: '', printers: [] }, ...filaments]
    : filaments
  const groups = new Map<string, FilamentPreset[]>()
  for (const filament of rows) {
    const list = groups.get(filament.type) ?? []
    list.push(filament)
    groups.set(filament.type, list)
  }
  return [...groups]
}

function layoutLabel(status: LayoutStatus): { value: string; tone: 'good' | 'warn' | undefined; detail: string } {
  if (status === 'auto') return { value: '自动摆放', tone: 'good', detail: '已放平并排版到热床' }
  if (status === 'manual') return { value: '手动摆放', tone: 'warn', detail: '保留 Bambu Studio 手动布局' }
  return { value: '未摆放', tone: undefined, detail: '导出时将自动放平并排版' }
}

function fusionStat(binding: FusionBindingState): { value: string; tone: 'good' | 'warn' | undefined; detail: string } {
  switch (binding.status) {
    case 'active': {
      const ver = binding.openMatch?.versionNumber != null ? ` v${binding.openMatch.versionNumber}` : ''
      return { value: '已对齐', tone: 'good', detail: `${binding.openMatch?.name || binding.boundDoc?.documentName || ''}${ver}` }
    }
    case 'background': {
      const ver = binding.openMatch?.versionNumber != null ? ` v${binding.openMatch.versionNumber}` : ''
      return { value: '后台已开', tone: 'good', detail: `${binding.openMatch?.name || ''}${ver}（不抢焦点）` }
    }
    case 'closed':
      return {
        value: '未打开',
        tone: 'warn',
        detail: binding.isMismatch
          ? `Fusion 当前是「${binding.activeDoc?.name || '其它文档'}」`
          : `绑定文档「${binding.boundDoc?.documentName || ''}」未打开`,
      }
    case 'unbound':
      return {
        value: '未绑定',
        tone: 'warn',
        detail: binding.activeDoc?.name ? `Fusion 当前：${binding.activeDoc.name}` : '点下方按钮绑定到 Fusion 设计',
      }
    default:
      return {
        value: '离线模式',
        tone: undefined,
        detail: binding.boundDoc ? `已绑「${binding.boundDoc.documentName}」` : '可直接浏览与编辑配方',
      }
  }
}

export function OverviewPage(props: {
  project: Project3mf | null
  sourcePath: string
  workspaceDir: string
  inWorkspace: boolean
  binding: FusionBindingState
  bindCandidates: BindCandidate[]
  alignedCount: number
  partCount: number
  variantCount: number
  layoutStatus: LayoutStatus
  library: LibraryEntry[]
  f3dExists: boolean
  autoBackupF3d: boolean
  backingUpF3d: boolean
  busyDocAction: boolean
  closeWarning: string
  onToggleAutoBackupF3d: () => void
  onSelectProject: (path: string) => void
  onOpen: () => void
  onCreate: (targetDoc?: FusionDocumentInfo) => void
  onOpenBambu: () => void
  onRevealProjectFolder: () => void
  onImportToWorkspace: () => void
  onLaunchFusion: () => void
  onOpenBoundInFusion: (useF3dFallback?: boolean) => void
  onCloseBoundInFusion: (forceDiscard?: boolean) => void
  onDismissCloseWarning: () => void
  onBindToDoc: (doc: FusionDocumentInfo) => void
  onBackupF3d: () => void
  onView: (view: View) => void
  onPrint: (patch: PrintPatch) => void
}) {
  const savedOpenDocs = props.binding.openDocuments.filter((doc) => Boolean(doc.id && doc.hasDesign))
  const [selectedBindId, setSelectedBindId] = useState('')

  useEffect(() => {
    const preferred = props.bindCandidates[0]?.doc.id
      || props.binding.activeDoc?.id
      || savedOpenDocs[0]?.id
      || ''
    if (!selectedBindId || !savedOpenDocs.some((doc) => doc.id === selectedBindId)) {
      setSelectedBindId(preferred)
    }
  }, [props.bindCandidates, props.binding.activeDoc?.id, savedOpenDocs, selectedBindId])

  const choice = props.project ? printChoice(props.project) : null
  const printers = choice ? withCurrent(PRINTERS.map((printer) => printer.id), choice.printerId) : []
  const processes = choice ? withCurrent(processesFor(choice.printerId), choice.processId) : []
  const filaments = choice ? filamentsFor(choice.printerId) : []
  const beds = choice ? withCurrent([...BED_TYPES], choice.bed) : []
  const layout = layoutLabel(props.layoutStatus)
  const fusion = fusionStat(props.binding)
  const partsDetail = props.binding.canOperateOnFusion
    ? `${props.alignedCount}/${props.partCount} 已对齐`
    : `离线配方（${props.partCount} 件）`

  const sf = props.project?.sourceFusion
  const cloudVersion = props.binding.openMatch?.versionNumber ?? null
  const backupVersion = sf?.lastBackedUpVersion ?? null
  const f3dOutdated = cloudVersion !== null && backupVersion !== null && cloudVersion > backupVersion
  const f3dBadge = props.f3dExists
    ? f3dOutdated
      ? { label: `云端有新版本 v${cloudVersion}`, tone: 'warn' as const }
      : { label: backupVersion !== null ? `已备份 v${backupVersion}` : '已有本地备份', tone: 'good' as const }
    : { label: '尚未备份', tone: 'quiet' as const }

  const candidateById = new Map(props.bindCandidates.map((item) => [item.doc.id, item]))
  const selectedBindDoc = savedOpenDocs.find((doc) => doc.id === selectedBindId) || null

  return (
    <Page>
      <PageHeader
        title="概览"
        description="平时只开本工具即可管理工作目录里的全部项目、打印配方、变体与导出；需要计算新参数或改模型时再联动 Fusion。"
        actions={props.project && (
          <>
            <Button variant="outline" disabled={!props.sourcePath} onClick={props.onRevealProjectFolder}>
              <FolderOpen className="size-3.5" />
              打开项目目录
            </Button>
            <Button variant="accent" disabled={!props.sourcePath} onClick={props.onOpenBambu}>
              <ExternalLink className="size-3.5" />
              在 Bambu Studio 打开
            </Button>
          </>
        )}
      />
      <PageScroll className="space-y-4">
        {!props.project ? (
          <div className="space-y-4">
            <EmptyState
              text="还没有打开工程"
              hint={props.workspaceDir
                ? `所有新建与收入的项目都会统一存放在工作目录 ${props.workspaceDir} 下，按项目独立建文件夹管理。`
                : '从左侧项目库切换已有工程，或连接 Fusion 新建一份配套的 3MF 工程。'}
              action={(
                <>
                  {savedOpenDocs.map((doc) => (
                    <Button key={doc.id} variant="accent" onClick={() => props.onCreate(doc)}>
                      为「{doc.name}」创建项目
                    </Button>
                  ))}
                  <Button variant="outline" onClick={props.onOpen}>打开外部 3MF</Button>
                  {props.binding.status === 'offline' && (
                    <Button variant="outline" onClick={props.onLaunchFusion}>
                      <Play className="size-3.5" />
                      启动 Fusion
                    </Button>
                  )}
                </>
              )}
            />
            {props.library.length > 0 && (
              <Panel>
                <PanelHeader title="最近项目" description={`${props.library.length} 个已登记工程`} />
                <PanelBody className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {props.library.slice(0, 6).map((entry) => (
                    <button
                      key={entry.sourcePath}
                      type="button"
                      onClick={() => props.onSelectProject(entry.sourcePath)}
                      className="flex items-start gap-2.5 rounded-lg border border-line bg-surface p-3 text-left transition-colors hover:border-line-hi hover:bg-panel-hi"
                    >
                      <FolderOpen className="mt-0.5 size-4 shrink-0 text-accent-hi" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-ink">{entry.name}</div>
                        <div className="mt-0.5 truncate text-[11px] text-faint" title={entry.sourcePath}>
                          {entry.documentName ? `Fusion: ${entry.documentName}` : entry.sourcePath}
                        </div>
                      </div>
                    </button>
                  ))}
                </PanelBody>
              </Panel>
            )}
          </div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Stat label="Fusion 联动" value={fusion.value} tone={fusion.tone} detail={fusion.detail} />
              <Stat label="零件" value={String(props.partCount)} detail={partsDetail} />
              <Stat label="变体" value={String(props.variantCount)} detail="标星参数的一组取值" />
              <Stat label="热床排版" value={layout.value} tone={layout.tone} detail={layout.detail} />
            </div>

            <NavCardGrid>
              <NavCard icon={Boxes} title="零件" description="3D 预览、零件类型、壳体与填充、设计意图" onClick={() => props.onView('parts')} />
              <NavCard icon={SlidersHorizontal} title="变体" description="纵向编辑参数、微调按钮、实时 3D 预览" onClick={() => props.onView('variants')} />
              <NavCard icon={Download} title="导出" description="复用已就绪变体，或联动 Fusion 批量导出" onClick={() => props.onView('export')} />
            </NavCardGrid>

            {/* Fusion lifecycle + offline .f3d backup panel */}
            <Panel>
              <PanelHeader
                title="Fusion 联动与离线备份"
                description="新建项目与匹配唯一的旧工程会自动绑定；不会自动保存 Fusion 文档；本地 .f3d 仅作单向归档备份。"
                action={<Badge tone={f3dBadge.tone}>{f3dBadge.label}</Badge>}
              />
              <PanelBody className="space-y-3">
                {props.closeWarning && (
                  <Notice
                    tone="warn"
                    text={(
                      <div className="space-y-2">
                        <div>{props.closeWarning}</div>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" variant="destructive" disabled={props.busyDocAction} onClick={() => props.onCloseBoundInFusion(true)}>
                            放弃修改并强制关闭
                          </Button>
                          <Button size="sm" variant="outline" onClick={props.onDismissCloseWarning}>
                            取消
                          </Button>
                        </div>
                      </div>
                    )}
                  />
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <KeyValue
                    label="绑定文档"
                    value={sf?.documentName
                      ? `${sf.documentName}${sf.projectName ? `（${sf.projectName}${sf.folderName ? ` / ${sf.folderName}` : ''}）` : ''}`
                      : '尚未绑定 Fusion 文档'}
                  />
                  <KeyValue
                    label="当前状态"
                    value={props.binding.status === 'active'
                      ? `Fusion 正在前台编辑${cloudVersion !== null ? ` · v${cloudVersion}` : ''}`
                      : props.binding.status === 'background'
                        ? `Fusion 后台标签页已打开${cloudVersion !== null ? ` · v${cloudVersion}` : ''}`
                        : props.binding.status === 'closed'
                          ? `未打开${props.binding.activeDoc?.name ? `（当前活动：${props.binding.activeDoc.name}）` : ''}`
                          : props.binding.status === 'unbound'
                            ? (props.binding.activeDoc?.name ? `Fusion 当前：${props.binding.activeDoc.name}` : 'Fusion 已连接但未打开设计')
                            : 'Fusion 未启动（离线模式）'}
                  />
                  <KeyValue
                    label=".f3d 备份"
                    value={sf?.f3dFile ? `${sf.f3dFile}${sf.lastBackedUpAt ? ` · ${sf.lastBackedUpAt.slice(0, 16).replace('T', ' ')}` : ''}` : '同目录自动命名'}
                    mono={Boolean(sf?.f3dFile)}
                  />
                  <label className="flex cursor-pointer items-center gap-2 text-[12px] text-ink">
                    <Checkbox checked={props.autoBackupF3d} onChange={props.onToggleAutoBackupF3d} />
                    <span>导出时按版本增量更新 .f3d 离线备份</span>
                  </label>
                </div>

                {/* Explicit bind / rebind bar for all saved open Fusion docs */}
                {savedOpenDocs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface/60 px-3 py-2">
                    <Link2 className="size-3.5 shrink-0 text-faint" />
                    <span className="text-[12px] text-muted">
                      {props.binding.status === 'unbound' ? '选择要绑定的 Fusion 文档：' : '切换绑定：'}
                    </span>
                    <Select
                      className="h-8 max-w-sm flex-1 text-[12px]"
                      value={selectedBindId}
                      onChange={(event) => setSelectedBindId(event.target.value)}
                    >
                      {savedOpenDocs.map((doc) => {
                        const hit = candidateById.get(doc.id)
                        const matchNote = hit && hit.totalParts > 0 ? ` · 匹配 ${hit.alignedParts}/${hit.totalParts} 零件` : ''
                        const posNote = doc.isActive ? ' · 前台' : ' · 后台'
                        return (
                          <option key={doc.id} value={doc.id}>
                            {doc.name}{posNote}{matchNote}
                          </option>
                        )
                      })}
                    </Select>
                    <Button
                      size="sm"
                      variant={props.binding.status === 'unbound' ? 'accent' : 'outline'}
                      disabled={!selectedBindDoc || selectedBindDoc.id === sf?.documentId}
                      onClick={() => selectedBindDoc && props.onBindToDoc(selectedBindDoc)}
                    >
                      {props.binding.status === 'unbound' ? '绑定到此文档' : '改绑到此文档'}
                    </Button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {props.binding.status === 'offline' && (
                    <Button size="sm" variant="accent" onClick={props.onLaunchFusion}>
                      <Play className="size-3.5" />
                      启动 Fusion
                    </Button>
                  )}
                  {props.binding.status === 'closed' && (
                    <>
                      <Button size="sm" variant="accent" disabled={props.busyDocAction} onClick={() => props.onOpenBoundInFusion(false)}>
                        <ExternalLink className="size-3.5" />
                        在 Fusion 中打开
                      </Button>
                      {props.f3dExists && (
                        <Button size="sm" variant="outline" disabled={props.busyDocAction} onClick={() => props.onOpenBoundInFusion(true)}>
                          从本地 .f3d 应急打开
                        </Button>
                      )}
                    </>
                  )}
                  {props.binding.status === 'background' && (
                    <Button size="sm" variant="secondary" disabled={props.busyDocAction} onClick={() => props.onOpenBoundInFusion(false)}>
                      <ExternalLink className="size-3.5" />
                      切到 Fusion 前台
                    </Button>
                  )}
                  {(props.binding.status === 'active' || props.binding.status === 'background') && (
                    <>
                      <Button size="sm" variant="outline" disabled={props.backingUpF3d || props.binding.openMatch?.hasExternalRefs} onClick={props.onBackupF3d}>
                        <Archive className="size-3.5" />
                        {props.backingUpF3d ? '备份中...' : '立即备份 .f3d'}
                      </Button>
                      <Button size="sm" variant="outline" disabled={props.busyDocAction} onClick={() => props.onCloseBoundInFusion(false)}>
                        <Power className="size-3.5" />
                        在 Fusion 中关闭
                      </Button>
                    </>
                  )}
                </div>
                {props.binding.openMatch?.hasExternalRefs && (
                  <p className="text-[11px] text-warn">当前设计包含外部链接组件，Fusion 要求导出 .f3z，暂不支持单文件 .f3d 备份。</p>
                )}
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader
                title="当前工程"
                description={props.inWorkspace ? '位于工作目录内统一管理' : '位于工作目录外的外部文件'}
                action={(
                  <div className="flex items-center gap-2">
                    {!props.inWorkspace && props.workspaceDir && (
                      <Button size="sm" variant="secondary" onClick={props.onImportToWorkspace}>
                        <FolderInput className="size-3.5" />
                        收入工作目录
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={props.onRevealProjectFolder}>
                      <FolderOpen className="size-3.5" />
                      打开文件夹
                    </Button>
                  </div>
                )}
              />
              <PanelBody className="space-y-4">
                <KeyValue label="工程路径" value={props.sourcePath} mono />
                {props.workspaceDir && (
                  <KeyValue label="工作目录" value={props.workspaceDir} mono />
                )}
                {choice?.editable ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="打印机" hint="选项来自 Bambu Studio 的系统预设。写入的是预设名称，打开时由已安装的 Bambu Studio 套用。">
                      <Select value={choice.printerId} onChange={(event) => props.onPrint({ printerId: event.target.value })}>
                        {printers.map((id) => <option key={id} value={id}>{id}</option>)}
                      </Select>
                    </Field>
                    <Field label="工艺">
                      <Select value={choice.processId} onChange={(event) => props.onPrint({ processId: event.target.value })}>
                        {processes.map((id) => <option key={id} value={id}>{id}</option>)}
                      </Select>
                    </Field>
                    <Field label="耗材" hint={choice.filamentCount > 1 ? `这份工程里有 ${choice.filamentCount} 种耗材。改选后会改成上面这一种。` : undefined}>
                      <Select value={choice.filamentId} onChange={(event) => props.onPrint({ filamentId: event.target.value })}>
                        {filamentGroups(filaments, choice.filamentId).map(([type, rows]) => (
                          <optgroup key={type} label={type}>
                            {rows.map((filament) => <option key={filament.id} value={filament.id}>{filament.id}</option>)}
                          </optgroup>
                        ))}
                      </Select>
                    </Field>
                    <Field label="热床">
                      <Select value={choice.bed} onChange={(event) => props.onPrint({ bed: event.target.value })}>
                        {beds.map((bed) => <option key={bed} value={bed}>{bed}</option>)}
                      </Select>
                    </Field>
                  </div>
                ) : (
                  <p className="text-xs text-faint">这份工程有多套耗材或喷嘴，当前不在界面里改打印预设。</p>
                )}
              </PanelBody>
            </Panel>
          </>
        )}
      </PageScroll>
    </Page>
  )
}
