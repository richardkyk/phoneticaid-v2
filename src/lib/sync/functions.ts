import { createServerFn } from '@tanstack/react-start'
import z from 'zod'
import { MAX_TAG_LENGTH, MAX_TAGS_PER_PROJECT } from '../project-organization'
import { HIGHLIGHT_COLORS, TEXT_COLORS } from '../text-style'
import {
  projectImportJobSchema,
  projectSourceSchema,
} from '../transcribe/types'
import {
  decideSyncWrite,
  shouldCreateSyncVersion,
  versionContentEquals,
} from '../versions/core'
import type { SyncConflict } from '../versions/core'

const StyleRunSchema = z.object({
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  underline: z.boolean().optional(),
  dot: z.boolean().optional(),
  color: z.enum(TEXT_COLORS).optional(),
  highlight: z.enum(HIGHLIGHT_COLORS).optional(),
})

// A project as it's synced: its text and style runs rather than its piece table
export const ProjectDataSchema = z.object({
  title: z.string(),
  text: z.string(),
  styles: z.array(StyleRunSchema).optional(),
  doc: z.record(z.string(), z.any()),
  readings: z.record(z.string(), z.any()).optional(),
  pickedReadings: z.record(z.string(), z.any()).optional(),
  source: projectSourceSchema.optional(),
  importJob: projectImportJobSchema.optional(),
  tags: z
    .array(z.string().max(MAX_TAG_LENGTH))
    .max(MAX_TAGS_PER_PROJECT)
    .optional(),
  archived: z.boolean().optional(),
})

const SyncedProjectSchema = z.object({
  id: z.string().min(1).max(64),
  // when the project was last edited
  updatedAt: z.number(),
  deleted: z.boolean(),
  data: ProjectDataSchema.optional(),
  revision: z.number().int().min(0).optional(),
  baseRevision: z.number().int().min(0).optional(),
  versionEvent: z.enum(['import', 'reimport']).optional(),
})

const SettingsSchema = z.object({
  updatedAt: z.number(),
  data: z.record(z.string(), z.any()),
})

const SyncSchema = z.object({
  // the cursor returned by the last sync, 0 for everything
  since: z.number(),
  // projects changed on this device since it last synced
  projects: z.array(SyncedProjectSchema),
  settings: SettingsSchema.optional(),
  // this tab, so the others are told of what it changed but it isn't
  client: z.string().max(64).optional(),
})

export type ProjectData = z.infer<typeof ProjectDataSchema>
export type SyncedProject = z.infer<typeof SyncedProjectSchema>
export type SyncedSettings = z.infer<typeof SettingsSchema>

export type SyncResult =
  | {
      ok: true
      cursor: number
      // projects changed on the server since `since` (including the ones just
      // sent and any conflicted server heads)
      projects: Array<SyncedProject>
      settings: SyncedSettings | null
      conflicts: Array<SyncConflict>
    }
  | { ok: false; error: 'signed-out' }

// the biggest change sent to other tabs over their websocket, well under
// Cloudflare's limit; past it they're told to sync instead
export const MAX_SYNC_MESSAGE = 512 * 1024
// ms of changes before the cursor fetched again on each sync
const CURSOR_OVERLAP = 60_000

interface ProjectRow {
  id: string
  updated_at: number
  deleted: number
  data: string | null
  synced_at: number
  revision: number
}

function parseProjectData(raw: string | null): ProjectData | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as ProjectData
  } catch {
    return null
  }
}

function toSyncedProject(row: ProjectRow): SyncedProject {
  return {
    id: row.id,
    updatedAt: row.updated_at,
    deleted: !!row.deleted,
    data: row.data ? (JSON.parse(row.data) as ProjectData) : undefined,
    revision: row.revision,
  }
}

// Sends this device's changes and gets everyone else's. Uses optimistic
// revision CAS and preserves conflicting edits as conflict versions.
export const sync = createServerFn({ method: 'POST' })
  .validator(SyncSchema)
  .handler(async ({ data }): Promise<SyncResult> => {
    const { currentUser } = await import('../auth')
    const user = await currentUser()
    if (!user) return { ok: false, error: 'signed-out' }
    const userId = user.id

    const { env: cf } = await import('cloudflare:workers')
    const {
      getLatestNonConflictVersion,
      getLatestVersionAtOrBeforeRevision,
      insertProjectVersion,
      prepareInsertProjectVersion,
      preparePruneAutoVersions,
    } = await import('../versions/db')
    const db = cf.DB
    const now = Date.now()

    const changedProjects: Array<SyncedProject> = []
    const conflicts: Array<SyncConflict> = []
    const forceIncludeIds = new Set<string>()

    const recordConflict = async (
      project: SyncedProject,
      baseRevision: number,
      serverRevision: number,
      reason: 'edit' | 'delete',
    ) => {
      forceIncludeIds.add(project.id)
      if (reason === 'delete' || project.deleted || !project.data) {
        conflicts.push({
          projectId: project.id,
          conflictVersionId: null,
          serverRevision,
          reason: 'delete',
        })
        return
      }
      const parent = await getLatestVersionAtOrBeforeRevision(
        db,
        userId,
        project.id,
        baseRevision,
      )
      const version = await insertProjectVersion(db, {
        ownerId: userId,
        projectId: project.id,
        revision: baseRevision,
        parentVersionId: parent?.id ?? null,
        authorId: user.id,
        authorName: user.name,
        kind: 'conflict',
        label: null,
        createdAt: now,
        data: project.data,
      })
      conflicts.push({
        projectId: project.id,
        conflictVersionId: version.id,
        serverRevision,
        reason: 'edit',
      })
    }

    for (const p of data.projects) {
      const existingRow = await db
        .prepare(
          `select id, updated_at, deleted, data, synced_at, revision
           from project
           where user_id = ?1 and id = ?2`,
        )
        .bind(userId, p.id)
        .first<ProjectRow>()

      const existingData = existingRow
        ? parseProjectData(existingRow.data)
        : null

      const decision = decideSyncWrite({
        existing: existingRow
          ? {
              updatedAt: existingRow.updated_at,
              revision: existingRow.revision,
              deleted: !!existingRow.deleted,
              data: existingData,
            }
          : null,
        incoming: {
          updatedAt: p.updatedAt,
          deleted: p.deleted,
          baseRevision: p.baseRevision,
          data: p.data,
        },
      })

      if (decision.action === 'insert') {
        const serialized = p.deleted || !p.data ? null : JSON.stringify(p.data)
        const insertRes = await db
          .prepare(
            `insert into project (user_id, id, updated_at, deleted, data, synced_at, revision)
             values (?1, ?2, ?3, ?4, ?5, ?6, 1)
             on conflict (user_id, id) do nothing`,
          )
          .bind(userId, p.id, p.updatedAt, p.deleted ? 1 : 0, serialized, now)
          .run()

        if (insertRes.meta.changes > 0) {
          changedProjects.push({
            id: p.id,
            updatedAt: p.updatedAt,
            deleted: p.deleted,
            data: p.deleted ? undefined : p.data,
            revision: 1,
          })
          if (!p.deleted && p.data) {
            const versionDecision = shouldCreateSyncVersion({
              latest: null,
              nextData: p.data,
              now,
              eventKind: p.versionEvent,
            })
            if (versionDecision.create) {
              await insertProjectVersion(db, {
                ownerId: userId,
                projectId: p.id,
                revision: 1,
                parentVersionId: null,
                authorId: user.id,
                authorName: user.name,
                kind: versionDecision.kind,
                createdAt: now,
                data: p.data,
                serializedData: serialized ?? undefined,
              })
            }
          }
        } else {
          // Concurrent insert raced; re-read head and preserve conflict if content differs
          const raced = await db
            .prepare(
              `select id, updated_at, deleted, data, synced_at, revision
               from project
               where user_id = ?1 and id = ?2`,
            )
            .bind(userId, p.id)
            .first<ProjectRow>()
          if (raced) {
            forceIncludeIds.add(p.id)
            const racedData = parseProjectData(raced.data)
            if (
              !p.deleted &&
              p.data &&
              (raced.deleted ||
                !racedData ||
                !versionContentEquals(racedData, p.data))
            ) {
              await recordConflict(p, 0, raced.revision, 'edit')
            }
          }
        }
        continue
      }

      if (decision.action === 'update' && existingRow) {
        const serialized = p.deleted || !p.data ? null : JSON.stringify(p.data)
        // When resurrecting a deleted project from an offline edit whose clock
        // is older than the delete tombstone, advance updated_at past the
        // tombstone so the deleting device accepts the resurrected head.
        const effectiveUpdatedAt =
          existingRow.deleted && !p.deleted
            ? Math.max(p.updatedAt, existingRow.updated_at + 1)
            : p.updatedAt
        const updateRes = await db
          .prepare(
            `update project
             set updated_at = ?3,
                 deleted = ?4,
                 data = ?5,
                 synced_at = ?6,
                 revision = ?7
             where user_id = ?1 and id = ?2 and revision = ?8`,
          )
          .bind(
            userId,
            p.id,
            effectiveUpdatedAt,
            p.deleted ? 1 : 0,
            serialized,
            now,
            decision.nextRevision,
            existingRow.revision,
          )
          .run()

        if (updateRes.meta.changes > 0) {
          changedProjects.push({
            id: p.id,
            updatedAt: effectiveUpdatedAt,
            deleted: p.deleted,
            data: p.deleted ? undefined : p.data,
            revision: decision.nextRevision,
          })

          if (!p.deleted && p.data) {
            const latestVersion = await getLatestNonConflictVersion(
              db,
              userId,
              p.id,
            )
            const latestVersionData = latestVersion
              ? parseProjectData(latestVersion.data)
              : null
            const versionDecision = shouldCreateSyncVersion({
              latest:
                latestVersion && latestVersionData
                  ? {
                      createdAt: latestVersion.created_at,
                      kind: latestVersion.kind,
                      data: latestVersionData,
                    }
                  : null,
              existingData,
              existingDeleted: !!existingRow.deleted,
              nextData: p.data,
              now,
              eventKind: p.versionEvent,
            })

            if (versionDecision.create) {
              let parentVersionId = latestVersion?.id ?? null
              let lastCreatedAt = latestVersion?.created_at ?? 0
              const batch: Array<D1PreparedStatement> = []
              let insertedAuto = versionDecision.kind === 'auto'

              if (
                versionDecision.snapshotCurrentFirst &&
                existingData &&
                (!latestVersionData ||
                  !versionContentEquals(existingData, latestVersionData))
              ) {
                const safetyCreatedAt = Math.max(now - 1, lastCreatedAt + 1)
                const safety = prepareInsertProjectVersion(db, {
                  ownerId: userId,
                  projectId: p.id,
                  revision: existingRow.revision,
                  parentVersionId,
                  authorId: user.id,
                  authorName: user.name,
                  kind: 'auto',
                  createdAt: safetyCreatedAt,
                  data: existingData,
                  serializedData: existingRow.data ?? undefined,
                })
                batch.push(safety.statement)
                parentVersionId = safety.summary.id
                lastCreatedAt = safetyCreatedAt
                insertedAuto = true
              }

              const nextVersion = prepareInsertProjectVersion(db, {
                ownerId: userId,
                projectId: p.id,
                revision: decision.nextRevision,
                parentVersionId,
                authorId: user.id,
                authorName: user.name,
                kind: versionDecision.kind,
                createdAt: Math.max(now, lastCreatedAt + 1),
                data: p.data,
                serializedData: serialized ?? undefined,
              })
              batch.push(nextVersion.statement)
              if (insertedAuto) {
                batch.push(preparePruneAutoVersions(db, userId, p.id))
              }
              await db.batch(batch)
            }
          }
        } else {
          // CAS failed because another request moved the revision concurrently
          const raced = await db
            .prepare(
              `select id, updated_at, deleted, data, synced_at, revision
               from project
               where user_id = ?1 and id = ?2`,
            )
            .bind(userId, p.id)
            .first<ProjectRow>()
          if (raced) {
            forceIncludeIds.add(p.id)
            const racedData = parseProjectData(raced.data)
            if (p.deleted && !raced.deleted) {
              await recordConflict(
                p,
                p.baseRevision ?? existingRow.revision,
                raced.revision,
                'delete',
              )
            } else if (
              !p.deleted &&
              p.data &&
              (raced.deleted ||
                !racedData ||
                !versionContentEquals(racedData, p.data))
            ) {
              await recordConflict(
                p,
                p.baseRevision ?? existingRow.revision,
                raced.revision,
                'edit',
              )
            }
          }
        }
        continue
      }

      if (decision.action === 'conflict') {
        await recordConflict(
          p,
          decision.baseRevision,
          decision.serverRevision,
          decision.reason,
        )
        continue
      }

      // 'skip': still include authoritative server head so client updates revision
      if (existingRow) {
        forceIncludeIds.add(p.id)
      }
    }

    let changedSettings: SyncedSettings | null = null
    if (data.settings) {
      const settingsRes = await db
        .prepare(
          `insert into settings (user_id, updated_at, data) values (?1, ?2, ?3)
           on conflict (user_id) do update set
             updated_at = excluded.updated_at,
             data = excluded.data
           where excluded.updated_at > settings.updated_at`,
        )
        .bind(
          userId,
          data.settings.updatedAt,
          JSON.stringify(data.settings.data),
        )
        .run()
      if (settingsRes.meta.changes > 0) {
        changedSettings = data.settings
      }
    }

    // a minute back from the last cursor, as a request that took its time
    // stamp before the last one's may commit after it; getting a project
    // twice is harmless
    const [changes, settings] = await db.batch<any>([
      db
        .prepare(
          `select id, updated_at, deleted, data, synced_at, revision from project
           where user_id = ?1 and synced_at >= ?2`,
        )
        .bind(userId, Math.max(data.since - CURSOR_OVERLAP, 0)),
      db
        .prepare(`select updated_at, data from settings where user_id = ?1`)
        .bind(userId),
    ])

    const rows = [...(changes.results as Array<ProjectRow>)]
    const presentIds = new Set(rows.map((r) => r.id))
    for (const id of forceIncludeIds) {
      if (presentIds.has(id)) continue
      const row = await db
        .prepare(
          `select id, updated_at, deleted, data, synced_at, revision from project
           where user_id = ?1 and id = ?2`,
        )
        .bind(userId, id)
        .first<ProjectRow>()
      if (row) {
        rows.push(row)
        presentIds.add(row.id)
      }
    }

    // the user's other tabs are sent what this one changed, or told to sync
    // if it's too big to send
    if (changedProjects.length || changedSettings) {
      const change = JSON.stringify({
        projects: changedProjects,
        settings: changedSettings,
      })
      try {
        await cf.SYNC_ROOM.get(cf.SYNC_ROOM.idFromName(userId)).notify(
          data.client ?? '',
          change.length > MAX_SYNC_MESSAGE ? 'changed' : change,
        )
      } catch (err) {
        // they'll still sync at their next poll or when they're next opened
        console.error('Sync notify failed', err)
      }
    }

    const settingsRow = settings.results[0] as
      { updated_at: number; data: string } | undefined

    return {
      ok: true,
      cursor: Math.max(data.since, ...rows.map((r) => r.synced_at)),
      projects: rows.map(toSyncedProject),
      settings: settingsRow
        ? {
            updatedAt: settingsRow.updated_at,
            data: JSON.parse(settingsRow.data) as Record<string, any>,
          }
        : null,
      conflicts,
    }
  })
