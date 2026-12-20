import http from 'node:http'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import * as core from '../core/index'
import { startServer } from './server.mjs'

function mesh3mf() {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" unit="millimeter">
  <resources>
    <object id="1" type="model" name="挂壁滑轨">
      <mesh><vertices><vertex x="0" y="0" z="0"/></vertices><triangles></triangles></mesh>
    </object>
  </resources>
  <build><item objectid="1"/></build>
</model>`
  return zipSync({ '3D/3dmodel.model': strToU8(xml) })
}

function makeFixture() {
  const files = new Map()
  const fs = {
    platform: 'posix',
    async readBytes(path) {
      const hit = files.get(path)
      if (!hit) throw new Error(`ENOENT: ${path}`)
      return hit.slice()
    },
    async writeBytes(path, bytes) {
      files.set(path, bytes.slice())
    },
  }
  const nodes = [
    {
      kind: 'component',
      name: '挂壁滑轨:1',
      componentName: '挂壁滑轨',
      path: '挂壁滑轨:1',
      printIntent: { wall_loops: '5', sparse_infill_density: '25%', material_hint: 'PETG' },
      children: [
        {
          kind: 'body',
          name: '挂壁滑轨',
          componentName: '挂壁滑轨',
          path: '挂壁滑轨:1/挂壁滑轨',
          printIntent: { wall_loops: '5', sparse_infill_density: '25%', material_hint: 'PETG' },
          children: [],
        },
      ],
    },
  ]
  const bridge = {
    async getHealth() {
      return { ok: true, version: '0.1.2', documentName: '水位阀挂架', hasDesign: true }
    },
    async getParameters() {
      return { parameters: [{ name: 'water_level', expression: '140 mm', comment: '', unit: 'mm' }] }
    },
    async getStructure() {
      return { nodes, designIntent: { material_hint: 'PETG' } }
    },
    async applyParameters() {
      return { ok: true }
    },
    async restoreParameters() {
      return { ok: true }
    },
    async exportMesh() {
      files.set('/tmp/mesh.3mf', mesh3mf())
      return { path: '/tmp/mesh.3mf' }
    },
    async setAttributes(path, attributes) {
      return { ok: true, path, attributes }
    },
  }
  return { files, fs, bridge }
}

function rawRequest(port, { method = 'GET', path = '/api/health', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ status: res.statusCode, headers: res.headers, json: text ? JSON.parse(text) : null })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(JSON.stringify(body))
    req.end()
  })
}

let activeServer = null
afterEach(async () => {
  if (activeServer) {
    await activeServer.close()
    activeServer = null
  }
  core.setPlatform('windows')
})

describe('local HTTP API server', () => {
  it('serves health, fusion state, presets, and full 3mf lifecycle', async () => {
    core.setPlatform('posix')
    const { fs, bridge, files } = makeFixture()
    activeServer = await startServer({ core, port: 0, bridge, fs })
    const port = activeServer.port

    const health = await rawRequest(port, { path: '/api/health' })
    expect(health.status).toBe(200)
    expect(health.json.ok).toBe(true)
    expect(health.json.fusion.documentName).toBe('水位阀挂架')

    const state = await rawRequest(port, { path: '/api/fusion/state' })
    expect(state.status).toBe(200)
    expect(state.json.designIntent.material_hint).toBe('PETG')

    const presets = await rawRequest(port, { path: '/api/presets' })
    expect(presets.status).toBe(200)
    expect(presets.json.printers.length).toBeGreaterThan(0)

    const created = await rawRequest(port, {
      method: 'POST',
      path: '/api/project/create',
      headers: { 'Content-Type': 'application/json' },
      body: { targetPath: '/work/valve.3mf' },
    })
    expect(created.status).toBe(200)
    expect(created.json.seededCount).toBe(1)
    expect(created.json.project.parts[0].metadata.wall_loops).toBe('5')

    const updated = await rawRequest(port, {
      method: 'POST',
      path: '/api/project/part/update',
      headers: { 'Content-Type': 'application/json' },
      body: { sourcePath: '/work/valve.3mf', partId: '挂壁滑轨', metadata: { wall_loops: '6' } },
    })
    expect(updated.status).toBe(200)
    expect(updated.json.project.parts[0].metadata.wall_loops).toBe('6')

    const printed = await rawRequest(port, {
      method: 'POST',
      path: '/api/project/print',
      headers: { 'Content-Type': 'application/json' },
      body: { sourcePath: '/work/valve.3mf', bed: 'Textured PEI Plate' },
    })
    expect(printed.status).toBe(200)
    expect(printed.json.project.print.bed).toBe('Textured PEI Plate')

    const variants = await rawRequest(port, {
      method: 'POST',
      path: '/api/project/variants',
      headers: { 'Content-Type': 'application/json' },
      body: { sourcePath: '/work/valve.3mf', variants: [{ name: '高水位', parameters: { water_level: '180 mm' } }] },
    })
    expect(variants.status).toBe(200)
    expect(variants.json.project.variants).toHaveLength(1)

    const exported = await rawRequest(port, {
      method: 'POST',
      path: '/api/project/export',
      headers: { 'Content-Type': 'application/json' },
      body: { sourcePath: '/work/valve.3mf', original: true, variants: ['高水位'] },
    })
    expect(exported.status).toBe(200)
    expect(exported.json.failed).toBe(0)
    expect(exported.json.jobs).toHaveLength(2)
    expect(files.has('/work/变体/valve.3mf')).toBe(true)
    expect(files.has('/work/变体/高水位.3mf')).toBe(true)
  })

  it('enforces loopback Host and exact Origin CORS allowlist', async () => {
    const { fs, bridge } = makeFixture()
    activeServer = await startServer({ core, port: 0, bridge, fs })
    const port = activeServer.port

    const badHost = await rawRequest(port, { path: '/api/health', headers: { Host: 'evil.example.com' } })
    expect(badHost.status).toBe(403)

    const badOrigin = await rawRequest(port, { path: '/api/health', headers: { Origin: 'https://evil.example.com' } })
    expect(badOrigin.status).toBe(403)

    const winTauri = await rawRequest(port, { path: '/api/health', headers: { Origin: 'http://tauri.localhost' } })
    expect(winTauri.status).toBe(200)
    expect(winTauri.headers['access-control-allow-origin']).toBe('http://tauri.localhost')

    const macTauri = await rawRequest(port, { path: '/api/health', headers: { Origin: 'tauri://localhost' } })
    expect(macTauri.status).toBe(200)
    expect(macTauri.headers['access-control-allow-origin']).toBe('tauri://localhost')
  })
})
