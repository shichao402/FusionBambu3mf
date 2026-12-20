import { ExternalLink, FolderOpen } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState, Notice } from '@/components/ui/feedback'
import { Panel, PanelFooter, PanelHeader } from '@/components/ui/panel'
import { Page, PageHeader, PageScroll } from '@/components/shell/page'
import type { ParameterInfo } from '@/bridge'
import type { ExportJobResult } from '../../core/workflow'
import type { LayoutStatus } from '../../threemf/layout'
import type { VariantRecord } from '../../threemf/package'

function diffPills(variant: VariantRecord, baseParams: ParameterInfo[]): string[] {
  const byName = new Map(baseParams.map((p) => [p.name, p.expression]))
  const pills: string[] = []
  Object.entries(variant.parameters).forEach(([k, v]) => {
    const base = byName.get(k)
    if (v.trim() !== '' && (base === undefined || v.trim() !== base.trim())) {
      pills.push(`${k}=${v}`)
    }
  })
  return pills
}

export function ExportPage(props: {
  ready: boolean
  canOperateOnFusion: boolean
  fusionOnline: boolean
  parametersReady: boolean
  parameters: ParameterInfo[]
  exportDir: string
  exportRelative: string
  originalFile: string
  exportOriginal: boolean
  variants: VariantRecord[]
  selected: string[]
  progress: string
  layoutStatus: LayoutStatus
  autoLayout: boolean
  autoOpenBambu: boolean
  autoBackupF3d: boolean
  readyCachePaths: Record<string, string>
  lastJobs: ExportJobResult[]
  onToggleAutoLayout: () => void
  onToggleAutoOpenBambu: () => void
  onToggleAutoBackupF3d: () => void
  onOpenOrLaunchFusion: () => void
  onPickDir: () => void
  onRevealDir: () => void
  onOpenFile: (path: string) => void
  onToggleOriginal: () => void
  onToggle: (name: string) => void
  onToggleAll: () => void
  onExport: () => void
  onCancel: () => void
  onOpen: () => void
  onCreate: () => void
}) {
  const variantNames = props.parametersReady ? props.variants.map((variant) => variant.name) : []
  const all = props.exportOriginal && variantNames.every((name) => props.selected.includes(name))
  const canExport = props.exportOriginal || (props.parametersReady && props.selected.length > 0)
  const jobByLabel = new Map(props.lastJobs.map((j) => [j.label, j]))

  function renderStatus(label: string) {
    const job = jobByLabel.get(label)
    const cachedPath = props.readyCachePaths[label]
    if (job) {
      if (job.ok) {
        return (
          <Button size="sm" variant="outline" onClick={() => props.onOpenFile(job.outputPath)}>
            <ExternalLink className="size-3" />
            在 Bambu 打开
          </Button>
        )
      }
      return <Badge tone="bad" title={job.error}>失败</Badge>
    }
    if (cachedPath) {
      return (
        <div className="flex items-center gap-1.5">
          <Badge tone="good">已就绪</Badge>
          <Button size="sm" variant="outline" onClick={() => props.onOpenFile(cachedPath)}>
            <ExternalLink className="size-3" />
            在 Bambu 打开
          </Button>
        </div>
      )
    }
    return <span className="text-[12px] text-faint">待导出</span>
  }

  return (
    <Page>
      <PageHeader
        title="导出"
        description="按当前工程的零件与打印设置，批量生成原始模型与变体 3MF。已就绪的成品可直接打开 Bambu Studio，无需启动 Fusion。"
      />
      <PageScroll>
        {!props.ready ? (
          <EmptyState text="先打开工程" hint="导出使用当前工程里已经纳入的零件，再套上原始模型或变体参数。" action={<><Button onClick={props.onOpen}>打开</Button><Button variant="accent" onClick={props.onCreate}>从当前模型新建</Button></>} />
        ) : (
          <div className="space-y-4">
            {!props.parametersReady && <Notice text="当前设计没有标星参数，只能导出原始模型。" />}
            {!props.canOperateOnFusion && (
              <Notice
                tone="warn"
                text={(
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {props.fusionOnline
                        ? '绑定的 Fusion 文档尚未打开：标为「已就绪」的成品可直接送去打印；重新计算并导出需先打开绑定文档。'
                        : 'Fusion 未启动：标为「已就绪」的成品可直接送去打印；重新计算新参数需先启动 Fusion。'}
                    </span>
                    <Button size="sm" variant="outline" onClick={props.onOpenOrLaunchFusion}>
                      {props.fusionOnline ? '打开绑定文档' : '启动 Fusion'}
                    </Button>
                  </div>
                )}
              />
            )}
            <Panel>
              <PanelHeader
                title="导出目录"
                description={`${props.exportDir}（${props.exportRelative}）`}
                action={(
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" onClick={props.onRevealDir}>
                      <FolderOpen className="size-3.5" />
                      打开目录
                    </Button>
                    <Button variant="outline" size="sm" onClick={props.onPickDir}>选择文件夹</Button>
                  </div>
                )}
              />

              {/* Automation toggles */}
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line bg-surface/50 px-4 py-3 text-[13px]">
                <label className="flex cursor-pointer items-center gap-2 text-ink">
                  <Checkbox checked={props.autoLayout} onChange={props.onToggleAutoLayout} />
                  <span>未手动调整时自动旋转并摆放</span>
                  <Badge tone={props.layoutStatus === 'manual' ? 'warn' : 'good'}>
                    {props.layoutStatus === 'manual' ? '已保留 Bambu 手动排版' : '将自动放平并排版'}
                  </Badge>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-ink">
                  <Checkbox checked={props.autoOpenBambu} onChange={props.onToggleAutoOpenBambu} />
                  <span>导出后自动在 Bambu Studio 中打开</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-ink">
                  <Checkbox checked={props.autoBackupF3d} onChange={props.onToggleAutoBackupF3d} />
                  <span>导出时顺手更新 .f3d 离线备份</span>
                </label>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="text-[11px] tracking-wide text-faint uppercase">
                    <tr>
                      <th className="w-12 px-4 py-2 font-medium">
                        <Checkbox checked={all} aria-label="全选" onChange={props.onToggleAll} />
                      </th>
                      <th className="px-4 py-2 font-medium">名称</th>
                      <th className="px-4 py-2 font-medium">参数摘要</th>
                      <th className="px-4 py-2 font-medium">输出文件</th>
                      <th className="px-4 py-2 font-medium">状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-line">
                      <td className="px-4 py-2.5"><Checkbox checked={props.exportOriginal} aria-label="原始模型" onChange={props.onToggleOriginal} /></td>
                      <td className="px-4 py-2.5 font-medium text-ink">原始模型</td>
                      <td className="px-4 py-2.5 text-[12px] text-faint">Fusion 当前参数</td>
                      <td className="px-4 py-2.5 font-mono text-[12px] text-muted">{props.originalFile}</td>
                      <td className="px-4 py-2.5">{renderStatus('原始模型')}</td>
                    </tr>
                    {props.variants.map((variant) => {
                      const pills = diffPills(variant, props.parameters)
                      return (
                        <tr key={variant.name} className="border-t border-line">
                          <td className="px-4 py-2.5">
                            <Checkbox checked={props.parametersReady && props.selected.includes(variant.name)} aria-label={variant.name} disabled={!props.parametersReady} onChange={() => props.onToggle(variant.name)} />
                          </td>
                          <td className="px-4 py-2.5 font-medium text-ink">{variant.name}</td>
                          <td className="px-4 py-2.5">
                            {pills.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {pills.map((pill) => (
                                  <span key={pill} className="rounded bg-panel-hi px-1.5 py-0.5 font-mono text-[11px] text-muted">
                                    {pill}
                                  </span>
                                ))}
                              </div>
                            ) : <span className="text-[12px] text-faint">同基准</span>}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[12px] text-muted">{`${variant.name}.3mf`.replace(/[<>:"/\\|?*]/g, '_')}</td>
                          <td className="px-4 py-2.5">{renderStatus(variant.name)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <PanelFooter>
                {props.canOperateOnFusion ? (
                  <Button variant="accent" disabled={!canExport} onClick={props.onExport}>导出</Button>
                ) : props.fusionOnline ? (
                  <Button variant="accent" disabled={!canExport} onClick={props.onExport}>打开 Fusion 并导出</Button>
                ) : (
                  <Button variant="accent" onClick={props.onOpenOrLaunchFusion}>启动 Fusion</Button>
                )}
                <Button variant="outline" onClick={props.onCancel}>取消</Button>
                {props.progress && <span className="text-xs text-faint">{props.progress}</span>}
              </PanelFooter>
            </Panel>
          </div>
        )}
      </PageScroll>
    </Page>
  )
}
