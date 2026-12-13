import { createServerFn } from '@tanstack/react-start'
import z from 'zod'
import { MAX_TAG_LENGTH, MAX_TAGS_PER_PROJECT } from '../project-organization'
import { HIGHLIGHT_COLORS, TEXT_COLORS } from '../text-style'
import {
  projectImportJobSchema,
  projectSourceSchema,
} from '../transcribe/types'

const StyleRunSchema = z.object({
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  bold: z.boolean().optional(),
  underline: z.boolean().optional(),
  dot: z.boolean().optional(),
  color: z.enum(TEXT_COLORS).optional(),
  highlight: z.enum(HIGHLIGHT_COLORS).optional(),
})

// A project as it's synced: its text and style runs rather than its piece table
const ProjectDataSchema = z.object({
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
  // when the project was last edited, the newest edit wins
  updatedAt: z.number(),
  deleted: z.boolean(),
  data: ProjectDataSchema.optional(),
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

type ProjectData = z.infer<typeof ProjectDataSchema>
export type SyncedProject = z.infer<typeof SyncedProjectSchema>
export type SyncedSettings = z.infer<typeof SettingsSchema>

type SyncResult =
  | {
      ok: true
      cursor: number
      // projects changed on the server since `since` (including the ones just
      // sent)
      projects: Array<SyncedProject>
      settings: SyncedSettings | null
    }
  | { ok: false; error: 'signed-out' }

// the biggest change sent to other tabs over their websocket, well under
// Cloudflare's limit; past it they're told to sync instead
const MAX_MESSAGE = 512 * 1024
// ms of changes before the cursor fetched again on each sync
const CURSOR_OVERLAP = 60_000

interface ProjectRow {
  id: string
  updated_at: number
  deleted: number
  data: string | null
  synced_at: number
}

// Sends this device's changes and gets everyone else's. Changes only replace
// what's on the server if they're newer
export const sync = createServerFn({ method: 'POST' })
  .validator(SyncSchema)
  .handler(async ({ data }): Promise<SyncResult> => {
    const { currentUserId } = await import('../auth')
    const userId = await currentUserId()
    if (!userId) return { ok: false, error: 'signed-out' }

    const { env: cf } = await import('cloudflare:workers')
    const db = cf.DB
    const now = Date.now()

    const writes = data.projects.map((p) =>
      db
        .prepare(
          `insert into project (user_id, id, updated_at, deleted, data, synced_at)
           values (?1, ?2, ?3, ?4, ?5, ?6)
           on conflict (user_id, id) do update set
             updated_at = excluded.updated_at,
             deleted = excluded.deleted,
             data = excluded.data,
             synced_at = excluded.synced_at
           where excluded.updated_at > project.updated_at`,
        )
        .bind(
          userId,
          p.id,
          p.updatedAt,
          p.deleted ? 1 : 0,
          p.deleted || !p.data ? null : JSON.stringify(p.data),
          now,
        ),
    )
    if (data.settings) {
      writes.push(
        db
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
          ),
      )
    }

    // a minute back from the last cursor, as a request that took its time
    // stamp before the last one's may commit after it; getting a project
    // twice is harmless
    const results = await db.batch<any>([
      ...writes,
      db
        .prepare(
          `select id, updated_at, deleted, data, synced_at from project
           where user_id = ?1 and synced_at >= ?2`,
        )
        .bind(userId, Math.max(data.since - CURSOR_OVERLAP, 0)),
      db
        .prepare(`select updated_at, data from settings where user_id = ?1`)
        .bind(userId),
    ])
    const [changes, settings] = results.slice(writes.length)

    // the user's other tabs are sent what this one changed (a write that
    // wasn't newer changes nothing), or told to sync if it's too big to send
    const wrote = (i: number) => results[i].meta.changes > 0
    const changedProjects = data.projects.filter((_, i) => wrote(i))
    const changedSettings =
      data.settings && wrote(data.projects.length) ? data.settings : null
    if (changedProjects.length || changedSettings) {
      const change = JSON.stringify({
        projects: changedProjects,
        settings: changedSettings,
      })
      try {
        await cf.SYNC_ROOM.get(cf.SYNC_ROOM.idFromName(userId)).notify(
          data.client ?? '',
          change.length > MAX_MESSAGE ? 'changed' : change,
        )
      } catch (err) {
        // they'll still sync at their next poll or when they're next opened
        console.error('Sync notify failed', err)
      }
    }

    const rows = changes.results as Array<ProjectRow>
    const settingsRow = settings.results[0] as
      { updated_at: number; data: string } | undefined

    return {
      ok: true,
      cursor: Math.max(data.since, ...rows.map((r) => r.synced_at)),
      projects: rows.map((r) => ({
        id: r.id,
        updatedAt: r.updated_at,
        deleted: !!r.deleted,
        data: r.data ? (JSON.parse(r.data) as ProjectData) : undefined,
      })),
      settings: settingsRow
        ? {
            updatedAt: settingsRow.updated_at,
            data: JSON.parse(settingsRow.data) as Record<string, any>,
          }
        : null,
    }
  })
