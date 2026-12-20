import type { Project3mf } from '../../threemf/package'

export type ProjectSession = {
  id: number
  sourcePath: string
  project: Project3mf
  dirty: boolean
  saveSeq: number
}

export function createSession(
  id: number,
  sourcePath: string,
  project: Project3mf,
  dirty = false,
): ProjectSession {
  return {
    id,
    sourcePath,
    project,
    dirty,
    saveSeq: dirty ? 1 : 0,
  }
}

export function mutateSession(
  current: ProjectSession | null,
  expectedId: number,
  nextProject: Project3mf,
): ProjectSession | null {
  if (!current || current.id !== expectedId) return null
  return {
    ...current,
    project: nextProject,
    dirty: true,
    saveSeq: current.saveSeq + 1,
  }
}

export function shouldFlushSession(session: ProjectSession | null): boolean {
  return Boolean(session && session.dirty && session.sourcePath)
}

export function markSessionSaved(
  current: ProjectSession | null,
  expectedId: number,
  savedSeq: number,
): ProjectSession | null {
  if (!current || current.id !== expectedId) return current
  if (current.saveSeq !== savedSeq) return current
  return {
    ...current,
    dirty: false,
  }
}
