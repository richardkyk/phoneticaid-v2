import z from 'zod'
import { canUseKaraoke } from '../karaoke'
import { HIGHLIGHT_COLORS, TEXT_COLORS } from '../text-style'
import type { StyleRun } from '../text-style'
import { projectSourceSchema } from '../transcribe/types'
import type { ProjectSource } from '../transcribe/types'

const StyleRunSchema = z.object({
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  underline: z.boolean().optional(),
  dot: z.boolean().optional(),
  color: z.enum(TEXT_COLORS).optional(),
  highlight: z.enum(HIGHLIGHT_COLORS).optional(),
})

const SharedProjectDataSchema = z.object({
  title: z.string(),
  text: z.string(),
  styles: z.array(StyleRunSchema).optional(),
  doc: z.record(z.string(), z.any()),
  readings: z.record(z.string(), z.any()).optional(),
  pickedReadings: z.record(z.string(), z.any()).optional(),
  source: projectSourceSchema.optional(),
})

export interface SharedProjectData {
  title: string
  text: string
  styles?: Array<StyleRun>
  doc: Record<string, any>
  readings?: Record<string, any>
  pickedReadings?: Record<string, any>
  source: ProjectSource & { kind: 'youtube'; videoId: string }
}

export type SharedProjectLookup =
  { ok: true; project: SharedProjectData } | { ok: false; error: 'not-found' }

// 128 random bits encoded as base64url. Must only be called inside a request
// handler, never at module load time (Cloudflare Workers forbids it).
export function generateShareToken(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Parses stored project JSON and returns only the fields safe to expose on a
// public karaoke share link, or null when missing a YouTube source.
export function toSharedProjectData(
  raw: string | null,
): SharedProjectData | null {
  if (!raw) return null
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    return null
  }
  const parsed = SharedProjectDataSchema.safeParse(decoded)
  if (!parsed.success) return null
  const { data } = parsed
  if (!canUseKaraoke(data.source)) return null
  return {
    title: data.title,
    text: data.text,
    ...(data.styles !== undefined ? { styles: data.styles } : {}),
    doc: data.doc,
    ...(data.readings !== undefined ? { readings: data.readings } : {}),
    ...(data.pickedReadings !== undefined
      ? { pickedReadings: data.pickedReadings }
      : {}),
    source: data.source,
  }
}

export async function readProjectShare(
  db: D1Database,
  userId: string,
  projectId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `select token from project_share where user_id = ?1 and project_id = ?2`,
    )
    .bind(userId, projectId)
    .first<{ token: string }>()
  return row?.token ?? null
}

export async function writeProjectShare(
  db: D1Database,
  userId: string,
  projectId: string,
  enabled: boolean,
  now = Date.now(),
): Promise<string | null> {
  const deleteStmt = db
    .prepare(`delete from project_share where user_id = ?1 and project_id = ?2`)
    .bind(userId, projectId)

  if (!enabled) {
    await deleteStmt.run()
    return null
  }

  const token = generateShareToken()
  const insertStmt = db
    .prepare(
      `insert into project_share (token, user_id, project_id, created_at)
       values (?1, ?2, ?3, ?4)`,
    )
    .bind(token, userId, projectId, now)

  await db.batch([deleteStmt, insertStmt])
  return token
}

export async function readSharedProject(
  db: D1Database,
  token: string,
): Promise<SharedProjectLookup> {
  const row = await db
    .prepare(
      `select p.data
       from project_share s
       join project p
         on p.user_id = s.user_id and p.id = s.project_id
       where s.token = ?1 and p.deleted = 0`,
    )
    .bind(token)
    .first<{ data: string | null }>()

  if (!row) return { ok: false, error: 'not-found' }
  const project = toSharedProjectData(row.data)
  if (!project) return { ok: false, error: 'not-found' }
  return { ok: true, project }
}
