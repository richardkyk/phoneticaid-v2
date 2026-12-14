import { createServerFn } from '@tanstack/react-start'
import z from 'zod'
import { MAX_SYNC_MESSAGE, ProjectDataSchema } from '../sync/functions'
import type { ProjectData, SyncedProject } from '../sync/functions'
import {
  mergeRestoredProjectData,
  normalizeVersionLabel,
  versionContentEquals,
} from './core'
import type { ProjectVersionDetail, ProjectVersionSummary } from './core'

const ListProjectVersionsSchema = z.object({
  projectId: z.string().min(1).max(64),
  limit: z.number().int().min(1).max(200).optional(),
})

const GetProjectVersionSchema = z.object({
  projectId: z.string().min(1).max(64),
  versionId: z.string().min(1).max(64),
})

const SaveProjectVersionSchema = z.object({
  projectId: z.string().min(1).max(64),
  label: z.string().max(200).nullable().optional(),
})

const RenameProjectVersionSchema = z.object({
  projectId: z.string().min(1).max(64),
  versionId: z.string().min(1).max(64),
  label: z.string().max(200).nullable(),
})

const RestoreProjectVersionSchema = z.object({
  projectId: z.string().min(1).max(64),
  versionId: z.string().min(1).max(64),
  client: z.string().max(64).optional(),
})

export type ListProjectVersionsResult =
  | {
      ok: true
      versions: Array<ProjectVersionSummary>
      currentRevision: number
    }
  | { ok: false; error: 'signed-out' | 'not-found' }

export type GetProjectVersionResult =
  | {
      ok: true
      version: ProjectVersionDetail<ProjectData>
    }
  | { ok: false; error: 'signed-out' | 'not-found' }

export type SaveProjectVersionResult =
  | {
      ok: true
      version: ProjectVersionSummary
    }
  | { ok: false; error: 'signed-out' | 'not-found' }

export type RenameProjectVersionResult =
  | {
      ok: true
      version: ProjectVersionSummary
    }
  | { ok: false; error: 'signed-out' | 'not-found' }

export type RestoreProjectVersionResult =
  | {
      ok: true
      project: SyncedProject
      version: ProjectVersionSummary
    }
  | { ok: false; error: 'signed-out' | 'not-found' | 'conflict' }

interface ProjectHeadRow {
  id: string
  updated_at: number
  deleted: number
  data: string | null
  revision: number
}

function parseStoredProjectData(raw: string | null): ProjectData | null {
  if (!raw) return null
  try {
    const parsed = ProjectDataSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export const listProjectVersions = createServerFn({ method: 'POST' })
  .validator(ListProjectVersionsSchema)
  .handler(async ({ data }): Promise<ListProjectVersionsResult> => {
    const { currentUser } = await import('../auth')
    const user = await currentUser()
    if (!user) return { ok: false, error: 'signed-out' }

    const { env: cf } = await import('cloudflare:workers')
    const { mapVersionSummary } = await import('./db')
    const db = cf.DB

    const projectRow = await db
      .prepare(
        `select id, revision, deleted from project where user_id = ?1 and id = ?2`,
      )
      .bind(user.id, data.projectId)
      .first<{ id: string; revision: number; deleted: number }>()

    if (!projectRow || projectRow.deleted) {
      return { ok: false, error: 'not-found' }
    }

    const limit = data.limit ?? 100
    const res = await db
      .prepare(
        `select id, project_id, revision, parent_version_id, restored_from_version_id,
                author_id, author_name, kind, label, created_at, text_preview, char_count
         from project_version
         where owner_id = ?1 and project_id = ?2
         order by created_at desc, revision desc, id desc
         limit ?3`,
      )
      .bind(user.id, data.projectId, limit)
      .all<import('./db').ProjectVersionSummaryRow>()

    return {
      ok: true,
      versions: res.results.map(mapVersionSummary),
      currentRevision: projectRow.revision,
    }
  })

export const getProjectVersion = createServerFn({ method: 'POST' })
  .validator(GetProjectVersionSchema)
  .handler(async ({ data }): Promise<GetProjectVersionResult> => {
    const { currentUser } = await import('../auth')
    const user = await currentUser()
    if (!user) return { ok: false, error: 'signed-out' }

    const { env: cf } = await import('cloudflare:workers')
    const { mapVersionSummary } = await import('./db')
    const db = cf.DB

    const row = await db
      .prepare(
        `select id, project_id, revision, parent_version_id, restored_from_version_id,
                author_id, author_name, kind, label, created_at, text_preview, char_count, data
         from project_version
         where owner_id = ?1 and project_id = ?2 and id = ?3`,
      )
      .bind(user.id, data.projectId, data.versionId)
      .first<import('./db').ProjectVersionFullRow>()

    if (!row) return { ok: false, error: 'not-found' }

    const parsed = parseStoredProjectData(row.data)
    if (!parsed) return { ok: false, error: 'not-found' }

    return {
      ok: true,
      version: {
        ...mapVersionSummary(row),
        data: parsed,
      },
    }
  })

export const saveProjectVersion = createServerFn({ method: 'POST' })
  .validator(SaveProjectVersionSchema)
  .handler(async ({ data }): Promise<SaveProjectVersionResult> => {
    const { currentUser } = await import('../auth')
    const user = await currentUser()
    if (!user) return { ok: false, error: 'signed-out' }

    const { env: cf } = await import('cloudflare:workers')
    const { getLatestNonConflictVersion, insertProjectVersion } =
      await import('./db')
    const db = cf.DB

    const projectRow = await db
      .prepare(
        `select id, updated_at, deleted, data, revision from project where user_id = ?1 and id = ?2`,
      )
      .bind(user.id, data.projectId)
      .first<ProjectHeadRow>()

    if (!projectRow || projectRow.deleted || !projectRow.data) {
      return { ok: false, error: 'not-found' }
    }

    const parsed = parseStoredProjectData(projectRow.data)
    if (!parsed) return { ok: false, error: 'not-found' }

    const latest = await getLatestNonConflictVersion(
      db,
      user.id,
      data.projectId,
    )
    const now = Date.now()
    const version = await insertProjectVersion(db, {
      ownerId: user.id,
      projectId: data.projectId,
      revision: projectRow.revision,
      parentVersionId: latest?.id ?? null,
      authorId: user.id,
      authorName: user.name,
      kind: 'manual',
      label: normalizeVersionLabel(data.label),
      createdAt: Math.max(now, (latest?.created_at ?? 0) + 1),
      data: parsed,
      serializedData: projectRow.data,
    })

    return { ok: true, version }
  })

export const renameProjectVersion = createServerFn({ method: 'POST' })
  .validator(RenameProjectVersionSchema)
  .handler(async ({ data }): Promise<RenameProjectVersionResult> => {
    const { currentUser } = await import('../auth')
    const user = await currentUser()
    if (!user) return { ok: false, error: 'signed-out' }

    const { env: cf } = await import('cloudflare:workers')
    const { mapVersionSummary } = await import('./db')
    const db = cf.DB

    const normalized = normalizeVersionLabel(data.label)
    const updateRes = await db
      .prepare(
        `update project_version
         set label = ?1
         where owner_id = ?2 and project_id = ?3 and id = ?4`,
      )
      .bind(normalized, user.id, data.projectId, data.versionId)
      .run()

    if (updateRes.meta.changes === 0) {
      return { ok: false, error: 'not-found' }
    }

    const row = await db
      .prepare(
        `select id, project_id, revision, parent_version_id, restored_from_version_id,
                author_id, author_name, kind, label, created_at, text_preview, char_count
         from project_version
         where owner_id = ?1 and project_id = ?2 and id = ?3`,
      )
      .bind(user.id, data.projectId, data.versionId)
      .first<import('./db').ProjectVersionSummaryRow>()

    if (!row) return { ok: false, error: 'not-found' }

    return { ok: true, version: mapVersionSummary(row) }
  })

export const restoreProjectVersion = createServerFn({ method: 'POST' })
  .validator(RestoreProjectVersionSchema)
  .handler(async ({ data }): Promise<RestoreProjectVersionResult> => {
    const { currentUser } = await import('../auth')
    const user = await currentUser()
    if (!user) return { ok: false, error: 'signed-out' }

    const { env: cf } = await import('cloudflare:workers')
    const {
      getLatestNonConflictVersion,
      prepareInsertProjectVersion,
      preparePruneAutoVersions,
    } = await import('./db')
    const db = cf.DB

    const targetRow = await db
      .prepare(
        `select id, project_id, revision, parent_version_id, restored_from_version_id,
                author_id, author_name, kind, label, created_at, text_preview, char_count, data
         from project_version
         where owner_id = ?1 and project_id = ?2 and id = ?3`,
      )
      .bind(user.id, data.projectId, data.versionId)
      .first<import('./db').ProjectVersionFullRow>()

    const projectRow = await db
      .prepare(
        `select id, updated_at, deleted, data, revision from project where user_id = ?1 and id = ?2`,
      )
      .bind(user.id, data.projectId)
      .first<ProjectHeadRow>()

    if (!targetRow || !projectRow) {
      return { ok: false, error: 'not-found' }
    }

    const targetData = parseStoredProjectData(targetRow.data)
    if (!targetData) {
      return { ok: false, error: 'not-found' }
    }

    const latestVersion = await getLatestNonConflictVersion(
      db,
      user.id,
      data.projectId,
    )
    const currentData = parseStoredProjectData(projectRow.data)
    const restoredData = mergeRestoredProjectData(currentData, targetData)
    const restoredSerialized = JSON.stringify(restoredData)
    const now = Date.now()
    const nextRevision = projectRow.revision + 1
    const nextUpdatedAt = Math.max(now, projectRow.updated_at + 1)

    const casRes = await db
      .prepare(
        `update project
         set data = ?3,
             updated_at = ?4,
             synced_at = ?5,
             deleted = 0,
             revision = ?6
         where user_id = ?1 and id = ?2 and revision = ?7`,
      )
      .bind(
        user.id,
        data.projectId,
        restoredSerialized,
        nextUpdatedAt,
        now,
        nextRevision,
        projectRow.revision,
      )
      .run()

    if (casRes.meta.changes === 0) {
      return { ok: false, error: 'conflict' }
    }

    let prevHeadVersionId = latestVersion?.id ?? null
    let lastCreatedAt = latestVersion?.created_at ?? 0
    const latestData = latestVersion
      ? parseStoredProjectData(latestVersion.data)
      : null

    const versionBatch: Array<D1PreparedStatement> = []
    let insertedAuto = false

    if (
      currentData &&
      (!latestData || !versionContentEquals(currentData, latestData))
    ) {
      const safetyCreatedAt = Math.max(now - 1, lastCreatedAt + 1)
      const safety = prepareInsertProjectVersion(db, {
        ownerId: user.id,
        projectId: data.projectId,
        revision: projectRow.revision,
        parentVersionId: prevHeadVersionId,
        authorId: user.id,
        authorName: user.name,
        kind: 'auto',
        createdAt: safetyCreatedAt,
        data: currentData,
        serializedData: projectRow.data ?? undefined,
      })
      versionBatch.push(safety.statement)
      prevHeadVersionId = safety.summary.id
      lastCreatedAt = safetyCreatedAt
      insertedAuto = true
    }

    const restoreTimestamp = Math.max(now, lastCreatedAt + 1)
    const restore = prepareInsertProjectVersion(db, {
      ownerId: user.id,
      projectId: data.projectId,
      revision: nextRevision,
      parentVersionId: prevHeadVersionId,
      restoredFromVersionId: targetRow.id,
      authorId: user.id,
      authorName: user.name,
      kind: 'restore',
      label: null,
      createdAt: restoreTimestamp,
      data: restoredData,
      serializedData: restoredSerialized,
    })
    versionBatch.push(restore.statement)
    if (insertedAuto) {
      versionBatch.push(preparePruneAutoVersions(db, user.id, data.projectId))
    }
    await db.batch(versionBatch)
    const version = restore.summary

    const restoredProject: SyncedProject = {
      id: projectRow.id,
      updatedAt: nextUpdatedAt,
      deleted: false,
      data: restoredData,
      revision: nextRevision,
    }

    const change = JSON.stringify({
      projects: [restoredProject],
      settings: null,
    })
    try {
      await cf.SYNC_ROOM.get(cf.SYNC_ROOM.idFromName(user.id)).notify(
        data.client ?? '',
        change.length > MAX_SYNC_MESSAGE ? 'changed' : change,
      )
    } catch (err) {
      console.error('Restore sync notify failed', err)
    }

    return {
      ok: true,
      project: restoredProject,
      version,
    }
  })
