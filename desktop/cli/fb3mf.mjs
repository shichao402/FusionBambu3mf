#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createNodeFileStore } from './fs-node.mjs'
import { startServer } from './server.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const bundlePath = resolve(here, '..', 'dist-cli', 'core.mjs')

function usage() {
  return `FusionBambu3mf 无头 CLI 与本地 API

用法:
  fb3mf [--bridge <url>] <command> [options]

命令:
  health                                            检查 Fusion 桥连接状态
  inspect [--project <file.3mf>]                    查看 Fusion 状态或 3MF 工程摘要
  create <target.3mf>                               从当前 Fusion 模型新建 3MF（自动带入打印意图）
  export <source.3mf> [--no-original] [--variants a,b]  批量导出原始模型与变体 3MF
  part set <source.3mf> <partId|name> [--subtype s] [--meta k=v ...]
  part include <source.3mf> <fusionPath>
  part exclude <source.3mf> <fusionPath>
  part adopt <source.3mf> [partId|name]             从 Fusion 采纳打印意图（不填则全部对齐零件）
  part writeback <source.3mf> <partId|name> [--material M] [--note N]
  print set <source.3mf> [--printer P] [--process S] [--filament F] [--bed B]
  export-dir set <source.3mf> <dir>
  variant list <source.3mf>
  variant set <source.3mf> <name> --param k=v [--param k2=v2 ...]
  variant delete <source.3mf> <name>
  doc open [--id <urn>] [--name <name>] [--project <proj>] [--f3d <path>]
  doc close [--id <urn>] [--force]
  backup-f3d <source.3mf> [--force]
  serve [--port 17891] [--watch-stdin]              启动回环 HTTP JSON API 服务
`
}

function parseGlobal(argv) {
  let bridgeUrl = process.env.FB3MF_BRIDGE_URL || 'http://127.0.0.1:17890'
  const rest = []
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--bridge') {
      bridgeUrl = argv[++i]
      if (!bridgeUrl) throw new Error('--bridge 缺少 URL')
    } else if (token === '--help' || token === '-h') {
      return { help: true, bridgeUrl, rest: [] }
    } else {
      rest.push(token)
    }
  }
  return { help: false, bridgeUrl, rest }
}

function parseFlags(args) {
  const positionals = []
  const flags = {}
  const multi = {}
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (!token.startsWith('--')) {
      positionals.push(token)
      continue
    }
    const key = token.slice(2)
    if (key === 'no-original' || key === 'watch-stdin' || key === 'force') {
      flags[key] = true
      continue
    }
    const value = args[++i]
    if (value === undefined) throw new Error(`参数 --${key} 缺少取值`)
    flags[key] = value
    if (!multi[key]) multi[key] = []
    multi[key].push(value)
  }
  return { positionals, flags, multi }
}

function parseKv(entries) {
  const map = {}
  for (const entry of entries || []) {
    const idx = entry.indexOf('=')
    if (idx <= 0) throw new Error(`参数格式应为 key=value，当前是: ${entry}`)
    map[entry.slice(0, idx).trim()] = entry.slice(idx + 1)
  }
  return map
}

async function safeStructure(bridge) {
  try {
    const health = await bridge.getHealth()
    if (!health.hasDesign) return { nodes: [], designIntent: {} }
    const tree = await bridge.getStructure()
    return { nodes: tree.nodes || [], designIntent: tree.designIntent || {} }
  } catch {
    return { nodes: [], designIntent: {} }
  }
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

async function main() {
  const { help, bridgeUrl, rest } = parseGlobal(process.argv.slice(2))
  if (help || rest.length === 0) {
    process.stdout.write(usage())
    return
  }
  if (!existsSync(bundlePath)) {
    throw new Error(`未找到核心产物 ${bundlePath}，请先在 desktop/ 执行 npm run build:cli`)
  }
  const core = await import(pathToFileURL(bundlePath).href)
  const fs = createNodeFileStore(core)
  const bridge = core.createHttpBridge(bridgeUrl)

  const [cmd, ...tail] = rest

  if (cmd === 'health') {
    const health = await bridge.getHealth()
    printJson({ ok: true, bridgeUrl, health })
    return
  }

  if (cmd === 'inspect') {
    const { flags } = parseFlags(tail)
    if (flags.project) {
      const { nodes, designIntent } = await safeStructure(bridge)
      const { project } = await core.openProject(fs, flags.project, nodes)
      printJson({ ok: true, project: core.summarizeProject(project, flags.project, nodes, designIntent) })
      return
    }
    const health = await bridge.getHealth()
    if (!health.hasDesign) {
      printJson({ ok: true, health, parameters: [], nodes: [], designIntent: {} })
      return
    }
    const [params, tree] = await Promise.all([bridge.getParameters(), bridge.getStructure()])
    printJson({ ok: true, health, parameters: params.parameters, nodes: tree.nodes, designIntent: tree.designIntent || {} })
    return
  }

  if (cmd === 'create') {
    const { positionals } = parseFlags(tail)
    const targetPath = positionals[0]
    if (!targetPath) throw new Error('用法: fb3mf create <target.3mf>')
    const created = await core.createProjectFromModel(fs, bridge, targetPath)
    const { nodes, designIntent } = await safeStructure(bridge)
    printJson({
      ok: true,
      seededCount: created.seededCount,
      partCount: created.partCount,
      project: core.summarizeProject(created.project, targetPath, nodes, designIntent),
    })
    return
  }

  if (cmd === 'export') {
    const { positionals, flags } = parseFlags(tail)
    const sourcePath = positionals[0]
    if (!sourcePath) throw new Error('用法: fb3mf export <source.3mf> [--no-original] [--variants a,b]')
    const health = await bridge.getHealth()
    if (!health.hasDesign) throw new Error('先连接 Fusion 并打开设计')
    const [params, tree] = await Promise.all([bridge.getParameters(), bridge.getStructure()])
    const { project } = await core.openProject(fs, sourcePath, tree.nodes)
    const warnings = []
    const variantNames = flags.variants ? flags.variants.split(',').map((s) => s.trim()).filter(Boolean) : undefined
    const result = await core.exportProjectBatch(fs, bridge, project, sourcePath, {
      original: !flags['no-original'],
      variantNames,
      hasParameters: params.parameters.length > 0,
      documentName: health.documentName || core.fileStem(sourcePath),
      onWarning: (msg) => warnings.push(msg),
    })
    printJson({ ok: result.failed === 0, ...result, warnings })
    if (result.failed > 0) process.exitCode = 1
    return
  }

  if (cmd === 'part') {
    const [sub, ...subArgs] = tail
    const { positionals, flags, multi } = parseFlags(subArgs)
    const sourcePath = positionals[0]
    const target = positionals[1]
    if (!sub || !sourcePath || (sub !== 'adopt' && !target)) {
      throw new Error('用法: fb3mf part <set|include|exclude|adopt|writeback> <source.3mf> [target] ...')
    }
    if (sub === 'set') {
      const { nodes, designIntent } = await safeStructure(bridge)
      const { project } = await core.openProject(fs, sourcePath, nodes)
      const hit = core.resolvePartByIdOrName(project, target)
      if (!hit) throw new Error(`找不到零件 ${target}`)
      core.patchProjectPart(project, hit.part.id, { subtype: flags.subtype, metadata: parseKv(multi.meta) })
      await core.saveProject(fs, sourcePath, project, nodes)
      printJson({ ok: true, project: core.summarizeProject(project, sourcePath, nodes, designIntent) })
      return
    }
    if (sub === 'include') {
      const tree = await bridge.getStructure()
      const { project } = await core.openProject(fs, sourcePath, tree.nodes)
      const result = await core.includeFusionNode(fs, bridge, project, tree.nodes, target)
      await core.saveProject(fs, sourcePath, project, tree.nodes)
      printJson({ ok: true, ...result, project: core.summarizeProject(project, sourcePath, tree.nodes, tree.designIntent || {}) })
      return
    }
    if (sub === 'exclude') {
      const { nodes, designIntent } = await safeStructure(bridge)
      const { project } = await core.openProject(fs, sourcePath, nodes)
      core.excludeFusionNode(project, nodes, target)
      await core.saveProject(fs, sourcePath, project, nodes)
      printJson({ ok: true, project: core.summarizeProject(project, sourcePath, nodes, designIntent) })
      return
    }
    if (sub === 'adopt') {
      const tree = await bridge.getStructure()
      const { project } = await core.openProject(fs, sourcePath, tree.nodes)
      const alignment = core.computeAlignment(project, tree.nodes)
      const intentByPath = core.buildIntentByPath(tree.nodes)
      let adopted = 0
      if (target) {
        const hit = core.resolvePartByIdOrName(project, target)
        if (!hit) throw new Error(`找不到零件 ${target}`)
        const aligned = alignment.find((row) => row.status === '已对齐' && row.partId === hit.part.id && row.path)
        if (!aligned?.path) throw new Error(`零件「${target}」未与 Fusion 对齐`)
        if (core.adoptPartIntent(project, hit.part.id, intentByPath.get(aligned.path))) adopted = 1
      } else {
        for (const row of alignment) {
          if (row.status !== '已对齐' || !row.partId || !row.path) continue
          if (core.adoptPartIntent(project, row.partId, intentByPath.get(row.path))) adopted += 1
        }
      }
      if (adopted > 0) await core.saveProject(fs, sourcePath, project, tree.nodes)
      printJson({ ok: true, adopted, project: core.summarizeProject(project, sourcePath, tree.nodes, tree.designIntent || {}) })
      return
    }
    if (sub === 'writeback') {
      const tree = await bridge.getStructure()
      const { project } = await core.openProject(fs, sourcePath, tree.nodes)
      const hit = core.resolvePartByIdOrName(project, target)
      if (!hit) throw new Error(`找不到零件 ${target}`)
      const aligned = core.computeAlignment(project, tree.nodes).find((row) => row.status === '已对齐' && row.partId === hit.part.id && row.path)
      if (!aligned?.path) throw new Error(`零件「${target}」未与 Fusion 对齐`)
      const extras = {}
      if (flags.material !== undefined) extras.material_hint = flags.material
      if (flags.note !== undefined) extras.print_note = flags.note
      const refreshed = await core.writeBackPartIntent(bridge, hit.part, aligned.path, Object.keys(extras).length ? extras : undefined)
      printJson({ ok: true, fusionPath: aligned.path, project: core.summarizeProject(project, sourcePath, refreshed.nodes, refreshed.designIntent || {}) })
      return
    }
    throw new Error(`未知 part 子命令 ${sub}`)
  }

  if (cmd === 'print') {
    const [sub, ...subArgs] = tail
    if (sub !== 'set') throw new Error('用法: fb3mf print set <source.3mf> [--printer P] [--process S] [--filament F] [--bed B]')
    const { positionals, flags } = parseFlags(subArgs)
    const sourcePath = positionals[0]
    if (!sourcePath) throw new Error('缺少 source.3mf')
    const { nodes, designIntent } = await safeStructure(bridge)
    const { project } = await core.openProject(fs, sourcePath, nodes)
    const patch = {}
    if (flags.printer) patch.printerId = flags.printer
    if (flags.process) patch.processId = flags.process
    if (flags.filament) patch.filamentId = flags.filament
    if (flags.bed) patch.bed = flags.bed
    core.setPrintChoice(project, patch)
    await core.saveProject(fs, sourcePath, project, nodes)
    printJson({ ok: true, project: core.summarizeProject(project, sourcePath, nodes, designIntent) })
    return
  }

  if (cmd === 'export-dir') {
    const [sub, ...subArgs] = tail
    if (sub !== 'set') throw new Error('用法: fb3mf export-dir set <source.3mf> <dir>')
    const { positionals } = parseFlags(subArgs)
    const [sourcePath, dir] = positionals
    if (!sourcePath || !dir) throw new Error('用法: fb3mf export-dir set <source.3mf> <dir>')
    const { nodes, designIntent } = await safeStructure(bridge)
    const { project } = await core.openProject(fs, sourcePath, nodes)
    const result = core.setProjectExportDir(project, sourcePath, dir)
    if (!result.ok) throw new Error(result.error)
    await core.saveProject(fs, sourcePath, project, nodes)
    printJson({ ok: true, exportDir: result.exportDir, resolvedExportDir: result.resolvedExportDir, project: core.summarizeProject(project, sourcePath, nodes, designIntent) })
    return
  }

  if (cmd === 'variant') {
    const [sub, ...subArgs] = tail
    const { positionals, multi } = parseFlags(subArgs)
    const [sourcePath, name] = positionals
    if (!sub || !sourcePath) throw new Error('用法: fb3mf variant <list|set|delete> <source.3mf> [name] [--param k=v]')
    const { nodes, designIntent } = await safeStructure(bridge)
    const { project } = await core.openProject(fs, sourcePath, nodes)
    if (sub === 'list') {
      printJson({ ok: true, variants: project.variants })
      return
    }
    if (sub === 'set') {
      if (!name) throw new Error('缺少变体名称')
      const parameters = parseKv(multi.param)
      const idx = project.variants.findIndex((v) => v.name === name)
      if (idx >= 0) project.variants[idx] = { name, parameters: { ...project.variants[idx].parameters, ...parameters } }
      else project.variants.push({ name, parameters })
      await core.saveProject(fs, sourcePath, project, nodes)
      printJson({ ok: true, variants: project.variants, project: core.summarizeProject(project, sourcePath, nodes, designIntent) })
      return
    }
    if (sub === 'delete') {
      if (!name) throw new Error('缺少变体名称')
      project.variants = project.variants.filter((v) => v.name !== name)
      await core.saveProject(fs, sourcePath, project, nodes)
      printJson({ ok: true, variants: project.variants, project: core.summarizeProject(project, sourcePath, nodes, designIntent) })
      return
    }
    throw new Error(`未知 variant 子命令 ${sub}`)
  }

  if (cmd === 'doc') {
    const [sub, ...restArgs] = tail
    const { flags } = parseFlags(restArgs)
    if (sub === 'open') {
      const result = await bridge.openDocument({
        documentId: flags.id,
        documentName: flags.name,
        projectName: flags.project,
        f3dPath: flags.f3d,
      })
      printJson(result)
      return
    }
    if (sub === 'close') {
      const result = await bridge.closeDocument({
        documentId: flags.id,
        forceDiscard: Boolean(flags.force),
      })
      printJson(result)
      return
    }
    throw new Error(`未知 doc 子命令 ${sub}`)
  }

  if (cmd === 'backup-f3d') {
    const { positionals, flags } = parseFlags(tail)
    const sourcePath = positionals[0]
    if (!sourcePath) throw new Error('缺少 source.3mf 路径')
    const health = await bridge.getHealth()
    const { nodes } = await safeStructure(bridge)
    const { project } = await core.openProject(fs, sourcePath, nodes)
    const binding = core.resolveBindingState(project, health)
    const result = await core.backupProjectF3d(bridge, project, sourcePath, {
      force: Boolean(flags.force),
      currentVersion: binding.openMatch?.versionNumber ?? null,
    })
    if (!result.skipped) {
      await core.saveProject(fs, sourcePath, project, nodes)
    }
    printJson(result)
    return
  }

  if (cmd === 'serve') {
    const { flags } = parseFlags(tail)
    const port = Number(flags.port ?? process.env.FB3MF_PORT ?? 17891)
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效')
    const srv = await startServer({
      core,
      port,
      bridgeUrl,
      bridge,
      fs,
      watchStdin: Boolean(flags['watch-stdin']),
    })
    printJson({ ok: true, listening: srv.url, port: srv.port, bridgeUrl })
    const shutdown = () => {
      void srv.close().then(() => process.exit(0))
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
    return
  }

  throw new Error(`未知命令 ${cmd}\n\n${usage()}`)
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`${JSON.stringify({ ok: false, error: message })}\n`)
  process.exit(1)
})
