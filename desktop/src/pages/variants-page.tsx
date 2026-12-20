import { useMemo, useState } from 'react'
import { Copy, Download, Minus, Plus, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState, Notice } from '@/components/ui/feedback'
import { Input } from '@/components/ui/input'
import { Panel, PanelHeader } from '@/components/ui/panel'
import { SelectableCard } from '@/components/ui/selectable-card'
import { Page, PageFill, PageHeader } from '@/components/shell/page'
import { ModelViewer } from '@/components/viewer/model-viewer'
import { computeVariantOverrides, useVariantPreview } from '@/hooks/use-variant-preview'
import { cn } from '@/lib/cn'
import type { ParameterInfo } from '@/bridge'
import { autoLayoutMeshParts, extractProjectMeshes } from '../../threemf/layout'
import type { Project3mf, VariantRecord } from '../../threemf/package'

const BASE_KEY = '__base__'

function parseNumericExpr(expr: string): { value: number; unit: string; step: number } | null {
  const m = expr.trim().match(/^(-?\d+(?:\.\d+)?)\s*([a-zA-Z°%]*)$/)
  if (!m) return null
  const value = Number(m[1])
  if (!Number.isFinite(value)) return null
  const unit = m[2]
  const abs = Math.abs(value)
  const step = unit === '' ? 1 : abs >= 50 ? 5 : abs >= 10 ? 1 : 0.5
  return { value, unit, step }
}

function formatNumericExpr(value: number, unit: string): string {
  const cleaned = Math.round(value * 1000) / 1000
  return unit ? `${cleaned} ${unit}` : String(cleaned)
}

function countChanged(variant: VariantRecord, parameters: ParameterInfo[]): number {
  let n = 0
  for (const p of parameters) {
    const v = variant.parameters[p.name]
    if (v !== undefined && v.trim() !== '' && v.trim() !== p.expression.trim()) {
      n += 1
    }
  }
  return n
}

export function VariantsPage(props: {
  project: Project3mf | null
  ready: boolean
  connected: boolean
  expectedDocumentId?: string
  includedNames: string[]
  parameters: ParameterInfo[]
  variants: VariantRecord[]
  plateSize: [number, number]
  onEnsureFusion?: () => void
  onAdd: () => void
  onRename: (index: number, name: string) => void
  onParam: (index: number, name: string, value: string) => void
  onResetVariant: (index: number) => void
  onCopy: (index: number) => void
  onDelete: (index: number) => void
  onExportOne: (variantName: string) => void
  onOpen: () => void
  onCreate: () => void
}) {
  const [selectedKey, setSelectedKey] = useState<string>(BASE_KEY)
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [autoPreview, setAutoPreview] = useState(true)
  const [includeExcluded, setIncludeExcluded] = useState(false)
  const [viewMode, setViewMode] = useState<'assembly' | 'plate'>('assembly')

  // Keep selectedKey valid when variants are added/deleted
  const selectedIndex = useMemo(() => {
    if (selectedKey === BASE_KEY) return -1
    const idx = Number(selectedKey)
    if (Number.isInteger(idx) && idx >= 0 && idx < props.variants.length) return idx
    return props.variants.length > 0 ? 0 : -1
  }, [props.variants.length, selectedKey])

  const selectedVariant = selectedIndex >= 0 ? props.variants[selectedIndex] : null

  const effectiveParams = useMemo(
    () => computeVariantOverrides(selectedVariant ? selectedVariant.parameters : null, props.parameters),
    [props.parameters, selectedVariant],
  )

  const baselineSignature = useMemo(
    () => JSON.stringify(props.parameters.map((p) => [p.name, p.expression])),
    [props.parameters],
  )

  const preview = useVariantPreview({
    enabled: props.ready && autoPreview,
    connected: props.connected,
    expectedDocumentId: props.expectedDocumentId,
    overrides: effectiveParams,
    cacheResetKey: baselineSignature,
    debounceMs: 380,
  })

  const fallbackMeshes = useMemo(
    () => (props.project ? extractProjectMeshes(props.project) : []),
    [props.project],
  )

  const includedSet = useMemo(() => new Set(props.includedNames), [props.includedNames])

  const activeMeshes = props.connected ? preview.parts : fallbackMeshes

  const excludedCount = useMemo(() => {
    if (!props.connected || !preview.parts.length || includedSet.size === 0) return 0
    return preview.parts.filter((part) => !includedSet.has(part.name)).length
  }, [includedSet, preview.parts, props.connected])

  const filteredParts = useMemo(() => {
    if (!activeMeshes.length) return []
    if (!props.connected || includeExcluded || includedSet.size === 0) return activeMeshes
    const kept = activeMeshes.filter((part) => includedSet.has(part.name))
    return kept.length > 0 ? kept : activeMeshes
  }, [activeMeshes, includeExcluded, includedSet, props.connected])

  const displayedParts = useMemo(() => {
    if (!filteredParts.length) return []
    if (viewMode === 'plate') return autoLayoutMeshParts(filteredParts, props.plateSize, 8)
    return filteredParts
  }, [filteredParts, props.plateSize, viewMode])

  const visibleDiffs = useMemo(() => {
    if (includeExcluded || includedSet.size === 0) return preview.partDiffs
    return preview.partDiffs.filter((d) => includedSet.has(d.name))
  }, [includeExcluded, includedSet, preview.partDiffs])

  const visibleParameters = useMemo(() => {
    if (!selectedVariant || !onlyChanged) return props.parameters
    return props.parameters.filter((p) => {
      const val = selectedVariant.parameters[p.name]
      return val !== undefined && val.trim() !== '' && val.trim() !== p.expression.trim()
    })
  }, [onlyChanged, props.parameters, selectedVariant])

  const outputFileName = selectedVariant
    ? `${selectedVariant.name || '未命名'}.3mf`.replace(/[<>:"/\\|?*]/g, '_')
    : ''

  return (
    <Page>
      <PageHeader
        title="变体"
        description="左侧切换变体，中间纵向编辑参数并带中文说明与微调按钮，右侧毫秒级 Fusion displayMeshes 实时 3D 预览。"
        actions={<Button variant="accent" disabled={!props.ready} onClick={() => { props.onAdd(); setSelectedKey(String(props.variants.length)) }}>添加变体</Button>}
      />
      <PageFill className="overflow-hidden">
        {!props.ready ? (
          <EmptyState text="先打开工程" hint="变体保存在工程里，在这里增删即可。" action={<><Button onClick={props.onOpen}>打开</Button><Button variant="accent" onClick={props.onCreate}>从当前模型新建</Button></>} />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            {!props.parameters.length && <Notice text="当前设计没有标星参数，不能按变体导出。" />}
            <div className="flex min-h-0 flex-1 gap-4">
              {/* Left: variant list */}
              <Panel className="flex min-h-0 w-56 shrink-0 flex-col overflow-hidden">
                <PanelHeader title="变体清单" description={`${props.variants.length} 个变体`} />
                <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
                  <SelectableCard
                    selected={selectedIndex === -1}
                    onSelect={() => setSelectedKey(BASE_KEY)}
                  >
                    <span className="block text-[13px] font-medium">原始模型（基准）</span>
                    <span className="mt-0.5 block text-[11px] text-faint">Fusion 当前参数</span>
                  </SelectableCard>
                  <div className="my-1 border-t border-line" />
                  {props.variants.length === 0 && (
                    <p className="px-2 py-4 text-center text-[12px] text-faint">点右上角「添加变体」</p>
                  )}
                  {props.variants.map((variant, index) => {
                    const active = selectedIndex === index
                    const changed = countChanged(variant, props.parameters)
                    return (
                      <SelectableCard
                        key={`v-${index}`}
                        selected={active}
                        onSelect={() => setSelectedKey(String(index))}
                        actions={(
                          <div className="flex items-center gap-0.5 opacity-75 group-hover:opacity-100">
                            <button
                              type="button"
                              title="复制"
                              onClick={() => { props.onCopy(index); setSelectedKey(String(index + 1)) }}
                              className="rounded p-1 text-muted hover:bg-canvas hover:text-ink"
                            >
                              <Copy className="size-3" />
                            </button>
                            <button
                              type="button"
                              title="删除"
                              onClick={() => {
                                props.onDelete(index)
                                setSelectedKey(index > 0 ? String(index - 1) : BASE_KEY)
                              }}
                              className="rounded p-1 text-muted hover:bg-bad/15 hover:text-bad"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </div>
                        )}
                      >
                        <span className={cn('block truncate text-[13px]', active ? 'font-medium text-ink' : 'text-ink/90')} title={variant.name}>
                          {variant.name || `变体${index + 1}`}
                        </span>
                        <span className={cn('mt-1 block text-[11px]', changed > 0 ? 'text-accent-hi' : 'text-faint')}>
                          {changed > 0 ? `改 ${changed} 项` : '同基准'}
                        </span>
                      </SelectableCard>
                    )
                  })}
                </div>
              </Panel>

              {/* Middle: vertical parameter editor */}
              <Panel className="flex min-h-0 min-w-[320px] flex-1 flex-col overflow-hidden">
                {selectedVariant ? (
                  <>
                    <div className="shrink-0 space-y-3 border-b border-line px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Input
                          value={selectedVariant.name}
                          onChange={(e) => props.onRename(selectedIndex, e.target.value)}
                          placeholder="变体名称"
                          className="h-9 flex-1 text-[14px] font-medium"
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!props.connected || !selectedVariant.name.trim()}
                          onClick={() => props.onExportOne(selectedVariant.name)}
                        >
                          <Download className="size-3.5" />
                          导出此变体
                        </Button>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-mono text-faint">{outputFileName}</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setOnlyChanged(false)}
                            className={cn('rounded px-2 py-0.5', !onlyChanged ? 'bg-panel-hi text-ink' : 'text-faint hover:text-muted')}
                          >
                            全部参数 ({props.parameters.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setOnlyChanged(true)}
                            className={cn('rounded px-2 py-0.5', onlyChanged ? 'bg-panel-hi text-ink' : 'text-faint hover:text-muted')}
                          >
                            仅已改 ({countChanged(selectedVariant, props.parameters)})
                          </button>
                          <button
                            type="button"
                            onClick={() => props.onResetVariant(selectedIndex)}
                            className="ml-1 inline-flex items-center gap-1 rounded px-2 py-0.5 text-muted hover:bg-panel-hi hover:text-ink"
                          >
                            <RotateCcw className="size-3" />
                            重置全部
                          </button>
                        </div>
                      </div>
                    </div>
                    <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
                      {visibleParameters.length === 0 && (
                        <p className="px-4 py-8 text-center text-[13px] text-faint">
                          {onlyChanged ? '当前变体还没有改动任何参数。' : '等待 Fusion 标星参数。'}
                        </p>
                      )}
                      {visibleParameters.map((parameter) => {
                        const rawValue = selectedVariant.parameters[parameter.name] ?? parameter.expression
                        const modified = rawValue.trim() !== '' && rawValue.trim() !== parameter.expression.trim()
                        const parsed = parseNumericExpr(rawValue || parameter.expression)
                        return (
                          <div
                            key={parameter.name}
                            className={cn(
                              'flex flex-col gap-2 px-4 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between',
                              modified && 'bg-accent/5',
                            )}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-[13px] font-medium text-ink">{parameter.name}</span>
                                <Badge tone={modified ? 'good' : 'quiet'}>
                                  {modified ? `基准 ${parameter.expression}` : '基准'}
                                </Badge>
                              </div>
                              {parameter.comment && (
                                <p className="mt-1 text-[12px] leading-snug text-faint">{parameter.comment}</p>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {parsed && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-8 w-8 px-0"
                                  title={`-${parsed.step}${parsed.unit}`}
                                  onClick={() => props.onParam(selectedIndex, parameter.name, formatNumericExpr(parsed.value - parsed.step, parsed.unit))}
                                >
                                  <Minus className="size-3.5" />
                                </Button>
                              )}
                              <Input
                                className={cn('h-8 w-28 text-center font-mono text-[12px]', modified && 'border-accent/60')}
                                value={rawValue}
                                onChange={(e) => props.onParam(selectedIndex, parameter.name, e.target.value)}
                              />
                              {parsed && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-8 w-8 px-0"
                                  title={`+${parsed.step}${parsed.unit}`}
                                  onClick={() => props.onParam(selectedIndex, parameter.name, formatNumericExpr(parsed.value + parsed.step, parsed.unit))}
                                >
                                  <Plus className="size-3.5" />
                                </Button>
                              )}
                              <button
                                type="button"
                                disabled={!modified}
                                title="恢复基准"
                                onClick={() => props.onParam(selectedIndex, parameter.name, parameter.expression)}
                                className="flex h-8 w-7 items-center justify-center rounded-md text-faint transition-colors hover:bg-panel-hi hover:text-ink disabled:opacity-25"
                              >
                                <RotateCcw className="size-3.5" />
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </>
                ) : (
                  <>
                    <PanelHeader
                      title="原始模型（基准）"
                      description="下方是 Fusion 中当前的标星参数取值。添加变体后即可在此微调并实时预览。"
                    />
                    <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
                      {props.parameters.length === 0 && (
                        <p className="px-4 py-8 text-center text-[13px] text-faint">当前设计没有标星参数。</p>
                      )}
                      {props.parameters.map((parameter) => (
                        <div key={parameter.name} className="flex items-center justify-between gap-4 px-4 py-3">
                          <div className="min-w-0">
                            <span className="font-mono text-[13px] font-medium text-ink">{parameter.name}</span>
                            {parameter.comment && <p className="mt-0.5 text-[12px] text-faint">{parameter.comment}</p>}
                          </div>
                          <span className="shrink-0 rounded-md bg-canvas px-2.5 py-1 font-mono text-[12px] text-muted">
                            {parameter.expression}
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </Panel>

              {/* Right: fast live 3D preview */}
              <div className="flex min-h-0 w-[410px] shrink-0 flex-col gap-2 xl:w-[490px]">
                {!props.connected && (
                  <Notice
                    tone="info"
                    text={(
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>离线预览（源 3MF 缓存网格）；实时重算参数需打开绑定文档。</span>
                        {props.onEnsureFusion && (
                          <Button size="sm" variant="outline" onClick={props.onEnsureFusion}>打开 Fusion</Button>
                        )}
                      </div>
                    )}
                  />
                )}
                <ModelViewer
                  parts={displayedParts}
                  plateSize={props.plateSize}
                  showPlate={viewMode === 'plate'}
                  viewKey={`${props.connected ? 'live' : 'cached'}:${viewMode}:${includeExcluded ? 'all' : 'inc'}`}
                  diffs={props.connected ? visibleDiffs.map((d) => d.label) : []}
                  loading={props.connected && preview.loading}
                  statusText={props.connected ? preview.statusText : '源 3MF 缓存网格（离线）'}
                  errorText={props.connected ? preview.errorText : ''}
                  emptyText={props.connected ? '点击「预览」加载 Fusion 实时网格' : '当前源 3MF 中没有缓存网格'}
                  actions={(
                    <>
                      {excludedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setIncludeExcluded((v) => !v)}
                          title="显示或隐藏工程中未纳入导出的 Fusion 参考零件"
                          className={cn(
                            'rounded-lg border px-2 py-1 text-[11px] font-medium backdrop-blur-sm',
                            includeExcluded
                              ? 'border-warn/50 bg-warn/15 text-warn'
                              : 'border-line/80 bg-panel/85 text-muted hover:text-ink',
                          )}
                        >
                          含未纳入 ({excludedCount})
                        </button>
                      )}
                      <div className="flex items-center rounded-lg border border-line/80 bg-panel/85 p-0.5 backdrop-blur-sm">
                        <button
                          type="button"
                          onClick={() => setViewMode('assembly')}
                          className={cn('rounded-md px-2 py-1 text-[11px] font-medium', viewMode === 'assembly' ? 'bg-panel-hi text-ink' : 'text-muted hover:text-ink')}
                        >
                          装配
                        </button>
                        <button
                          type="button"
                          onClick={() => setViewMode('plate')}
                          className={cn('rounded-md px-2 py-1 text-[11px] font-medium', viewMode === 'plate' ? 'bg-panel-hi text-ink' : 'text-muted hover:text-ink')}
                        >
                          热床摆放
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setAutoPreview((v) => !v)}
                        className={cn(
                          'rounded-lg border px-2 py-1 text-[11px] font-medium backdrop-blur-sm',
                          autoPreview
                            ? 'border-accent/50 bg-accent/20 text-accent-hi'
                            : 'border-line/80 bg-panel/85 text-muted hover:text-ink',
                        )}
                      >
                        自动预览
                      </button>
                      <button
                        type="button"
                        disabled={!props.connected || preview.loading}
                        onClick={() => preview.refresh()}
                        title="刷新预览"
                        className="inline-flex items-center gap-1 rounded-lg border border-line/80 bg-panel/85 px-2 py-1 text-[11px] font-medium text-ink backdrop-blur-sm hover:bg-panel-hi disabled:opacity-50"
                      >
                        <RefreshCw className={cn('size-3', preview.loading && 'animate-spin')} />
                        预览
                      </button>
                    </>
                  )}
                />
              </div>
            </div>
          </div>
        )}
      </PageFill>
    </Page>
  )
}
