import { listParts, updatePart, type MetadataMap, type PartRecord, type Project3mf } from './package'

export const PRINT_INTENT_META_KEYS = [
  'wall_loops',
  'top_shell_layers',
  'bottom_shell_layers',
  'sparse_infill_density',
  'sparse_infill_pattern',
] as const

export const VALID_SUBTYPES = new Set([
  'normal_part',
  'modifier_part',
  'negative_part',
  'support_enforcer',
  'support_blocker',
])

export type PrintIntentKey = 'subtype' | (typeof PRINT_INTENT_META_KEYS)[number]
export type PrintIntentMap = Record<string, string>

export type PrintIntentPatch = {
  subtype?: string
  metadata: MetadataMap
}

export type IntentDiffItem = {
  key: PrintIntentKey
  fusionValue: string
  projectValue: string
}

export function extractSlicerPatch(intent: PrintIntentMap | undefined): PrintIntentPatch {
  const metadata: MetadataMap = {}
  let subtype: string | undefined
  if (!intent) return { metadata }

  const rawSubtype = intent.subtype?.trim()
  if (rawSubtype && VALID_SUBTYPES.has(rawSubtype)) {
    subtype = rawSubtype
  }

  for (const key of PRINT_INTENT_META_KEYS) {
    const value = intent[key]?.trim()
    if (value) metadata[key] = value
  }

  return subtype ? { subtype, metadata } : { metadata }
}

export function applyPartIntent(project: Project3mf, partId: string, intent: PrintIntentMap | undefined): boolean {
  const patch = extractSlicerPatch(intent)
  if (!patch.subtype && !Object.keys(patch.metadata).length) return false
  updatePart(project, partId, {
    subtype: patch.subtype,
    metadata: Object.keys(patch.metadata).length ? patch.metadata : undefined,
  })
  return true
}

export function applyIntentsByMember(project: Project3mf, intentByPath: Map<string, PrintIntentMap>): number {
  if (!project.members?.length || !intentByPath.size) return 0
  const parts = listParts(project)
  let applied = 0
  for (const member of project.members) {
    const intent = intentByPath.get(member.path)
    if (!intent) continue
    const hit = parts.find((row) => row.part.metadata.name === member.name)
    if (!hit) continue
    if (applyPartIntent(project, hit.part.id, intent)) applied += 1
  }
  return applied
}

export function diffPartIntent(part: PartRecord, intent: PrintIntentMap | undefined): IntentDiffItem[] {
  const patch = extractSlicerPatch(intent)
  const diffs: IntentDiffItem[] = []
  if (patch.subtype && patch.subtype !== part.subtype) {
    diffs.push({
      key: 'subtype',
      fusionValue: patch.subtype,
      projectValue: part.subtype || 'normal_part',
    })
  }
  for (const key of PRINT_INTENT_META_KEYS) {
    const fusionValue = patch.metadata[key]
    if (!fusionValue) continue
    const projectValue = (part.metadata[key] || '').trim()
    if (fusionValue !== projectValue) {
      diffs.push({ key, fusionValue, projectValue })
    }
  }
  return diffs
}

export function intentPayloadFromPart(
  part: PartRecord,
  extras?: { material_hint?: string; print_note?: string },
): Record<string, string> {
  const payload: Record<string, string> = {
    subtype: part.subtype && part.subtype !== 'normal_part' ? part.subtype : '',
  }
  for (const key of PRINT_INTENT_META_KEYS) {
    payload[key] = (part.metadata[key] || '').trim()
  }
  if (extras) {
    if ('material_hint' in extras) payload.material_hint = (extras.material_hint || '').trim()
    if ('print_note' in extras) payload.print_note = (extras.print_note || '').trim()
  }
  return payload
}
