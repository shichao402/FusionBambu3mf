import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { previewMesh, type ParameterInfo } from '@/bridge'
import { decodePreviewMeshParts } from '@/components/viewer/model-viewer'
import type { MeshPart } from '../../threemf/layout'

export type PartDiffSummary = {
  name: string
  label: string
  sizeChanged: boolean
  posChanged: boolean
}

export function computeVariantOverrides(
  variantParams: Record<string, string> | null,
  baseParams: ParameterInfo[],
): Record<string, string> {
  if (!variantParams) return {}
  const sorted: Record<string, string> = {}
  const entries: [string, string][] = []
  for (const param of baseParams) {
    const val = variantParams[param.name]
    if (val !== undefined && val.trim() !== '' && val.trim() !== param.expression.trim()) {
      entries.push([param.name, val.trim()])
    }
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]))
  for (const [k, v] of entries) {
    sorted[k] = v
  }
  return sorted
}

export function canonicalParamKey(overrides: Record<string, string>): string {
  const keys = Object.keys(overrides).sort()
  const normalized: Record<string, string> = {}
  for (const key of keys) {
    normalized[key] = overrides[key]
  }
  return JSON.stringify(normalized)
}

function fmt1(n: number): string {
  return String(Math.round(n * 10) / 10)
}

export function computePartDiffs(current: MeshPart[], baseline: MeshPart[]): PartDiffSummary[] {
  if (!current.length || !baseline.length) return []
  const baseByName = new Map(baseline.map((part) => [part.name, part]))
  const diffs: PartDiffSummary[] = []

  for (const part of current) {
    const base = baseByName.get(part.name)
    if (!base) continue
    const bSize = [
      base.bbox[3] - base.bbox[0],
      base.bbox[4] - base.bbox[1],
      base.bbox[5] - base.bbox[2],
    ]
    const cSize = [
      part.bbox[3] - part.bbox[0],
      part.bbox[4] - part.bbox[1],
      part.bbox[5] - part.bbox[2],
    ]
    const sizeTags: string[] = []
    for (let i = 0; i < 3; i += 1) {
      if (Math.abs(cSize[i] - bSize[i]) >= 0.2) {
        sizeTags.push(`${fmt1(bSize[i])}→${fmt1(cSize[i])}`)
      }
    }

    const posTags: string[] = []
    const axes = ['X', 'Y', 'Z'] as const
    for (let i = 0; i < 3; i += 1) {
      const bc = (base.bbox[i] + base.bbox[i + 3]) / 2
      const cc = (part.bbox[i] + part.bbox[i + 3]) / 2
      const delta = cc - bc
      if (Math.abs(delta) >= 0.5 && sizeTags.length === 0) {
        posTags.push(`Δ${axes[i]} ${delta > 0 ? '+' : ''}${Math.round(delta)}mm`)
      }
    }

    if (sizeTags.length > 0 || posTags.length > 0) {
      const detail = sizeTags.length > 0 ? `${sizeTags.join(' / ')}mm` : posTags.join(' ')
      diffs.push({
        name: part.name,
        label: `${part.name} ${detail}`,
        sizeChanged: sizeTags.length > 0,
        posChanged: posTags.length > 0,
      })
    }
  }
  return diffs
}

export function useVariantPreview(options: {
  enabled: boolean
  connected: boolean
  expectedDocumentId?: string
  overrides: Record<string, string>
  cacheResetKey: string
  debounceMs?: number
}) {
  const debounceMs = options.debounceMs ?? 380
  const canonicalKey = useMemo(() => canonicalParamKey(options.overrides), [options.overrides])
  const [parts, setParts] = useState<MeshPart[]>([])
  const [baselineParts, setBaselineParts] = useState<MeshPart[]>([])
  const [loading, setLoading] = useState(false)
  const [statusText, setStatusText] = useState('')
  const [errorText, setErrorText] = useState('')

  const cacheRef = useRef<Map<string, { parts: MeshPart[]; elapsedMs: number }>>(new Map())
  const inFlightRef = useRef(false)
  const pendingRef = useRef<{ key: string; params: Record<string, string>; force: boolean } | null>(null)
  const activeKeyRef = useRef(canonicalKey)
  const expectedDocRef = useRef(options.expectedDocumentId)
  const latestResetKeyRef = useRef(`${options.expectedDocumentId || ''}::${options.cacheResetKey}`)
  activeKeyRef.current = canonicalKey
  expectedDocRef.current = options.expectedDocumentId

  const drainQueue = useCallback(async () => {
    if (inFlightRef.current) return
    const next = pendingRef.current
    if (!next) return
    pendingRef.current = null

    if (!next.force) {
      const cached = cacheRef.current.get(next.key)
      if (cached) {
        if (next.key === '{}') setBaselineParts(cached.parts)
        if (activeKeyRef.current === next.key) {
          setParts(cached.parts)
          setErrorText('')
          setStatusText('缓存命中 · 0ms')
          setLoading(false)
        }
        return
      }
    }

    inFlightRef.current = true
    setLoading(true)
    setErrorText('')
    try {
      const resp = await previewMesh(next.params, true, expectedDocRef.current)
      const decoded = decodePreviewMeshParts(resp.parts)
      cacheRef.current.set(next.key, { parts: decoded, elapsedMs: resp.elapsedMs })
      if (cacheRef.current.size > 30) {
        const oldest = cacheRef.current.keys().next().value
        if (oldest !== undefined) cacheRef.current.delete(oldest)
      }
      if (next.key === '{}') setBaselineParts(decoded)
      if (activeKeyRef.current === next.key) {
        setParts(decoded)
        setStatusText(`${(resp.elapsedMs / 1000).toFixed(2)}s · Fusion 实时`)
      }
    } catch (err) {
      if (activeKeyRef.current === next.key) {
        setErrorText(err instanceof Error ? err.message : String(err))
      }
    } finally {
      inFlightRef.current = false
      if (pendingRef.current) {
        void drainQueue()
      } else {
        setLoading(false)
      }
    }
  }, [])

  const scheduleFetch = useCallback((key: string, params: Record<string, string>, force: boolean) => {
    pendingRef.current = { key, params, force }
    void drainQueue()
  }, [drainQueue])

  // Clear cache only when bound document or Fusion baseline actually changes
  useEffect(() => {
    const combinedResetKey = `${options.expectedDocumentId || ''}::${options.cacheResetKey}`
    if (latestResetKeyRef.current !== combinedResetKey) {
      latestResetKeyRef.current = combinedResetKey
      cacheRef.current.clear()
      setParts([])
      setBaselineParts([])
      setStatusText('')
      setErrorText('')
    }
  }, [options.cacheResetKey, options.expectedDocumentId])

  // Ensure baseline mesh is cached once connected so part diffs always show
  useEffect(() => {
    if (!options.enabled || !options.connected) return
    if (cacheRef.current.has('{}')) {
      setBaselineParts(cacheRef.current.get('{}')!.parts)
      return
    }
    if (canonicalKey !== '{}') {
      // Queue baseline silently after current key if nothing pending
      const baseOnly = async () => {
        try {
          if (cacheRef.current.has('{}')) return
          const resp = await previewMesh({}, true, expectedDocRef.current)
          const decoded = decodePreviewMeshParts(resp.parts)
          cacheRef.current.set('{}', { parts: decoded, elapsedMs: resp.elapsedMs })
          setBaselineParts(decoded)
        } catch {
          // Baseline diff is optional
        }
      }
      void baseOnly()
    }
  }, [canonicalKey, options.connected, options.enabled])

  // Trigger preview strictly on canonicalKey changes
  useEffect(() => {
    if (!options.enabled || !options.connected) return
    const cached = cacheRef.current.get(canonicalKey)
    if (cached) {
      setParts(cached.parts)
      setErrorText('')
      setStatusText('缓存命中 · 0ms')
      if (canonicalKey === '{}') setBaselineParts(cached.parts)
      return
    }
    const parsed = JSON.parse(canonicalKey) as Record<string, string>
    const timer = window.setTimeout(() => {
      scheduleFetch(canonicalKey, parsed, false)
    }, debounceMs)
    return () => window.clearTimeout(timer)
  }, [canonicalKey, debounceMs, options.connected, options.enabled, scheduleFetch])

  const refresh = useCallback(() => {
    if (!options.connected) return
    const parsed = JSON.parse(canonicalKey) as Record<string, string>
    scheduleFetch(canonicalKey, parsed, true)
  }, [canonicalKey, options.connected, scheduleFetch])

  const partDiffs = useMemo(
    () => (canonicalKey === '{}' ? [] : computePartDiffs(parts, baselineParts)),
    [baselineParts, canonicalKey, parts],
  )

  return { parts, loading, statusText, errorText, partDiffs, refresh }
}
