import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, LayoutGrid } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/feedback'
import { Field, Input, Select } from '@/components/ui/input'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/panel'
import { SelectableCard } from '@/components/ui/selectable-card'
import { Page, PageFill, PageHeader } from '@/components/shell/page'
import { ModelViewer } from '@/components/viewer/model-viewer'
import { cn } from '@/lib/cn'
import { INTENT_KEY_LABELS, intentValueLabel, PART_TYPES, patternOptions, subtypeLabel } from '@/bambuLabels'
import type { IntentDiffItem, PrintIntentMap } from '../../threemf/intent'
import { extractProjectMeshes, plateSizeForPrinter, type LayoutStatus } from '../../threemf/layout'
import { listParts, printChoice, type Project3mf } from '../../threemf/package'

export type AlignRow = { key: string; status: string; label: string; meshName: string; path?: string; partId?: string }

type PartNode = { key: string; title: string; children?: { key: string; title: string }[] }

function layoutBadge(status: LayoutStatus): { label: string; tone: 'good' | 'warn' | 'quiet' } {
  if (status === 'auto') return { label: '自动摆放', tone: 'good' }
  if (status === 'manual') return { label: '手动摆放', tone: 'warn' }
  return { label: '未摆放', tone: 'quiet' }
}

function overrideChips(meta: Record<string, string>, subtype: string): string[] {
  const chips: string[] = []
  if (subtype && subtype !== 'normal_part') chips.push(subtypeLabel(subtype))
  if (meta.wall_loops) chips.push(`${meta.wall_loops}墙`)
  if (meta.sparse_infill_density) chips.push(meta.sparse_infill_density)
  if (meta.sparse_infill_pattern) chips.push(meta.sparse_infill_pattern)
  return chips
}

export function PartsPage(props: {
  project: Project3mf | null
  sourcePath?: string
  tree: PartNode[]
  selectedId: string
  selected: { subtype: string; metadata: Record<string, string> } | null
  alignment: AlignRow[]
  layoutStatus: LayoutStatus
  onSelect: (id: string) => void
  onSubtype: (subtype: string) => void
  onMeta: (key: string, value: string) => void
  including?: string
  onInclude: (path: string, meshName: string) => void
  onExclude: (path: string, partId: string) => void
  onDelete: (partId: string) => void
  onAutoLayout: () => void
  onOpenBambu: () => void
  designIntent?: PrintIntentMap
  fusionPath?: string
  fusionIntent?: PrintIntentMap
  intentDiff?: IntentDiffItem[]
  connected?: boolean
  savingIntent?: boolean
  onAdoptIntent?: () => void
  onWriteIntent?: (extras: { material_hint: string; print_note: string }) => void
  onOpen: () => void
  onCreate: () => void
}) {
  const [materialHint, setMaterialHint] = useState('')
  const [printNote, setPrintNote] = useState('')
  const [filter, setFilter] = useState<'all' | 'included' | 'fusion'>('all')

  useEffect(() => {
    setMaterialHint(props.fusionIntent?.material_hint || '')
    setPrintNote(props.fusionIntent?.print_note || '')
  }, [props.selectedId, props.fusionIntent?.material_hint, props.fusionIntent?.print_note])

  const docHint = [props.designIntent?.material_hint, props.designIntent?.print_note].filter(Boolean).join(' · ')
  const diffs = props.intentDiff || []

  const projectParts = useMemo(() => (props.project ? listParts(props.project) : []), [props.project])
  const partById = useMemo(() => new Map(projectParts.map((row) => [row.part.id, row])), [projectParts])
  const alignByPartId = useMemo(() => {
    const map = new Map<string, AlignRow>()
    props.alignment.forEach((row) => {
      if (row.partId) map.set(row.partId, row)
    })
    return map
  }, [props.alignment])

  const selectedName = props.selected?.metadata.name || partById.get(props.selectedId)?.part.metadata.name || ''
  const selectedObjectId = partById.get(props.selectedId)?.objectId || ''

  const meshes = useMemo(
    () => (props.project ? extractProjectMeshes(props.project) : []),
    [props.project],
  )
  const plateSize = useMemo(
    () => (props.project ? plateSizeForPrinter(printChoice(props.project).printerId) : ([256, 256] as [number, number])),
    [props.project],
  )

  const sidebarItems = useMemo(() => {
    const includedRows = projectParts.map((row) => {
      const aligned = alignByPartId.get(row.part.id)
      return {
        key: `part-${row.part.id}`,
        kind: 'part' as const,
        partId: row.part.id,
        name: row.part.metadata.name || row.part.id,
        status: aligned?.status || (props.connected ? '仅工程有' : '已纳入'),
        path: aligned?.path,
        chips: overrideChips(row.part.metadata, row.part.subtype),
      }
    })
    const fusionOnlyRows = props.alignment
      .filter((row) => row.status === '仅 Fusion 有')
      .map((row) => ({
        key: `fusion-${row.path || row.label}`,
        kind: 'fusion' as const,
        partId: '',
        name: row.meshName || row.label,
        status: '仅 Fusion 有',
        path: row.path || row.label,
        chips: [] as string[],
      }))
    const all = [...includedRows, ...fusionOnlyRows]
    if (filter === 'included') return includedRows
    if (filter === 'fusion') return fusionOnlyRows
    return all
  }, [alignByPartId, filter, projectParts, props.alignment, props.connected])

  const fusionOnlyCount = useMemo(
    () => props.alignment.filter((row) => row.status === '仅 Fusion 有').length,
    [props.alignment],
  )
  const badge = layoutBadge(props.layoutStatus)

  return (
    <Page>
      <PageHeader
        title="零件"
        description="左侧合并零件清单与 Fusion 对表，右侧上方实时查看热床排版，下方宽敞编辑打印参数与设计意图。"
        actions={props.project && (
          <>
            <Badge tone={badge.tone}>{badge.label}</Badge>
            <Button variant="outline" size="sm" onClick={props.onAutoLayout}>
              <LayoutGrid className="size-3.5" />
              自动放平摆放
            </Button>
            <Button variant="secondary" size="sm" disabled={!props.sourcePath} onClick={props.onOpenBambu}>
              <ExternalLink className="size-3.5" />
              在 Bambu 打开
            </Button>
          </>
        )}
      />
      <PageFill className="overflow-hidden">
        {!props.project ? (
          <EmptyState text="先打开工程" hint="打开或新建之后，零件和打印设置会出现在这里。" action={<><Button onClick={props.onOpen}>打开</Button><Button variant="accent" onClick={props.onCreate}>从当前模型新建</Button></>} />
        ) : (
          <div className="flex min-h-0 flex-1 gap-4">
            {/* Left master list: parts + Fusion alignment merged */}
            <Panel className="flex min-h-0 w-72 shrink-0 flex-col overflow-hidden">
              <PanelHeader
                title={`零件 (${projectParts.length})`}
                description={fusionOnlyCount > 0 ? `另有 ${fusionOnlyCount} 个未纳入` : '已与工程同步'}
              />
              <div className="flex items-center gap-1 border-b border-line px-3 py-2">
                {([
                  ['all', '全部'],
                  ['included', '已纳入'],
                  ['fusion', `仅 Fusion${fusionOnlyCount ? ` (${fusionOnlyCount})` : ''}`],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    className={cn(
                      'rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                      filter === key ? 'bg-panel-hi text-ink' : 'text-faint hover:text-muted',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
                {sidebarItems.length === 0 && (
                  <p className="px-2 py-6 text-center text-[12px] text-faint">当前筛选没有零件</p>
                )}
                {sidebarItems.map((item) => {
                  const active = item.kind === 'part' && props.selectedId === item.partId
                  const dotClass = item.status === '已对齐' || item.status === '已纳入'
                    ? 'bg-good'
                    : item.status === '仅 Fusion 有'
                      ? 'bg-warn'
                      : 'bg-faint'
                  return (
                    <SelectableCard
                      key={item.key}
                      selected={active}
                      disabled={item.kind !== 'part'}
                      onSelect={item.kind === 'part' && item.partId ? () => props.onSelect(item.partId) : undefined}
                      actions={(
                        <>
                          {item.status === '已对齐' && item.path && item.partId && (
                            <button
                              type="button"
                              disabled={Boolean(props.including)}
                              onClick={() => props.onExclude(item.path || '', item.partId)}
                              className="rounded px-1.5 py-0.5 text-[11px] text-faint transition-colors hover:bg-canvas hover:text-ink"
                            >
                              移出
                            </button>
                          )}
                          {item.status === '仅 Fusion 有' && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 px-2 text-[11px]"
                              disabled={Boolean(props.including)}
                              onClick={() => props.onInclude(item.path || item.name, item.name)}
                            >
                              {props.including === item.path ? '纳入中' : '纳入'}
                            </Button>
                          )}
                          {item.status === '仅工程有' && item.partId && (
                            <button
                              type="button"
                              onClick={() => props.onDelete(item.partId)}
                              className="rounded px-1.5 py-0.5 text-[11px] text-bad/80 transition-colors hover:bg-bad/15 hover:text-bad"
                            >
                              删除
                            </button>
                          )}
                        </>
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2 pt-0.5">
                        <span className={cn('size-2 shrink-0 rounded-full', dotClass)} title={item.status} />
                        <span className={cn('truncate text-[13px]', active ? 'font-medium text-ink' : 'text-ink/90')} title={item.name}>
                          {item.name}
                        </span>
                      </div>
                      {item.chips.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1 pl-4">
                          {item.chips.map((chip) => (
                            <span key={chip} className="rounded bg-canvas px-1.5 py-0.5 text-[10px] text-muted">
                              {chip}
                            </span>
                          ))}
                        </div>
                      )}
                      {item.status === '仅 Fusion 有' && (
                        <p className="mt-1 truncate pl-4 text-[11px] text-faint" title={item.path}>{item.path}</p>
                      )}
                    </SelectableCard>
                  )
                })}
              </div>
            </Panel>

            {/* Right main workspace: 3D preview on top + spacious 2-col editor below */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
              {docHint && (
                <div className="flex shrink-0 items-center gap-2 rounded-lg border border-line bg-panel px-3 py-1.5 text-[12px] text-muted">
                  <Badge tone="quiet">Fusion 设计提示</Badge>
                  <span className="truncate" title={docHint}>{docHint}</span>
                </div>
              )}

              <div className="h-[44%] min-h-[250px] shrink-0">
                <ModelViewer
                  parts={meshes}
                  selectedId={selectedObjectId}
                  selectedName={selectedName}
                  plateSize={plateSize}
                  showPlate
                  statusText={`热床 ${plateSize[0]}×${plateSize[1]} mm · ${badge.label}`}
                  emptyText="当前工程里没有可渲染的网格"
                />
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {!props.selected ? (
                  <Panel>
                    <PanelBody>
                      <p className="py-6 text-center text-[13px] text-faint">从左侧选择一个已纳入的零件来编辑打印设置。</p>
                    </PanelBody>
                  </Panel>
                ) : (
                  <div className="grid gap-4 pb-2 lg:grid-cols-2">
                    {/* Print overrides card */}
                    <Panel>
                      <PanelHeader
                        title={selectedName || '切片打印设置'}
                        description="修改后自动保存写回工程 3MF"
                        action={<Badge tone="quiet">{subtypeLabel(props.selected.subtype)}</Badge>}
                      />
                      <PanelBody className="grid gap-3.5 sm:grid-cols-2">
                        <Field label="零件类型">
                          <Select value={props.selected.subtype} onChange={(event) => props.onSubtype(event.target.value)}>
                            {PART_TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                          </Select>
                        </Field>
                        <Field label="墙层数">
                          <Input type="number" min={1} placeholder="跟随工程" value={props.selected.metadata.wall_loops || ''} onChange={(event) => props.onMeta('wall_loops', event.target.value)} />
                        </Field>
                        <Field label="顶部壳体层数">
                          <Input type="number" min={0} placeholder="跟随工程" value={props.selected.metadata.top_shell_layers || ''} onChange={(event) => props.onMeta('top_shell_layers', event.target.value)} />
                        </Field>
                        <Field label="底部壳体层数">
                          <Input type="number" min={0} placeholder="跟随工程" value={props.selected.metadata.bottom_shell_layers || ''} onChange={(event) => props.onMeta('bottom_shell_layers', event.target.value)} />
                        </Field>
                        <Field label="稀疏填充密度" hint="例如 25%">
                          <Input placeholder="跟随工程" value={props.selected.metadata.sparse_infill_density || ''} onChange={(event) => props.onMeta('sparse_infill_density', event.target.value)} />
                        </Field>
                        <Field label="稀疏填充图案">
                          <Select value={props.selected.metadata.sparse_infill_pattern || ''} onChange={(event) => props.onMeta('sparse_infill_pattern', event.target.value)}>
                            <option value="">跟随工程</option>
                            {patternOptions(props.selected.metadata.sparse_infill_pattern).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                          </Select>
                        </Field>
                      </PanelBody>
                    </Panel>

                    {/* Fusion intent card */}
                    <Panel>
                      <PanelHeader
                        title="Fusion 设计意图"
                        description={props.fusionPath || '未与 Fusion 零件对齐'}
                        action={props.fusionPath && (
                          <Badge tone={diffs.length > 0 ? 'warn' : 'good'}>
                            {diffs.length > 0 ? `${diffs.length} 项差异` : '已同步'}
                          </Badge>
                        )}
                      />
                      <PanelBody className="space-y-3.5">
                        {!props.fusionPath ? (
                          <p className="text-[12px] text-faint">连接 Fusion 并将此零件对齐后，可直接对比、采纳或写回打印意图属性。</p>
                        ) : (
                          <>
                            {diffs.length > 0 && (
                              <div className="space-y-2 rounded-lg border border-warn/35 bg-warn/10 p-2.5 text-[12px] text-warn">
                                <ul className="space-y-1">
                                  {diffs.map((item) => (
                                    <li key={item.key}>
                                      {INTENT_KEY_LABELS[item.key] || item.key}：Fusion {intentValueLabel(item.key, item.fusionValue)} / 当前 {intentValueLabel(item.key, item.projectValue)}
                                    </li>
                                  ))}
                                </ul>
                                <Button size="sm" variant="outline" className="w-full" onClick={props.onAdoptIntent}>从 Fusion 采纳</Button>
                              </div>
                            )}
                            <Field label="推荐耗材" hint="仅存 Fusion">
                              <Input placeholder="例如 PETG" value={materialHint} onChange={(event) => setMaterialHint(event.target.value)} />
                            </Field>
                            <Field label="打印备注" hint="仅存 Fusion">
                              <textarea
                                rows={3}
                                placeholder="例如 侧躺打印，零支撑，注意朝向"
                                value={printNote}
                                onChange={(event) => setPrintNote(event.target.value)}
                                className="w-full resize-y rounded-lg border border-line bg-canvas px-3 py-2 text-[13px] leading-relaxed text-ink placeholder:text-faint focus:border-accent focus:outline-none"
                              />
                            </Field>
                            <Button
                              size="sm"
                              variant="outline"
                              className="w-full"
                              disabled={!props.connected || Boolean(props.savingIntent)}
                              onClick={() => props.onWriteIntent?.({ material_hint: materialHint, print_note: printNote })}
                            >
                              {props.savingIntent ? '写回中...' : '写回 Fusion'}
                            </Button>
                          </>
                        )}
                      </PanelBody>
                    </Panel>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </PageFill>
    </Page>
  )
}
