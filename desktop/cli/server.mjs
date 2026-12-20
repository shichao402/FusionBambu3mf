import { readFileSync } from 'node:fs'
import http from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNodeFileStore } from './fs-node.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const versionFile = resolve(here, '..', '..', 'VERSION.json')

function readAppVersion() {
  try {
    const parsed = JSON.parse(readFileSync(versionFile, 'utf8'))
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function isAllowedHost(hostHeader, boundPort) {
  if (!hostHeader) return false
  const host = String(hostHeader).trim().toLowerCase()
  const exact = new Set([
    '127.0.0.1',
    'localhost',
    '[::1]',
    `127.0.0.1:${boundPort}`,
    `localhost:${boundPort}`,
    `[::1]:${boundPort}`,
  ])
  return exact.has(host)
}

function allowedOrigins(boundPort) {
  return new Set([
    `http://127.0.0.1:${boundPort}`,
    `http://localhost:${boundPort}`,
    'http://localhost:1420',
    'http://127.0.0.1:1420',
    'tauri://localhost',
    'http://tauri.localhost',
  ])
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  const maxBytes = 10 * 1024 * 1024
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new HttpError(413, '请求体过大')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, '请求体必须是 JSON 对象')
    }
    return parsed
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, '请求体不是有效 JSON')
  }
}

function requireString(body, key) {
  const value = body[key]
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, `缺少参数 ${key}`)
  }
  return value.trim()
}

function sendJson(res, status, payload, origin) {
  const body = JSON.stringify(payload, null, 2)
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
  }
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin
    headers.Vary = 'Origin'
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
    headers['Access-Control-Allow-Headers'] = 'Content-Type'
  }
  res.writeHead(status, headers)
  res.end(body)
}

async function safeGetStructure(bridge) {
  try {
    const health = await bridge.getHealth()
    if (!health.hasDesign) return { health, nodes: [], designIntent: {} }
    const tree = await bridge.getStructure()
    return { health, nodes: tree.nodes || [], designIntent: tree.designIntent || {} }
  } catch {
    return { health: null, nodes: [], designIntent: {} }
  }
}

export async function startServer({
  core,
  port = 17891,
  bridgeUrl = process.env.FB3MF_BRIDGE_URL || core.DEFAULT_BRIDGE_URL,
  bridge = core.createHttpBridge(bridgeUrl),
  fs = createNodeFileStore(core),
  watchStdin = false,
} = {}) {
  const appVersion = readAppVersion()
  let boundPort = port
  let origins = allowedOrigins(boundPort)

  async function handle(req, res) {
    const originHeader = req.headers.origin
    const hostHeader = req.headers.host

    if (!isAllowedHost(hostHeader, boundPort)) {
      sendJson(res, 403, { ok: false, error: 'Host 必须是本机回环地址' })
      return
    }
    if (originHeader && !origins.has(originHeader)) {
      sendJson(res, 403, { ok: false, error: 'Origin 不在允许列表内' })
      return
    }
    const corsOrigin = originHeader || ''

    if (req.method === 'OPTIONS') {
      const headers = {}
      if (corsOrigin) {
        headers['Access-Control-Allow-Origin'] = corsOrigin
        headers.Vary = 'Origin'
        headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
        headers['Access-Control-Allow-Headers'] = 'Content-Type'
      }
      res.writeHead(204, headers)
      res.end()
      return
    }

    const url = new URL(req.url || '/', `http://127.0.0.1:${boundPort}`)
    const path = url.pathname

    try {
      if (req.method === 'GET' && path === '/api/health') {
        let fusion = null
        let fusionError = ''
        try {
          fusion = await bridge.getHealth()
        } catch (error) {
          fusionError = error instanceof Error ? error.message : String(error)
        }
        sendJson(res, 200, { ok: true, version: appVersion, bridgeUrl, fusion, fusionError }, corsOrigin)
        return
      }

      if (req.method === 'GET' && path === '/api/fusion/state') {
        const health = await bridge.getHealth()
        if (!health.hasDesign) {
          sendJson(res, 200, { ok: true, health, parameters: [], nodes: [], designIntent: {} }, corsOrigin)
          return
        }
        const [params, tree] = await Promise.all([bridge.getParameters(), bridge.getStructure()])
        sendJson(res, 200, {
          ok: true,
          health,
          parameters: params.parameters,
          nodes: tree.nodes,
          designIntent: tree.designIntent || {},
        }, corsOrigin)
        return
      }

      if (req.method === 'GET' && path === '/api/presets') {
        const printerId = url.searchParams.get('printerId') || ''
        if (printerId) {
          sendJson(res, 200, {
            ok: true,
            source: core.PRESET_SOURCE,
            printerId,
            processes: core.processesFor(printerId),
            filaments: core.filamentsFor(printerId),
            beds: core.BED_TYPES,
          }, corsOrigin)
          return
        }
        sendJson(res, 200, {
          ok: true,
          source: core.PRESET_SOURCE,
          printers: core.PRINTERS,
          beds: core.BED_TYPES,
        }, corsOrigin)
        return
      }

      if (req.method !== 'POST') {
        sendJson(res, 404, { ok: false, error: `未知接口 ${req.method} ${path}` }, corsOrigin)
        return
      }

      const body = await readJsonBody(req)

      if (path === '/api/project/create') {
        const targetPath = requireString(body, 'targetPath')
        const created = await core.createProjectFromModel(fs, bridge, targetPath)
        const { nodes, designIntent } = await safeGetStructure(bridge)
        sendJson(res, 200, {
          ok: true,
          seededCount: created.seededCount,
          partCount: created.partCount,
          project: core.summarizeProject(created.project, targetPath, nodes, designIntent),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/inspect') {
        const sourcePath = requireString(body, 'sourcePath')
        const { nodes, designIntent } = await safeGetStructure(bridge)
        const { project } = await core.openProject(fs, sourcePath, nodes)
        sendJson(res, 200, {
          ok: true,
          project: core.summarizeProject(project, sourcePath, nodes, designIntent),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/part/update') {
        const sourcePath = requireString(body, 'sourcePath')
        const partId = requireString(body, 'partId')
        const { nodes, designIntent } = await safeGetStructure(bridge)
        const { project } = await core.openProject(fs, sourcePath, nodes)
        const hit = core.resolvePartByIdOrName(project, partId)
        if (!hit) throw new HttpError(404, `找不到零件 ${partId}`)
        core.patchProjectPart(project, hit.part.id, {
          subtype: typeof body.subtype === 'string' ? body.subtype : undefined,
          metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : undefined,
        })
        await core.saveProject(fs, sourcePath, project, nodes)
        sendJson(res, 200, {
          ok: true,
          project: core.summarizeProject(project, sourcePath, nodes, designIntent),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/part/include') {
        const sourcePath = requireString(body, 'sourcePath')
        const nodePath = requireString(body, 'path')
        const tree = await bridge.getStructure()
        const nodes = tree.nodes || []
        const { project } = await core.openProject(fs, sourcePath, nodes)
        const result = await core.includeFusionNode(fs, bridge, project, nodes, nodePath)
        await core.saveProject(fs, sourcePath, project, nodes)
        sendJson(res, 200, {
          ok: true,
          meshName: result.meshName,
          intentApplied: result.intentApplied,
          project: core.summarizeProject(project, sourcePath, nodes, tree.designIntent || {}),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/part/exclude') {
        const sourcePath = requireString(body, 'sourcePath')
        const nodePath = requireString(body, 'path')
        const { nodes, designIntent } = await safeGetStructure(bridge)
        const { project } = await core.openProject(fs, sourcePath, nodes)
        core.excludeFusionNode(project, nodes, nodePath)
        await core.saveProject(fs, sourcePath, project, nodes)
        sendJson(res, 200, {
          ok: true,
          project: core.summarizeProject(project, sourcePath, nodes, designIntent),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/part/adopt-intent') {
        const sourcePath = requireString(body, 'sourcePath')
        const tree = await bridge.getStructure()
        const nodes = tree.nodes || []
        const intentByPath = core.buildIntentByPath(nodes)
        const { project } = await core.openProject(fs, sourcePath, nodes)
        const alignment = core.computeAlignment(project, nodes)
        const requested = typeof body.partId === 'string' && body.partId.trim() ? body.partId.trim() : ''
        let adopted = 0
        if (requested) {
          const hit = core.resolvePartByIdOrName(project, requested)
          if (!hit) throw new HttpError(404, `找不到零件 ${requested}`)
          const aligned = alignment.find((row) => row.status === '已对齐' && row.partId === hit.part.id && row.path)
          if (!aligned?.path) throw new HttpError(400, `零件「${requested}」未与 Fusion 对齐`)
          if (core.adoptPartIntent(project, hit.part.id, intentByPath.get(aligned.path))) adopted = 1
        } else {
          for (const row of alignment) {
            if (row.status !== '已对齐' || !row.partId || !row.path) continue
            if (core.adoptPartIntent(project, row.partId, intentByPath.get(row.path))) adopted += 1
          }
        }
        if (adopted > 0) await core.saveProject(fs, sourcePath, project, nodes)
        sendJson(res, 200, {
          ok: true,
          adopted,
          project: core.summarizeProject(project, sourcePath, nodes, tree.designIntent || {}),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/part/writeback-intent') {
        const sourcePath = requireString(body, 'sourcePath')
        const partId = requireString(body, 'partId')
        const tree = await bridge.getStructure()
        const nodes = tree.nodes || []
        const { project } = await core.openProject(fs, sourcePath, nodes)
        const hit = core.resolvePartByIdOrName(project, partId)
        if (!hit) throw new HttpError(404, `找不到零件 ${partId}`)
        const aligned = core.computeAlignment(project, nodes).find((row) => row.status === '已对齐' && row.partId === hit.part.id && row.path)
        if (!aligned?.path) throw new HttpError(400, `零件「${partId}」未与 Fusion 对齐`)
        const extras = {}
        if ('material_hint' in body) extras.material_hint = String(body.material_hint ?? '')
        if ('print_note' in body) extras.print_note = String(body.print_note ?? '')
        const refreshed = await core.writeBackPartIntent(bridge, hit.part, aligned.path, Object.keys(extras).length ? extras : undefined)
        sendJson(res, 200, {
          ok: true,
          fusionPath: aligned.path,
          project: core.summarizeProject(project, sourcePath, refreshed.nodes, refreshed.designIntent || {}),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/print') {
        const sourcePath = requireString(body, 'sourcePath')
        const { nodes, designIntent } = await safeGetStructure(bridge)
        const { project } = await core.openProject(fs, sourcePath, nodes)
        const patch = {}
        for (const key of ['printerId', 'processId', 'filamentId', 'bed']) {
          if (typeof body[key] === 'string') patch[key] = body[key]
        }
        core.setPrintChoice(project, patch)
        await core.saveProject(fs, sourcePath, project, nodes)
        sendJson(res, 200, {
          ok: true,
          project: core.summarizeProject(project, sourcePath, nodes, designIntent),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/export-dir') {
        const sourcePath = requireString(body, 'sourcePath')
        const exportDir = requireString(body, 'exportDir')
        const { nodes, designIntent } = await safeGetStructure(bridge)
        const { project } = await core.openProject(fs, sourcePath, nodes)
        const result = core.setProjectExportDir(project, sourcePath, exportDir)
        if (!result.ok) throw new HttpError(400, result.error)
        await core.saveProject(fs, sourcePath, project, nodes)
        sendJson(res, 200, {
          ok: true,
          exportDir: result.exportDir,
          resolvedExportDir: result.resolvedExportDir,
          project: core.summarizeProject(project, sourcePath, nodes, designIntent),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/variants') {
        const sourcePath = requireString(body, 'sourcePath')
        if (!Array.isArray(body.variants)) throw new HttpError(400, 'variants 必须是数组')
        const { nodes, designIntent } = await safeGetStructure(bridge)
        const { project } = await core.openProject(fs, sourcePath, nodes)
        project.variants = body.variants.map((item) => {
          if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !item.name.trim()) {
            throw new HttpError(400, '每个变体必须包含非空 name')
          }
          const parameters = {}
          if (item.parameters && typeof item.parameters === 'object') {
            for (const [k, v] of Object.entries(item.parameters)) {
              parameters[String(k)] = String(v ?? '')
            }
          }
          return { name: item.name.trim(), parameters }
        })
        await core.saveProject(fs, sourcePath, project, nodes)
        sendJson(res, 200, {
          ok: true,
          project: core.summarizeProject(project, sourcePath, nodes, designIntent),
        }, corsOrigin)
        return
      }

      if (path === '/api/project/export') {
        const sourcePath = requireString(body, 'sourcePath')
        const health = await bridge.getHealth()
        if (!health.hasDesign) throw new HttpError(400, '先连接 Fusion 并打开设计')
        const [params, tree] = await Promise.all([bridge.getParameters(), bridge.getStructure()])
        const { project } = await core.openProject(fs, sourcePath, tree.nodes)
        const warnings = []
        const result = await core.exportProjectBatch(fs, bridge, project, sourcePath, {
          original: body.original !== false,
          variantNames: Array.isArray(body.variants) ? body.variants.map(String) : undefined,
          hasParameters: params.parameters.length > 0,
          documentName: health.documentName || core.fileStem(sourcePath),
          fusionVersion: health.activeDocument?.versionNumber ?? null,
          parameterSchema: params.parameters,
          onWarning: (msg) => warnings.push(msg),
        })
        await core.saveProject(fs, sourcePath, project, tree.nodes)
        sendJson(res, result.failed > 0 ? 500 : 200, {
          ok: result.failed === 0,
          ...result,
          warnings,
        }, corsOrigin)
        return
      }

      if (req.method === 'POST' && path === '/api/fusion/document/open') {
        const body = await readJsonBody(req)
        const result = await bridge.openDocument({
          documentId: typeof body.documentId === 'string' ? body.documentId : undefined,
          documentName: typeof body.documentName === 'string' ? body.documentName : undefined,
          projectName: typeof body.projectName === 'string' ? body.projectName : undefined,
          f3dPath: typeof body.f3dPath === 'string' ? body.f3dPath : undefined,
        })
        sendJson(res, 200, result, corsOrigin)
        return
      }

      if (req.method === 'POST' && path === '/api/fusion/document/close') {
        const body = await readJsonBody(req)
        const result = await bridge.closeDocument({
          documentId: typeof body.documentId === 'string' ? body.documentId : undefined,
          forceDiscard: Boolean(body.forceDiscard),
        })
        sendJson(res, 200, result, corsOrigin)
        return
      }

      if (req.method === 'POST' && path === '/api/project/backup-f3d') {
        const body = await readJsonBody(req)
        const sourcePath = requireString(body, 'path')
        const { health, nodes } = await safeGetStructure(bridge)
        const { project } = await core.openProject(fs, sourcePath, nodes)
        const binding = core.resolveBindingState(project, health)
        const result = await core.backupProjectF3d(bridge, project, sourcePath, {
          force: Boolean(body.force),
          currentVersion: binding.openMatch?.versionNumber ?? null,
        })
        if (!result.skipped) {
          await core.saveProject(fs, sourcePath, project, nodes)
        }
        sendJson(res, 200, result, corsOrigin)
        return
      }

      sendJson(res, 404, { ok: false, error: `未知接口 ${req.method} ${path}` }, corsOrigin)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : (typeof error?.status === 'number' ? error.status : 500)
      const message = error instanceof Error ? error.message : String(error)
      const code = typeof error?.code === 'string' ? error.code : undefined
      sendJson(res, status, { ok: false, error: message, ...(code ? { code } : {}) }, corsOrigin)
    }
  }

  const server = http.createServer((req, res) => {
    void handle(req, res)
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      const addr = server.address()
      boundPort = addr && typeof addr === 'object' ? addr.port : port
      origins = allowedOrigins(boundPort)
      resolveListen()
    })
  })

  let closing = null
  function close() {
    if (closing) return closing
    closing = new Promise((resolveClose) => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
      server.close(() => resolveClose())
    })
    return closing
  }

  if (watchStdin) {
    process.stdin.resume()
    process.stdin.once('end', () => { void close() })
    process.stdin.once('close', () => { void close() })
  }

  return {
    server,
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}`,
    close,
  }
}
