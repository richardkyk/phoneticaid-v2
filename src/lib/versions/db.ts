import {
  buildTextPreview,
  countTextChars,
  MAX_AUTO_VERSIONS_PER_PROJECT,
} from './core'
import type {
  ProjectDataLike,
  ProjectVersionSummary,
  VersionKind,
} from './core'

export interface ProjectVersionSummaryRow {
  id: string
  project_id: string
  revision: number
  parent_version_id: string | null
  restored_from_version_id: string | null
  author_id: string
  author_name: string
  kind: VersionKind
  label: string | null
  created_at: number
  text_preview: string
  char_count: number
}

export interface ProjectVersionFullRow extends ProjectVersionSummaryRow {
  data: string
}

export function mapVersionSummary(
  row: ProjectVersionSummaryRow,
): ProjectVersionSummary {
  return {
    id: row.id,
    projectId: row.project_id,
    revision: row.revision,
    parentVersionId: row.parent_version_id,
    restoredFromVersionId: row.restored_from_version_id,
    authorId: row.author_id,
    authorName: row.author_name,
    kind: row.kind,
    label: row.label,
    createdAt: row.created_at,
    textPreview: row.text_preview,
    charCount: row.char_count,
  }
}

export async function getLatestNonConflictVersion(
  db: D1Database,
  ownerId: string,
  projectId: string,
): Promise<ProjectVersionFullRow | null> {
  return db
    .prepare(
      `select id, project_id, revision, parent_version_id, restored_from_version_id,
              author_id, author_name, kind, label, created_at, text_preview, char_count, data
       from project_version
       where owner_id = ?1 and project_id = ?2 and kind != 'conflict'
       order by revision desc, created_at desc, id desc
       limit 1`,
    )
    .bind(ownerId, projectId)
    .first<ProjectVersionFullRow>()
}

export async function getLatestVersionAtOrBeforeRevision(
  db: D1Database,
  ownerId: string,
  projectId: string,
  maxRevision: number,
): Promise<{ id: string } | null> {
  return db
    .prepare(
      `select id
       from project_version
       where owner_id = ?1 and project_id = ?2 and kind != 'conflict' and revision <= ?3
       order by revision desc, created_at desc, id desc
       limit 1`,
    )
    .bind(ownerId, projectId, maxRevision)
    .first<{ id: string }>()
}

export interface InsertProjectVersionArgs {
  id?: string
  ownerId: string
  projectId: string
  revision: number
  parentVersionId: string | null
  restoredFromVersionId?: string | null
  authorId: string
  authorName: string
  kind: VersionKind
  label?: string | null
  createdAt: number
  data: ProjectDataLike
  serializedData?: string
}

export function prepareInsertProjectVersion(
  db: D1Database,
  args: InsertProjectVersionArgs,
): { statement: D1PreparedStatement; summary: ProjectVersionSummary } {
  const id = args.id ?? crypto.randomUUID()
  const serialized = args.serializedData ?? JSON.stringify(args.data)
  const textPreview = buildTextPreview(args.data.text)
  const charCount = countTextChars(args.data.text)
  const restoredFromVersionId = args.restoredFromVersionId ?? null
  const label = args.label ?? null

  const statement = db
    .prepare(
      `insert into project_version (
         id, owner_id, project_id, revision, parent_version_id,
         restored_from_version_id, author_id, author_name, kind, label,
         created_at, data, text_preview, char_count
       )
       values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
    )
    .bind(
      id,
      args.ownerId,
      args.projectId,
      args.revision,
      args.parentVersionId,
      restoredFromVersionId,
      args.authorId,
      args.authorName,
      args.kind,
      label,
      args.createdAt,
      serialized,
      textPreview,
      charCount,
    )

  return {
    statement,
    summary: {
      id,
      projectId: args.projectId,
      revision: args.revision,
      parentVersionId: args.parentVersionId,
      restoredFromVersionId,
      authorId: args.authorId,
      authorName: args.authorName,
      kind: args.kind,
      label,
      createdAt: args.createdAt,
      textPreview,
      charCount,
    },
  }
}

export async function insertProjectVersion(
  db: D1Database,
  args: InsertProjectVersionArgs,
): Promise<ProjectVersionSummary> {
  const { statement, summary } = prepareInsertProjectVersion(db, args)
  await statement.run()
  return summary
}

export function preparePruneAutoVersions(
  db: D1Database,
  ownerId: string,
  projectId: string,
): D1PreparedStatement {
  return db
    .prepare(
      `delete from project_version
       where owner_id = ?1
         and project_id = ?2
         and kind = 'auto'
         and label is null
         and id not in (
           select id from project_version
           where owner_id = ?1
             and project_id = ?2
             and kind = 'auto'
             and label is null
           order by created_at desc, revision desc, id desc
           limit ?3
         )`,
    )
    .bind(ownerId, projectId, MAX_AUTO_VERSIONS_PER_PROJECT)
}

export async function pruneAutoVersions(
  db: D1Database,
  ownerId: string,
  projectId: string,
): Promise<void> {
  await preparePruneAutoVersions(db, ownerId, projectId).run()
}
