export type VersionKind =
  'auto' | 'manual' | 'import' | 'reimport' | 'restore' | 'conflict'

export type VersionEventKind = 'import' | 'reimport'

export interface ProjectDataLike {
  title: string
  text: string
  styles?: ReadonlyArray<unknown>
  doc?: unknown
  readings?: unknown
  pickedReadings?: unknown
  source?: unknown
  importJob?: { status?: string }
  tags?: ReadonlyArray<string>
  archived?: boolean
}

export interface ProjectVersionSummary {
  id: string
  projectId: string
  revision: number
  parentVersionId: string | null
  restoredFromVersionId: string | null
  authorId: string
  authorName: string
  kind: VersionKind
  label: string | null
  createdAt: number
  textPreview: string
  charCount: number
}

export interface ProjectVersionDetail<
  TData = ProjectDataLike,
> extends ProjectVersionSummary {
  data: TData
}

export interface SyncConflict {
  projectId: string
  conflictVersionId: string | null
  serverRevision: number
  reason?: 'edit' | 'delete'
}

export type SyncVersionDecision =
  | { create: false }
  | { create: true; kind: VersionKind; snapshotCurrentFirst: boolean }

export type SyncWriteDecision =
  | { action: 'insert'; nextRevision: 1 }
  | { action: 'skip' }
  | { action: 'update'; nextRevision: number }
  | {
      action: 'conflict'
      serverRevision: number
      baseRevision: number
      reason: 'edit' | 'delete'
    }

export const AUTO_VERSION_INTERVAL_MS = 5 * 60 * 1000
export const AUTO_VERSION_CHAR_DELTA = 120
export const MAX_AUTO_VERSIONS_PER_PROJECT = 100
export const MAX_VERSION_LABEL_LENGTH = 80
export const TEXT_PREVIEW_MAX_CHARS = 160

export function buildTextPreview(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  const chars = Array.from(collapsed)
  if (chars.length <= TEXT_PREVIEW_MAX_CHARS) return collapsed
  return `${chars
    .slice(0, TEXT_PREVIEW_MAX_CHARS - 1)
    .join('')
    .trimEnd()}…`
}

export function countTextChars(text: string): number {
  const compact = text.replace(/\s+/g, '')
  if (!compact) return 0
  return Array.from(compact).length
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(canonicalize)
  const record = value as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    const entry = record[key]
    if (entry !== undefined) {
      sorted[key] = canonicalize(entry)
    }
  }
  return sorted
}

function canonicalContentSnapshot(data: ProjectDataLike): string {
  return JSON.stringify(
    canonicalize({
      title: data.title,
      text: data.text,
      styles: data.styles && data.styles.length > 0 ? data.styles : undefined,
      doc: data.doc,
      readings: data.readings,
      pickedReadings: data.pickedReadings,
      source: data.source,
    }),
  )
}

export function versionContentEquals(
  a: ProjectDataLike,
  b: ProjectDataLike,
): boolean {
  return canonicalContentSnapshot(a) === canonicalContentSnapshot(b)
}

export function estimateTextChange(before: string, after: string): number {
  if (before === after) return 0
  let prefix = 0
  const maxPrefix = Math.min(before.length, after.length)
  while (
    prefix < maxPrefix &&
    before.charCodeAt(prefix) === after.charCodeAt(prefix)
  ) {
    prefix++
  }
  let suffix = 0
  const maxSuffix = Math.min(before.length - prefix, after.length - prefix)
  while (
    suffix < maxSuffix &&
    before.charCodeAt(before.length - 1 - suffix) ===
      after.charCodeAt(after.length - 1 - suffix)
  ) {
    suffix++
  }
  const beforeMid = before.length - prefix - suffix
  const afterMid = after.length - prefix - suffix
  return Math.max(beforeMid, afterMid)
}

export function isSignificantTextChange(
  before: string,
  after: string,
): boolean {
  const changed = estimateTextChange(before, after)
  if (changed >= AUTO_VERSION_CHAR_DELTA) return true
  if (before.length >= 20 && changed >= Math.ceil(before.length * 0.5)) {
    return true
  }
  return false
}

// Restores document content from `target` while keeping current project
// organization metadata (`tags`, `archived`) and never reviving a stale `importJob`.
export function mergeRestoredProjectData<T extends ProjectDataLike>(
  current: T | null,
  target: T,
): T {
  const {
    importJob: _targetJob,
    tags: _targetTags,
    archived: _targetArchived,
    ...content
  } = target
  return {
    ...content,
    ...(current?.tags && current.tags.length > 0
      ? { tags: [...current.tags] }
      : {}),
    ...(current?.archived ? { archived: true } : {}),
  } as T
}

export function shouldCreateSyncVersion(args: {
  latest: { createdAt: number; kind: VersionKind; data: ProjectDataLike } | null
  existingData?: ProjectDataLike | null
  existingDeleted?: boolean
  nextData: ProjectDataLike
  now: number
  eventKind?: VersionEventKind
}): SyncVersionDecision {
  const { latest, existingData, existingDeleted, nextData, now, eventKind } =
    args

  if (
    (nextData.importJob?.status === 'queued' ||
      nextData.importJob?.status === 'running') &&
    nextData.text.trim().length === 0
  ) {
    return { create: false }
  }

  if (eventKind === 'import') {
    return { create: true, kind: 'import', snapshotCurrentFirst: false }
  }

  if (eventKind === 'reimport') {
    return { create: true, kind: 'reimport', snapshotCurrentFirst: true }
  }

  if (!latest) {
    return {
      create: true,
      kind: nextData.source ? 'import' : 'auto',
      snapshotCurrentFirst: false,
    }
  }

  if (existingDeleted) {
    return { create: true, kind: 'auto', snapshotCurrentFirst: false }
  }

  if (versionContentEquals(latest.data, nextData)) {
    return { create: false }
  }

  const significantJumpFromExisting = Boolean(
    existingData && isSignificantTextChange(existingData.text, nextData.text),
  )
  const significantChangeFromLatest = isSignificantTextChange(
    latest.data.text,
    nextData.text,
  )

  if (
    now - latest.createdAt >= AUTO_VERSION_INTERVAL_MS ||
    significantChangeFromLatest ||
    significantJumpFromExisting
  ) {
    return {
      create: true,
      kind: 'auto',
      snapshotCurrentFirst: significantJumpFromExisting,
    }
  }

  return { create: false }
}

export function decideSyncWrite(args: {
  existing: {
    updatedAt: number
    revision: number
    deleted: boolean
    data: ProjectDataLike | null
  } | null
  incoming: {
    updatedAt: number
    deleted: boolean
    baseRevision?: number
    data?: ProjectDataLike
  }
}): SyncWriteDecision {
  const { existing, incoming } = args

  if (!existing) {
    return { action: 'insert', nextRevision: 1 }
  }

  // Edit wins over a deleted server head so offline edits are never hidden
  // behind a deleted project where version history cannot be opened.
  if (existing.deleted && !incoming.deleted && incoming.data) {
    return { action: 'update', nextRevision: existing.revision + 1 }
  }

  if (incoming.baseRevision !== undefined) {
    if (incoming.baseRevision < existing.revision) {
      if (incoming.deleted) {
        if (!existing.deleted) {
          return {
            action: 'conflict',
            serverRevision: existing.revision,
            baseRevision: incoming.baseRevision,
            reason: 'delete',
          }
        }
        return { action: 'skip' }
      }
      if (incoming.data) {
        if (
          !existing.data ||
          !versionContentEquals(existing.data, incoming.data)
        ) {
          return {
            action: 'conflict',
            serverRevision: existing.revision,
            baseRevision: incoming.baseRevision,
            reason: 'edit',
          }
        }
        return { action: 'skip' }
      }
      return { action: 'skip' }
    }

    if (incoming.baseRevision === existing.revision) {
      if (incoming.deleted && existing.deleted) {
        return { action: 'skip' }
      }
      if (
        !incoming.deleted &&
        !existing.deleted &&
        incoming.updatedAt === existing.updatedAt &&
        existing.data &&
        incoming.data &&
        versionContentEquals(existing.data, incoming.data) &&
        JSON.stringify(canonicalize(existing.data)) ===
          JSON.stringify(canonicalize(incoming.data))
      ) {
        return { action: 'skip' }
      }
      return { action: 'update', nextRevision: existing.revision + 1 }
    }

    if (incoming.updatedAt > existing.updatedAt) {
      if (incoming.deleted && existing.deleted) {
        return { action: 'skip' }
      }
      return { action: 'update', nextRevision: existing.revision + 1 }
    }

    return { action: 'skip' }
  }

  if (incoming.updatedAt > existing.updatedAt) {
    if (incoming.deleted && existing.deleted) {
      return { action: 'skip' }
    }
    return { action: 'update', nextRevision: existing.revision + 1 }
  }

  return { action: 'skip' }
}

export function normalizeVersionLabel(
  label: string | null | undefined,
): string | null {
  if (typeof label !== 'string') return null
  const collapsed = label.replace(/\s+/g, ' ').trim()
  if (!collapsed) return null
  const chars = Array.from(collapsed)
  if (chars.length <= MAX_VERSION_LABEL_LENGTH) return collapsed
  return chars.slice(0, MAX_VERSION_LABEL_LENGTH).join('').trimEnd()
}

export function isKeyVersion(
  v: Pick<ProjectVersionSummary, 'kind' | 'label'>,
): boolean {
  return v.kind !== 'auto' || Boolean(v.label && v.label.trim().length > 0)
}
