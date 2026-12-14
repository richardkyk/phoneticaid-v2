// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_TAGS_PER_PROJECT,
  MAX_TAG_LENGTH,
  collectTags,
  filterProjects,
  normalizeTag,
  normalizeTags,
} from '@/lib/project-organization'
import { createPieceTable } from '@/lib/piece-table'
import { defaultDocumentState } from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { useSyncStore } from '@/lib/stores/sync-store'
import { sync } from '@/lib/sync/functions'

vi.mock('@/lib/sync/functions', () => ({ sync: vi.fn() }))

beforeEach(() => {
  vi.clearAllMocks()
  useHistoryStore.setState({ past: [], future: [], inactive: {} })
  useProjectsStore.setState({
    projectCount: 0,
    projects: [],
    activeId: '',
    deleted: {},
  })
  useSyncStore.setState({ userId: null, cursor: 0, pushed: {} })
})

const makeProject = (
  id: string,
  overrides: Partial<Project> = {},
): Project => ({
  id,
  title: id,
  pt: createPieceTable('你好'),
  doc: defaultDocumentState(),
  lastUpdated: 100,
  ...overrides,
})

describe('normalizeTag and normalizeTags', () => {
  it('trims, collapses internal whitespace, and caps at 32 characters', () => {
    expect(normalizeTag('  HSK   3 \t listening  ')).toBe('HSK 3 listening')
    expect(normalizeTag('   ')).toBe('')
    const long = 'a'.repeat(40)
    expect(normalizeTag(long)).toHaveLength(MAX_TAG_LENGTH)
    expect(normalizeTag(long)).toBe('a'.repeat(32))
    // slicing right onto a space does not leave a trailing space
    expect(normalizeTag(`${'a'.repeat(31)} bbbb`)).toBe('a'.repeat(31))
  })

  it('drops empties, deduplicates case-insensitively preserving first casing, and caps at 12 tags', () => {
    expect(
      normalizeTags(['  HSK 3 ', '', '   ', 'hsk   3', 'Podcast', 'PODCAST']),
    ).toEqual(['HSK 3', 'Podcast'])

    const many = Array.from({ length: 16 }, (_, i) => `tag-${i + 1}`)
    const normalized = normalizeTags(many)
    expect(normalized).toHaveLength(MAX_TAGS_PER_PROJECT)
    expect(normalized[0]).toBe('tag-1')
    expect(normalized[11]).toBe('tag-12')
  })
})

describe('collectTags', () => {
  const sample = [
    { tags: ['HSK 3', 'Podcast'], archived: false },
    { tags: ['hsk 3', 'News'], archived: false },
    { tags: ['News', 'ArchiveOnly'], archived: true },
    { tags: ['HSK 3', 'hsk 3'], archived: false },
  ]

  it('scopes counts by active or archived view and sorts by count desc then alphabetically', () => {
    expect(collectTags(sample, 'active')).toEqual([
      { tag: 'HSK 3', count: 3 },
      { tag: 'News', count: 1 },
      { tag: 'Podcast', count: 1 },
    ])
    expect(collectTags(sample, 'archived')).toEqual([
      { tag: 'ArchiveOnly', count: 1 },
      { tag: 'News', count: 1 },
    ])
  })

  it('collects across all projects when view is omitted', () => {
    expect(collectTags(sample)).toEqual([
      { tag: 'HSK 3', count: 3 },
      { tag: 'News', count: 2 },
      { tag: 'ArchiveOnly', count: 1 },
      { tag: 'Podcast', count: 1 },
    ])
  })
})

describe('filterProjects', () => {
  const items = [
    { id: 'old-active', tags: ['HSK 3'], archived: false, lastUpdated: 10 },
    {
      id: 'new-active',
      tags: ['hsk 3', 'Podcast'],
      archived: false,
      lastUpdated: 30,
    },
    { id: 'mid-active', tags: ['News'], lastUpdated: 20 },
    { id: 'archived-1', tags: ['HSK 3'], archived: true, lastUpdated: 40 },
    { id: 'archived-2', tags: ['News'], archived: true, lastUpdated: 50 },
  ]

  it('filters by view and sorts by lastUpdated descending without mutating input', () => {
    const active = filterProjects(items, { view: 'active', tag: null })
    expect(active.map((p) => p.id)).toEqual([
      'new-active',
      'mid-active',
      'old-active',
    ])

    const archived = filterProjects(items, { view: 'archived', tag: null })
    expect(archived.map((p) => p.id)).toEqual(['archived-2', 'archived-1'])
    expect(items[0].id).toBe('old-active')
  })

  it('filters case-insensitively by tag within the selected view', () => {
    const taggedActive = filterProjects(items, { view: 'active', tag: 'HSK 3' })
    expect(taggedActive.map((p) => p.id)).toEqual(['new-active', 'old-active'])

    const taggedArchived = filterProjects(items, {
      view: 'archived',
      tag: 'hsk 3',
    })
    expect(taggedArchived.map((p) => p.id)).toEqual(['archived-1'])
  })
})

describe('useProjectsStore tags and archive', () => {
  it('normalizes tags via setProjectTags and removes the tags field when cleared', () => {
    useProjectsStore.setState({
      projects: [makeProject('p1')],
      activeId: 'p1',
    })

    useProjectsStore
      .getState()
      .setProjectTags('p1', ['  HSK 4 ', 'hsk 4', 'Reading', ''])
    let stored = useProjectsStore.getState().projects[0]
    expect(stored.tags).toEqual(['HSK 4', 'Reading'])
    expect(stored.lastUpdated).toBeGreaterThan(100)

    useProjectsStore.getState().setProjectTags('p1', ['  ', ''])
    stored = useProjectsStore.getState().projects[0]
    expect(stored.tags).toBeUndefined()
    expect('tags' in stored).toBe(false)
  })

  it('toggles archived state via setProjectArchived and removes the field when restored', () => {
    useProjectsStore.setState({
      projects: [makeProject('p1')],
      activeId: 'p1',
    })

    useProjectsStore.getState().setProjectArchived('p1', true)
    let stored = useProjectsStore.getState().projects[0]
    expect(stored.archived).toBe(true)
    expect(stored.lastUpdated).toBeGreaterThan(100)

    useProjectsStore.getState().setProjectArchived('p1', false)
    stored = useProjectsStore.getState().projects[0]
    expect(stored.archived).toBeUndefined()
    expect('archived' in stored).toBe(false)
  })

  it('copies tags when duplicating a project but starts the copy active', () => {
    useProjectsStore.setState({
      projects: [
        makeProject('p1', {
          title: 'Lesson 1',
          tags: ['HSK 3', 'Dialogue'],
          archived: true,
        }),
      ],
      activeId: 'p1',
    })

    const copy = useProjectsStore.getState().duplicateProject('p1')
    expect(copy).toBeDefined()
    expect(copy?.tags).toEqual(['HSK 3', 'Dialogue'])
    expect(copy?.tags).not.toBe(useProjectsStore.getState().projects[0].tags)
    expect(copy?.archived).toBeUndefined()
    expect('archived' in (copy ?? {})).toBe(false)
  })

  it('preserves normalized tags and archived state in applySynced', () => {
    useProjectsStore.getState().applySynced([
      {
        id: 'remote-1',
        updatedAt: 500,
        deleted: false,
        data: {
          title: 'Remote archived',
          text: '你好',
          doc: defaultDocumentState(),
          tags: ['  HSK 5 ', 'hsk 5', 'Podcast'],
          archived: true,
        },
      },
      {
        id: 'remote-2',
        updatedAt: 500,
        deleted: false,
        data: {
          title: 'Remote active',
          text: '世界',
          doc: defaultDocumentState(),
          tags: ['   '],
          archived: false,
        },
      },
    ])

    const r1 = useProjectsStore
      .getState()
      .projects.find((p) => p.id === 'remote-1')!
    const r2 = useProjectsStore
      .getState()
      .projects.find((p) => p.id === 'remote-2')!

    expect(r1.tags).toEqual(['HSK 5', 'Podcast'])
    expect(r1.archived).toBe(true)
    expect('tags' in r2).toBe(false)
    expect('archived' in r2).toBe(false)
  })

  it('includes tags and archived in sync payloads only when set', async () => {
    useProjectsStore.setState({
      projects: [
        makeProject('tagged', { tags: ['HSK 3'], archived: true }),
        makeProject('plain'),
      ],
      activeId: 'tagged',
    })
    useSyncStore.setState({ userId: 'u1', cursor: 0, pushed: {} })
    vi.mocked(sync).mockResolvedValueOnce({
      ok: true,
      cursor: 100,
      projects: [],
      settings: null,
      conflicts: [],
    })

    await useSyncStore.getState().syncNow()

    const sent = vi.mocked(sync).mock.calls[0][0].data.projects
    const sentTagged = sent.find((p) => p.id === 'tagged')!
    const sentPlain = sent.find((p) => p.id === 'plain')!

    expect(sentTagged.data?.tags).toEqual(['HSK 3'])
    expect(sentTagged.data?.archived).toBe(true)
    expect('tags' in (sentPlain.data ?? {})).toBe(false)
    expect('archived' in (sentPlain.data ?? {})).toBe(false)
  })

  it('backfills tags, archived, and source when local and remote share the same timestamp', () => {
    const existing = makeProject('backfill-1', { lastUpdated: 5000 })
    useProjectsStore.setState({
      projects: [existing],
      activeId: 'backfill-1',
    })

    useProjectsStore.getState().applySynced([
      {
        id: 'backfill-1',
        updatedAt: 5000,
        deleted: false,
        data: {
          title: existing.title,
          text: '你好',
          doc: { ...existing.doc },
          tags: ['YouTube', 'Songs'],
          archived: true,
          source: {
            kind: 'youtube',
            url: 'https://www.youtube.com/watch?v=cLdot3IoKYA',
            videoId: 'cLdot3IoKYA',
            language: 'zh',
            method: 'gemini',
            provider: 'gemini-3.8-flash',
          },
        },
      },
    ])

    const updated = useProjectsStore
      .getState()
      .projects.find((p) => p.id === 'backfill-1')!
    expect(updated.tags).toEqual(['YouTube', 'Songs'])
    expect(updated.archived).toBe(true)
    expect(updated.source?.kind).toBe('youtube')
    expect(updated.source?.videoId).toBe('cLdot3IoKYA')
  })

  it('resets persisted sync cursor on v0 -> v1 migration so older devices backfill metadata', () => {
    const migrate = useSyncStore.persist.getOptions().migrate!
    const migrated = migrate(
      { userId: 'u1', cursor: 999999, pushed: { p1: 5000 } },
      0,
    ) as { userId: string; cursor: number; pushed: Record<string, number> }

    expect(migrated.cursor).toBe(0)
    expect(migrated.userId).toBe('u1')
    expect(migrated.pushed).toEqual({ p1: 5000 })
  })
})
