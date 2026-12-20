import type { LucideIcon } from 'lucide-react'
import { Boxes, Cable, Download, FolderCog, FolderOpen, LayoutDashboard, LoaderCircle, SlidersHorizontal, X } from 'lucide-react'
import { StatusDot } from '@/components/ui/badge'
import { cn } from '@/lib/cn'
import { folderBaseName, normalizeLibraryPath, type LibraryEntry } from '@/lib/project-library'
import { parentDir } from '../../../threemf/paths'
import type { View } from '@/lib/views'

type NavItem = { id: View; label: string; icon: LucideIcon; count?: number }

export function Sidebar(props: {
  view: View
  partCount: number
  variantCount: number
  connected: boolean
  openDocCount: number
  bridgeVersion: string
  workspaceDir: string
  library: LibraryEntry[]
  openDocIds: string[]
  currentSourcePath: string
  switchingPath?: string
  onSelectProject: (sourcePath: string) => void
  onRemoveProject: (sourcePath: string) => void
  onOpenProject: () => void
  onOpenWorkspaceDir: () => void
  onChangeWorkspaceDir: () => void
  onRevealProjectDir: (folderPath: string) => void
  onView: (view: View) => void
}) {
  const groups: { label: string; items: NavItem[] }[] = [
    {
      label: '工作区',
      items: [
        { id: 'overview', label: '概览', icon: LayoutDashboard },
        { id: 'parts', label: '零件', icon: Boxes, count: props.partCount },
        { id: 'variants', label: '变体', icon: SlidersHorizontal, count: props.variantCount },
        { id: 'export', label: '导出', icon: Download },
      ],
    },
    { label: '连接', items: [{ id: 'link', label: 'Fusion', icon: Cable }] },
  ]
  const currentKey = props.currentSourcePath ? normalizeLibraryPath(props.currentSourcePath) : ''
  const switchingKey = props.switchingPath ? normalizeLibraryPath(props.switchingPath) : ''
  const openSet = new Set(props.openDocIds.filter(Boolean))
  const wsName = folderBaseName(props.workspaceDir)

  return (
    <aside className="flex w-[248px] shrink-0 flex-col border-r border-line bg-surface">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <img src="/logo.svg" alt="" className="size-7 shrink-0 rounded-lg ring-1 ring-white/10" />
        <span className="min-w-0 truncate text-[13px] font-semibold tracking-tight">FusionBambu3mf</span>
      </div>
      <nav className="min-h-0 flex-1 space-y-4 overflow-y-auto p-2.5">
        <div>
          <div className="mb-1 flex items-center justify-between gap-1 px-1.5">
            <span className="text-[11px] font-medium tracking-wide text-faint uppercase">项目库</span>
            <button
              type="button"
              onClick={props.onOpenProject}
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[10px] text-faint transition-colors hover:bg-panel-hi hover:text-ink"
              title="打开外部 3MF 工程"
            >
              <FolderOpen className="size-3" />
              打开外部
            </button>
          </div>
          {props.workspaceDir && (
            <div
              className="mb-1.5 flex items-center gap-1 rounded-md border border-line/70 bg-canvas/50 px-2 py-1 text-[10px] text-faint"
              title={`工作目录：${props.workspaceDir}`}
            >
              <button
                type="button"
                onClick={props.onOpenWorkspaceDir}
                className="flex min-w-0 flex-1 items-center gap-1 text-left transition-colors hover:text-ink"
                title={`在资源管理器中打开：${props.workspaceDir}`}
              >
                <FolderOpen className="size-3 shrink-0 text-accent-hi" />
                <span className="truncate font-mono">{wsName}</span>
              </button>
              <button
                type="button"
                onClick={props.onChangeWorkspaceDir}
                className="shrink-0 rounded p-0.5 transition-colors hover:bg-panel-hi hover:text-ink"
                title="更换工作目录"
              >
                <FolderCog className="size-3" />
              </button>
            </div>
          )}
          {props.library.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line/80 px-2.5 py-2 text-[11px] text-faint">
              点顶部或右上角按钮，可在工作目录中一键创建项目
            </div>
          ) : (
            <div className="max-h-48 space-y-0.5 overflow-y-auto">
              {props.library.map((entry) => {
                const entryKey = normalizeLibraryPath(entry.sourcePath)
                const isSwitching = Boolean(switchingKey) && entryKey === switchingKey
                const active = switchingKey ? isSwitching : (Boolean(currentKey) && entryKey === currentKey)
                const inFusion = Boolean(entry.documentId && openSet.has(entry.documentId))
                const dirPath = entry.folderPath || parentDir(entry.sourcePath)
                return (
                  <div
                    key={entryKey}
                    className={cn(
                      'group flex items-center gap-1 rounded-lg px-2 py-1.5 text-[12px] transition-colors',
                      active ? 'bg-panel-hi font-medium text-ink' : 'text-muted hover:bg-panel-hi/70 hover:text-ink',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => props.onSelectProject(entry.sourcePath)}
                      title={`${entry.sourcePath}${inFusion ? '\nFusion 中已打开' : ''}${entry.inWorkspace === false ? '\n（位于工作目录外）' : ''}`}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      {isSwitching ? (
                        <LoaderCircle className="size-3 shrink-0 animate-spin text-accent-hi" />
                      ) : (
                        <span className={cn('size-1.5 shrink-0 rounded-full', inFusion ? 'bg-good' : 'bg-faint/60')} />
                      )}
                      <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                      {entry.hasF3d && (
                        <span className="shrink-0 rounded bg-canvas px-1 py-px text-[9px] text-faint">f3d</span>
                      )}
                      {entry.inWorkspace === false && (
                        <span className="shrink-0 rounded bg-warn/15 px-1 py-px text-[9px] text-warn">外部</span>
                      )}
                    </button>
                    {dirPath && (
                      <button
                        type="button"
                        title={`打开项目文件夹：${dirPath}`}
                        onClick={() => props.onRevealProjectDir(dirPath)}
                        className="shrink-0 rounded p-0.5 text-faint opacity-0 transition-opacity hover:bg-canvas hover:text-ink group-hover:opacity-100"
                      >
                        <FolderOpen className="size-3" />
                      </button>
                    )}
                    {entry.inWorkspace === false && (
                      <button
                        type="button"
                        title="从项目库移出（不删除磁盘文件）"
                        onClick={() => props.onRemoveProject(entry.sourcePath)}
                        className="shrink-0 rounded p-0.5 text-faint opacity-0 transition-opacity hover:bg-canvas hover:text-ink group-hover:opacity-100"
                      >
                        <X className="size-3" />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
        {groups.map((group) => (
          <div key={group.label}>
            <div className="mb-1 px-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{group.label}</div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon
                const active = props.view === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => props.onView(item.id)}
                    className={cn(
                      'flex h-9 w-full items-center gap-2.5 rounded-lg px-2 text-[13px] transition-colors',
                      active ? 'bg-panel-hi font-medium text-ink' : 'text-muted hover:bg-panel-hi hover:text-ink',
                    )}
                  >
                    <Icon className={cn('size-4 shrink-0', active ? 'text-accent-hi' : 'text-faint')} />
                    <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                    {item.count ? <span className="tnum text-[11px] text-faint">{item.count}</span> : null}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </nav>
      <div className="shrink-0 space-y-1 border-t border-line p-3">
        <div className="flex items-center gap-2 px-1.5 text-[12px]">
          <StatusDot tone={props.connected ? 'good' : 'warn'} />
          <span className="min-w-0 flex-1 truncate text-muted">
            {props.connected ? `Fusion 已连接 · ${props.openDocCount} 个文档` : 'Fusion 离线'}
          </span>
        </div>
        <div className="flex items-center justify-between px-1.5 text-[11px] text-faint">
          <span>桥</span>
          <span className="font-mono">{props.bridgeVersion || '—'}</span>
        </div>
      </div>
    </aside>
  )
}
