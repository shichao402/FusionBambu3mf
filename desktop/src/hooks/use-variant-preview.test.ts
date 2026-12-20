import { describe, expect, it } from 'vitest'
import type { ParameterInfo } from '@/bridge'
import type { MeshPart } from '../../threemf/layout'
import { canonicalParamKey, computePartDiffs, computeVariantOverrides } from './use-variant-preview'

const baseParams: ParameterInfo[] = [
  { name: 'rim_width', expression: '21 mm', comment: '', unit: 'mm' },
  { name: 'water_level', expression: '140 mm', comment: '', unit: 'mm' },
  { name: 'tank_height', expression: '280 mm', comment: '', unit: 'mm' },
]

function makePart(name: string, bbox: [number, number, number, number, number, number]): MeshPart {
  return { id: name, name, vertices: new Float32Array(0), indices: new Uint32Array(0), bbox }
}

describe('use-variant-preview helpers', () => {
  it('computes canonical overrides ignoring unchanged or blank entries', () => {
    const a = computeVariantOverrides({ water_level: '170 mm', rim_width: '21 mm', tank_height: '  ' }, baseParams)
    expect(a).toEqual({ water_level: '170 mm' })
    expect(canonicalParamKey({ water_level: '170 mm', rim_width: '33 mm' })).toBe(
      canonicalParamKey({ rim_width: '33 mm', water_level: '170 mm' }),
    )
  })

  it('detects both size deltas and pure assembly position deltas', () => {
    const baseline = [
      makePart('挂壁滑轨', [-37, -15, -175, 22, 15, 9]),
      makePart('滑块托架', [2, -22, -110, 90, 31.35, -64]),
      makePart('顶紧嵌装方螺母', [-32.75, -10.5, -90.5, -23.75, 10.5, -69.5]),
    ]
    const variant = [
      makePart('挂壁滑轨', [-49, -15, -175, 22, 15, 9]),
      makePart('滑块托架', [2, -22, 115, 90, 31.35, 161]),
      makePart('顶紧嵌装方螺母', [-44.75, -10.5, -90.5, -35.75, 10.5, -69.5]),
    ]
    const diffs = computePartDiffs(variant, baseline)
    expect(diffs).toHaveLength(3)
    expect(diffs.find((d) => d.name === '挂壁滑轨')?.label).toBe('挂壁滑轨 59→71mm')
    expect(diffs.find((d) => d.name === '滑块托架')?.label).toBe('滑块托架 ΔZ +225mm')
    expect(diffs.find((d) => d.name === '顶紧嵌装方螺母')?.label).toBe('顶紧嵌装方螺母 ΔX -12mm')
  })
})
