import { describe, expect, it } from 'vitest'
import {
  createSession,
  markSessionSaved,
  mutateSession,
  shouldFlushSession,
} from './project-session'

const stubProject = (label: string) => ({
  files: {},
  objects: [],
  plateXml: '',
  assembleXml: '',
  variants: [{ name: label, parameters: {} }],
  exportDir: '变体',
  members: null,
})

describe('project session', () => {
  it('never flushes a clean session', () => {
    const s = createSession(1, 'D:/ws/a/a.3mf', stubProject('v1'), false)
    expect(shouldFlushSession(s)).toBe(false)
    expect(shouldFlushSession(null)).toBe(false)

    const dirty = mutateSession(s, 1, stubProject('v2'))!
    expect(shouldFlushSession(dirty)).toBe(true)
    expect(dirty.saveSeq).toBe(1)

    const saved = markSessionSaved(dirty, 1, dirty.saveSeq)!
    expect(shouldFlushSession(saved)).toBe(false)
  })

  it('rejects stale async mutations after switching projects', () => {
    const sessionA = createSession(1, 'D:/ws/三合一/三合一.3mf', stubProject('A'), false)
    // User switches to project B (id = 2)
    const sessionB = createSession(2, 'D:/ws/推拉干燥盒/推拉干燥盒.3mf', stubProject('B'), false)
    expect(sessionA.id).not.toBe(sessionB.id)

    // In-flight async callback from project A finishes late and tries to commit
    const rejected = mutateSession(sessionB, sessionA.id, stubProject('A-mutated'))
    expect(rejected).toBeNull()
    expect(sessionB.project.variants[0].name).toBe('B')
    expect(sessionB.dirty).toBe(false)
  })

  it('keeps dirty flag when edits arrive during an in-flight save', () => {
    const s0 = createSession(1, 'D:/ws/a/a.3mf', stubProject('v0'), false)
    const s1 = mutateSession(s0, 1, stubProject('v1'))!
    const snapshotSeq = s1.saveSeq

    // User edits again while save of snapshotSeq is still running
    const s2 = mutateSession(s1, 1, stubProject('v2'))!
    expect(s2.saveSeq).toBe(snapshotSeq + 1)

    // Earlier save completes -> must NOT clear dirty flag
    const afterOldSave = markSessionSaved(s2, 1, snapshotSeq)!
    expect(afterOldSave.dirty).toBe(true)
    expect(shouldFlushSession(afterOldSave)).toBe(true)

    // Newer save completes -> clears dirty flag
    const afterNewSave = markSessionSaved(afterOldSave, 1, s2.saveSeq)!
    expect(afterNewSave.dirty).toBe(false)
  })
})
