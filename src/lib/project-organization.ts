export const MAX_TAG_LENGTH = 32
export const MAX_TAGS_PER_PROJECT = 12

export type ProjectView = 'active' | 'archived'

export interface TagCount {
  tag: string
  count: number
}

export function normalizeTag(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH).trim()
}

export function normalizeTags(raw: ReadonlyArray<string>): Array<string> {
  const result: Array<string> = []
  const seen = new Set<string>()
  for (const item of raw) {
    const tag = normalizeTag(item)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(tag)
    if (result.length >= MAX_TAGS_PER_PROJECT) break
  }
  return result
}

export function collectTags(
  projects: ReadonlyArray<{
    tags?: ReadonlyArray<string>
    archived?: boolean
  }>,
  view?: ProjectView,
): Array<TagCount> {
  const counts = new Map<string, TagCount>()
  for (const project of projects) {
    if (
      view !== undefined &&
      Boolean(project.archived) !== (view === 'archived')
    ) {
      continue
    }
    if (!project.tags?.length) continue
    const seenInProject = new Set<string>()
    for (const rawTag of project.tags) {
      const tag = normalizeTag(rawTag)
      if (!tag) continue
      const key = tag.toLowerCase()
      if (seenInProject.has(key)) continue
      seenInProject.add(key)
      const existing = counts.get(key)
      if (existing) {
        existing.count += 1
      } else {
        counts.set(key, { tag, count: 1 })
      }
    }
  }
  return Array.from(counts.values()).sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag),
  )
}

export function filterProjects<
  T extends {
    tags?: ReadonlyArray<string>
    archived?: boolean
    lastUpdated: number
  },
>(
  projects: ReadonlyArray<T>,
  opts: { view: ProjectView; tag: string | null },
): Array<T> {
  const wantArchived = opts.view === 'archived'
  const targetTag =
    opts.tag !== null ? normalizeTag(opts.tag).toLowerCase() : null

  return projects
    .filter((project) => {
      if (Boolean(project.archived) !== wantArchived) return false
      if (targetTag === null) return true
      if (!targetTag || !project.tags?.length) return false
      return project.tags.some(
        (t) => normalizeTag(t).toLowerCase() === targetTag,
      )
    })
    .sort((a, b) => b.lastUpdated - a.lastUpdated)
}
