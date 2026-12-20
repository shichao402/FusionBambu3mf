import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { applyIntentsByMember, diffPartIntent, extractSlicerPatch, intentPayloadFromPart } from './intent'
import { createFromFusionMesh, derivePackage, readProject, toBytes } from './package'

function model(objects: { id: string; name: string; z: string }[]): string {
  const body = objects.map((objectNode) => `
    <object id="${objectNode.id}" type="model" name="${objectNode.name}">
      <mesh>
        <vertices><vertex x="0" y="0" z="${objectNode.z}"/></vertices>
        <triangles></triangles>
      </mesh>
    </object>`).join('')
  const items = objects.map((objectNode) => `<item objectid="${objectNode.id}"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" unit="millimeter">
  <resources>${body}</resources>
  <build>${items}</build>
</model>`
}

function pack(files: Record<string, string>): Uint8Array {
  const encoded: Record<string, Uint8Array> = {}
  Object.keys(files).forEach((name) => {
    encoded[name] = strToU8(files[name])
  })
  return zipSync(encoded)
}

describe('print intent', () => {
  it('filters to whitelisted slicer keys and valid subtypes', () => {
    const patch = extractSlicerPatch({
      subtype: 'modifier_part',
      wall_loops: ' 5 ',
      top_shell_layers: '4',
      bottom_shell_layers: '',
      sparse_infill_density: '25%',
      sparse_infill_pattern: 'gyroid',
      material_hint: 'PETG',
      print_note: '侧躺打印',
      unknown_key: 'foo',
    })
    expect(patch).toEqual({
      subtype: 'modifier_part',
      metadata: {
        wall_loops: '5',
        top_shell_layers: '4',
        sparse_infill_density: '25%',
        sparse_infill_pattern: 'gyroid',
      },
    })

    const invalid = extractSlicerPatch({
      subtype: 'invalid_type',
      wall_loops: '3',
    })
    expect(invalid).toEqual({
      metadata: { wall_loops: '3' },
    })
  })

  it('seeds intents on create and preserves them across save/load/derive without writing hint keys', () => {
    const meshBytes = pack({
      '3D/3dmodel.model': model([
        { id: '1', name: '挂壁滑轨', z: '0' },
        { id: '2', name: '滑块托架', z: '0' },
      ]),
    })
    const project = createFromFusionMesh(meshBytes, '水位阀挂架')
    project.members = [
      { path: '挂壁滑轨:1/挂壁滑轨', name: '挂壁滑轨' },
      { path: '滑块托架:1/滑块托架', name: '滑块托架' },
    ]
    const intents = new Map<string, Record<string, string>>([
      ['挂壁滑轨:1/挂壁滑轨', {
        wall_loops: '5',
        sparse_infill_density: '25%',
        sparse_infill_pattern: 'gyroid',
        material_hint: 'PETG',
        print_note: '侧躺打印，零支撑',
      }],
    ])
    expect(applyIntentsByMember(project, intents)).toBe(1)

    const saved = toBytes(project)
    const xml = strFromU8(unzipSync(saved)['Metadata/model_settings.config'])
    expect(xml).toContain('key="wall_loops" value="5"')
    expect(xml).toContain('key="sparse_infill_pattern" value="gyroid"')
    expect(xml).not.toContain('material_hint')
    expect(xml).not.toContain('print_note')

    const reloaded = readProject(saved)
    const derived = derivePackage(reloaded, meshBytes, '水位阀挂架')
    const rail = derived.project.objects.find((obj) => obj.metadata.name === '挂壁滑轨')
    expect(rail?.parts[0]?.metadata.wall_loops).toBe('5')
    expect(rail?.parts[0]?.metadata.sparse_infill_density).toBe('25%')
    expect(rail?.parts[0]?.metadata.sparse_infill_pattern).toBe('gyroid')
    expect(rail?.parts[0]?.metadata.material_hint).toBeUndefined()
  })

  it('diffs only differing slicer fields specified by Fusion', () => {
    const part = {
      id: '1',
      subtype: 'normal_part',
      metadata: {
        name: '挂壁滑轨',
        wall_loops: '4',
        sparse_infill_density: '25%',
      },
    }
    expect(diffPartIntent(part, {
      wall_loops: '5',
      sparse_infill_density: '25%',
      top_shell_layers: '5',
      material_hint: 'PETG',
    })).toEqual([
      { key: 'wall_loops', fusionValue: '5', projectValue: '4' },
      { key: 'top_shell_layers', fusionValue: '5', projectValue: '' },
    ])
    expect(diffPartIntent(part, { subtype: 'normal_part', material_hint: 'PETG' })).toEqual([])
  })

  it('builds a writeback payload that clears unset keys and handles subtype and hints', () => {
    const normalPart = {
      id: '1',
      subtype: 'normal_part',
      metadata: {
        name: '挂壁滑轨',
        wall_loops: '5',
        sparse_infill_pattern: 'gyroid',
      },
    }
    expect(intentPayloadFromPart(normalPart, { material_hint: 'PETG', print_note: '侧躺' })).toEqual({
      subtype: '',
      wall_loops: '5',
      top_shell_layers: '',
      bottom_shell_layers: '',
      sparse_infill_density: '',
      sparse_infill_pattern: 'gyroid',
      material_hint: 'PETG',
      print_note: '侧躺',
    })

    const modifierPart = {
      id: '2',
      subtype: 'modifier_part',
      metadata: { name: '加强区', sparse_infill_density: '60%' },
    }
    expect(intentPayloadFromPart(modifierPart)).toEqual({
      subtype: 'modifier_part',
      wall_loops: '',
      top_shell_layers: '',
      bottom_shell_layers: '',
      sparse_infill_density: '60%',
      sparse_infill_pattern: '',
    })
  })
})
