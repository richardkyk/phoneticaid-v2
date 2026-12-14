// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPieceTable, extractStyleRuns, getText } from '@/lib/piece-table'
import { defaultDocumentState } from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { useSyncStore } from '@/lib/stores/sync-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { sync } from '@/lib/sync/functions'
import type { ProjectData } from '@/lib/sync/functions'
import {
  AUTO_VERSION_CHAR_DELTA,
  AUTO_VERSION_INTERVAL_MS,
  buildTextPreview,
  countTextChars,
  decideSyncWrite,
  estimateTextChange,
  isKeyVersion,
  isSignificantTextChange,
  MAX_VERSION_LABEL_LENGTH,
  mergeRestoredProjectData,
  normalizeVersionLabel,
  shouldCreateSyncVersion,
  TEXT_PREVIEW_MAX_CHARS,
  versionContentEquals,
} from '@/lib/versions/core'
import type {
  ProjectVersionDetail,
  ProjectVersionSummary,
} from '@/lib/versions/core'
import { computeLineDiff, summarizeLineDiff } from '@/lib/versions/diff'
import {
  getProjectVersion,
  listProjectVersions,
  renameProjectVersion,
  restoreProjectVersion,
  saveProjectVersion,
} from '@/lib/versions/functions'
import { VersionHistoryDialog } from '@/components/version-history-dialog'

const navigateMock = vi.fn()
const signInSocialMock = vi.fn()
const useSessionMock = vi.fn()
const toastSuccessMock = vi.fn()
const toastWarningMock = vi.fn()
const toastErrorMock = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}))

vi.mock('@/lib/auth-client', () => ({
  authClient: {
    useSession: () => useSessionMock(),
    signIn: {
      social: (...args: Array<unknown>) => signInSocialMock(...args),
    },
  },
}))

vi.mock('sonner', () => ({
  toast: {
    success: (...args: Array<unknown>) => toastSuccessMock(...args),
    warning: (...args: Array<unknown>) => toastWarningMock(...args),
    error: (...args: Array<unknown>) => toastErrorMock(...args),
  },
}))

vi.mock('@/lib/sync/functions', () => ({
  sync: vi.fn(),
}))

vi.mock('@/lib/versions/functions', () => ({
  listProjectVersions: vi.fn(),
  getProjectVersion: vi.fn(),
  saveProjectVersion: vi.fn(),
  renameProjectVersion: vi.fn(),
  restoreProjectVersion: vi.fn(),
}))

function makeData(overrides: Partial<ProjectData> = {}): ProjectData {
  return {
    title: 'Lesson 1',
    text: '你好世界',
    doc: { ...defaultDocumentState() },
    ...overrides,
  }
}

function makeProject(id: string, text: string, lastUpdated = 100): Project {
  return {
    id,
    title: `Project ${id}`,
    pt: createPieceTable(text),
    doc: defaultDocumentState(),
    lastUpdated,
  }
}

function flushMicrotasks() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0))
}

describe('versions core domain helpers', () => {
  it('builds collapsed previews and counts non-whitespace characters', () => {
    expect(buildTextPreview('  你好\n\t世界  ')).toBe('你好 世界')
    expect(buildTextPreview('   \n  ')).toBe('')

    const longText = '中'.repeat(TEXT_PREVIEW_MAX_CHARS + 25)
    const preview = buildTextPreview(longText)
    expect(Array.from(preview).length).toBeLessThanOrEqual(
      TEXT_PREVIEW_MAX_CHARS,
    )
    expect(preview.endsWith('…')).toBe(true)

    expect(countTextChars('你好\n世界 ')).toBe(4)
    expect(countTextChars('   ')).toBe(0)
    expect(countTextChars('𠀀好')).toBe(2)
  })

  it('compares canonical content while ignoring transient metadata', () => {
    const base = makeData({
      styles: [],
      doc: { columns: 10, showPinyin: true },
      tags: ['hsk1'],
      archived: false,
      importJob: {
        jobId: 'j1',
        status: 'running',
        kind: 'youtube',
        language: 'zh',
      },
    })
    const reordered = makeData({
      styles: undefined,
      doc: { showPinyin: true, columns: 10 },
      tags: ['hsk2', 'reading'],
      archived: true,
      importJob: undefined,
    })

    expect(versionContentEquals(base, reordered)).toBe(true)
    expect(versionContentEquals(base, makeData({ text: '你好世界！' }))).toBe(
      false,
    )
    expect(
      versionContentEquals(
        base,
        makeData({ styles: [{ start: 0, end: 2, underline: true }] }),
      ),
    ).toBe(false)
  })

  it('decides when sync should create automatic and event versions', () => {
    const now = 1_000_000

    // Queued or running empty import job does not create a blank snapshot
    expect(
      shouldCreateSyncVersion({
        latest: null,
        nextData: makeData({
          text: '   ',
          importJob: {
            jobId: 'j1',
            status: 'queued',
            kind: 'youtube',
            language: 'zh',
          },
        }),
        now,
      }),
    ).toEqual({ create: false })

    // Explicit import and reimport events
    expect(
      shouldCreateSyncVersion({
        latest: null,
        nextData: makeData({ text: '字幕' }),
        now,
        eventKind: 'import',
      }),
    ).toEqual({ create: true, kind: 'import', snapshotCurrentFirst: false })

    expect(
      shouldCreateSyncVersion({
        latest: { createdAt: now - 1000, kind: 'import', data: makeData() },
        nextData: makeData({ text: '重新导入' }),
        now,
        eventKind: 'reimport',
      }),
    ).toEqual({ create: true, kind: 'reimport', snapshotCurrentFirst: true })

    // First version without eventKind
    expect(
      shouldCreateSyncVersion({
        latest: null,
        nextData: makeData(),
        now,
      }),
    ).toEqual({ create: true, kind: 'auto', snapshotCurrentFirst: false })

    expect(
      shouldCreateSyncVersion({
        latest: null,
        nextData: makeData({
          source: { kind: 'youtube', language: 'zh', method: 'captions' },
        }),
        now,
      }),
    ).toEqual({ create: true, kind: 'import', snapshotCurrentFirst: false })

    // Unchanged content skips version creation
    expect(
      shouldCreateSyncVersion({
        latest: {
          createdAt: now - AUTO_VERSION_INTERVAL_MS * 2,
          kind: 'auto',
          data: makeData(),
        },
        nextData: makeData({ archived: true }),
        now,
      }),
    ).toEqual({ create: false })

    // Small edit inside interval skips
    expect(
      shouldCreateSyncVersion({
        latest: {
          createdAt: now - AUTO_VERSION_INTERVAL_MS + 1000,
          kind: 'auto',
          data: makeData({ text: '你好' }),
        },
        nextData: makeData({ text: '你好吗' }),
        now,
      }),
    ).toEqual({ create: false })

    // Elapsed interval creates auto version
    expect(
      shouldCreateSyncVersion({
        latest: {
          createdAt: now - AUTO_VERSION_INTERVAL_MS,
          kind: 'auto',
          data: makeData({ text: '你好' }),
        },
        nextData: makeData({ text: '你好吗' }),
        now,
      }),
    ).toEqual({ create: true, kind: 'auto', snapshotCurrentFirst: false })

    // Large text delta creates auto version even within interval
    expect(
      shouldCreateSyncVersion({
        latest: {
          createdAt: now - 1000,
          kind: 'auto',
          data: makeData({ text: '你好' }),
        },
        nextData: makeData({
          text: '你好' + '字'.repeat(AUTO_VERSION_CHAR_DELTA),
        }),
        now,
      }),
    ).toEqual({ create: true, kind: 'auto', snapshotCurrentFirst: false })

    // Large destructive deletion snapshots pre-edit head first
    const hundredChars = '中'.repeat(100)
    expect(estimateTextChange(hundredChars, '')).toBe(100)
    expect(isSignificantTextChange(hundredChars, '')).toBe(true)
    expect(
      shouldCreateSyncVersion({
        latest: {
          createdAt: now - 60_000,
          kind: 'auto',
          data: makeData({ text: '你好' }),
        },
        existingData: makeData({ text: hundredChars }),
        nextData: makeData({ text: '' }),
        now,
      }),
    ).toEqual({ create: true, kind: 'auto', snapshotCurrentFirst: true })

    // Same-length replacement of >= 120 chars triggers significant change too
    expect(
      isSignificantTextChange(
        '甲'.repeat(AUTO_VERSION_CHAR_DELTA),
        '乙'.repeat(AUTO_VERSION_CHAR_DELTA),
      ),
    ).toBe(true)
  })

  it('merges restored content while keeping current tags/archived and stripping importJob', () => {
    const current = makeData({
      title: 'Current Title',
      text: '当前文本',
      tags: ['HSK2', 'study'],
      archived: true,
      importJob: {
        jobId: 'job-old',
        status: 'running',
        kind: 'youtube',
        url: 'https://youtu.be/abc',
        language: 'zh',
      },
    })
    const target = makeData({
      title: 'Old Snapshot',
      text: '历史文本',
      styles: [{ start: 0, end: 2, underline: true }],
      tags: ['OldTag'],
      archived: false,
      importJob: {
        jobId: 'job-stale',
        status: 'running',
        kind: 'youtube',
        url: 'https://youtu.be/abc',
        language: 'zh',
      },
    })

    const merged = mergeRestoredProjectData(current, target)
    expect(merged.title).toBe('Old Snapshot')
    expect(merged.text).toBe('历史文本')
    expect(merged.styles).toEqual([{ start: 0, end: 2, underline: true }])
    expect(merged.tags).toEqual(['HSK2', 'study'])
    expect(merged.archived).toBe(true)
    expect(merged.importJob).toBeUndefined()
  })

  it('decides optimistic CAS writes, skips, and conflicts accurately', () => {
    const existingData = makeData({ text: '服务器版本' })
    const localEdit = makeData({ text: '本地修改' })

    expect(
      decideSyncWrite({
        existing: null,
        incoming: { updatedAt: 100, deleted: false, data: localEdit },
      }),
    ).toEqual({ action: 'insert', nextRevision: 1 })

    // Matching baseRevision updates and increments revision
    expect(
      decideSyncWrite({
        existing: {
          updatedAt: 100,
          revision: 3,
          deleted: false,
          data: existingData,
        },
        incoming: {
          updatedAt: 200,
          deleted: false,
          baseRevision: 3,
          data: localEdit,
        },
      }),
    ).toEqual({ action: 'update', nextRevision: 4 })

    // Stale baseRevision with different content triggers edit conflict
    expect(
      decideSyncWrite({
        existing: {
          updatedAt: 200,
          revision: 5,
          deleted: false,
          data: existingData,
        },
        incoming: {
          updatedAt: 250,
          deleted: false,
          baseRevision: 3,
          data: localEdit,
        },
      }),
    ).toEqual({
      action: 'conflict',
      serverRevision: 5,
      baseRevision: 3,
      reason: 'edit',
    })

    // Stale delete against newer live server revision triggers delete conflict
    expect(
      decideSyncWrite({
        existing: {
          updatedAt: 200,
          revision: 5,
          deleted: false,
          data: existingData,
        },
        incoming: {
          updatedAt: 250,
          deleted: true,
          baseRevision: 3,
        },
      }),
    ).toEqual({
      action: 'conflict',
      serverRevision: 5,
      baseRevision: 3,
      reason: 'delete',
    })

    // Live edit against deleted server head undeletes so work is never hidden
    expect(
      decideSyncWrite({
        existing: {
          updatedAt: 200,
          revision: 5,
          deleted: true,
          data: null,
        },
        incoming: {
          updatedAt: 250,
          deleted: false,
          baseRevision: 3,
          data: localEdit,
        },
      }),
    ).toEqual({ action: 'update', nextRevision: 6 })

    // Stale baseRevision with identical content skips (idempotent retry)
    expect(
      decideSyncWrite({
        existing: {
          updatedAt: 200,
          revision: 5,
          deleted: false,
          data: existingData,
        },
        incoming: {
          updatedAt: 250,
          deleted: false,
          baseRevision: 3,
          data: makeData({ text: '服务器版本' }),
        },
      }),
    ).toEqual({ action: 'skip' })

    // Legacy client without baseRevision falls back to timestamp ordering
    expect(
      decideSyncWrite({
        existing: {
          updatedAt: 200,
          revision: 2,
          deleted: false,
          data: existingData,
        },
        incoming: { updatedAt: 250, deleted: false, data: localEdit },
      }),
    ).toEqual({ action: 'update', nextRevision: 3 })

    expect(
      decideSyncWrite({
        existing: {
          updatedAt: 200,
          revision: 2,
          deleted: false,
          data: existingData,
        },
        incoming: { updatedAt: 150, deleted: false, data: localEdit },
      }),
    ).toEqual({ action: 'skip' })
  })

  it('normalizes version labels and identifies key versions', () => {
    expect(normalizeVersionLabel(null)).toBeNull()
    expect(normalizeVersionLabel('   \n\t  ')).toBeNull()
    expect(normalizeVersionLabel('  Draft   v1 \n final ')).toBe(
      'Draft v1 final',
    )
    expect(
      Array.from(
        normalizeVersionLabel('a'.repeat(MAX_VERSION_LABEL_LENGTH + 20))!,
      ).length,
    ).toBe(MAX_VERSION_LABEL_LENGTH)

    expect(isKeyVersion({ kind: 'auto', label: null })).toBe(false)
    expect(isKeyVersion({ kind: 'auto', label: 'Milestone' })).toBe(true)
    expect(isKeyVersion({ kind: 'manual', label: null })).toBe(true)
    expect(isKeyVersion({ kind: 'import', label: null })).toBe(true)
    expect(isKeyVersion({ kind: 'reimport', label: null })).toBe(true)
    expect(isKeyVersion({ kind: 'restore', label: null })).toBe(true)
    expect(isKeyVersion({ kind: 'conflict', label: null })).toBe(true)
  })
})

describe('line diff helper', () => {
  it('computes LCS line diffs and summaries', () => {
    const ops = computeLineDiff(
      '第一行\n第二行\n第三行',
      '第一行\n修改行\n第三行\n第四行',
    )
    expect(ops).toEqual([
      { type: 'same', text: '第一行' },
      { type: 'remove', text: '第二行' },
      { type: 'add', text: '修改行' },
      { type: 'same', text: '第三行' },
      { type: 'add', text: '第四行' },
    ])
    expect(summarizeLineDiff(ops)).toEqual({ added: 2, removed: 1 })
  })

  it('handles empty strings and large fallback diffs cleanly', () => {
    expect(computeLineDiff('', '')).toEqual([])
    expect(computeLineDiff('', '你好')).toEqual([{ type: 'add', text: '你好' }])
    expect(computeLineDiff('你好', '')).toEqual([
      { type: 'remove', text: '你好' },
    ])

    // Large diff beyond LCS matrix cap falls back cleanly while keeping prefix/suffix
    const before = [
      'head',
      ...Array.from({ length: 600 }, (_, i) => `a${i}`),
      'tail',
    ].join('\n')
    const after = [
      'head',
      ...Array.from({ length: 600 }, (_, i) => `b${i}`),
      'tail',
    ].join('\n')
    const ops = computeLineDiff(before, after)
    expect(ops[0]).toEqual({ type: 'same', text: 'head' })
    expect(ops[ops.length - 1]).toEqual({ type: 'same', text: 'tail' })
    expect(summarizeLineDiff(ops)).toEqual({ added: 600, removed: 600 })
  })
})

describe('projects-store and sync-store version integration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    useHistoryStore.setState({ past: [], future: [], inactive: {} })
    useProjectsStore.setState({
      projectCount: 1,
      projects: [makeProject('p1', '本地内容', 500)],
      activeId: 'p1',
      deleted: {},
    })
    useSyncStore.setState({
      userId: 'u1',
      cursor: 0,
      pushed: {},
      revisions: {},
      pendingVersionEvents: {},
      settingsUpdatedAt: 0,
      settingsPushed: 0,
      status: 'idle',
      lastSynced: null,
    })
    useUiStore.setState({ versionHistoryOpen: false })
  })

  it('forces server head when forceIds is provided on applySynced and resets undo history', () => {
    useHistoryStore.getState().push({ undo: vi.fn(), redo: vi.fn() })
    const remote = {
      id: 'p1',
      updatedAt: 200, // older than local 500
      deleted: false,
      revision: 4,
      data: makeData({ title: 'Server Title', text: '服务器权威内容' }),
    }

    // Without forceIds, older remote is ignored
    useProjectsStore.getState().applySynced([remote])
    expect(getText(useProjectsStore.getState().getActiveProject().pt)).toBe(
      '本地内容',
    )
    expect(useHistoryStore.getState().past).toHaveLength(1)

    // With forceIds, remote replaces local and resets history
    useProjectsStore
      .getState()
      .applySynced([remote], { forceIds: new Set(['p1']) })
    expect(getText(useProjectsStore.getState().getActiveProject().pt)).toBe(
      '服务器权威内容',
    )
    expect(useProjectsStore.getState().getActiveProject().title).toBe(
      'Server Title',
    )
    expect(useHistoryStore.getState().past).toHaveLength(0)
  })

  it('creates an independent project via duplicateFromSnapshot', () => {
    const snapshotData = makeData({
      title: 'Original',
      text: '你好世界',
      styles: [{ start: 0, end: 2, underline: true }],
      readings: { 你好世界: { 0: 'nǐ' } },
      pickedReadings: { 你好世界: { 1: 'hǎo' } },
      source: {
        kind: 'youtube',
        url: 'https://youtu.be/abc',
        language: 'zh',
        method: 'captions',
      },
      tags: ['HSK1'],
    })

    const copy = useProjectsStore
      .getState()
      .duplicateFromSnapshot('Original (Rev #2)', snapshotData)

    expect(copy.id).not.toBe('p1')
    expect(copy.title).toBe('Original (Rev #2)')
    expect(getText(copy.pt)).toBe('你好世界')
    expect(extractStyleRuns(copy.pt)).toEqual([
      { start: 0, end: 2, underline: true },
    ])
    expect(copy.readings).toEqual({ 你好世界: { 0: 'nǐ' } })
    expect(copy.pickedReadings).toEqual({ 你好世界: { 1: 'hǎo' } })
    expect(copy.source?.url).toBe('https://youtu.be/abc')
    expect(copy.tags).toEqual(['HSK1'])
  })

  it('tracks pendingVersionEvents, persists revisions, and handles sync conflicts', async () => {
    useSyncStore.getState().markVersionEvent('p1', 'import')
    expect(useSyncStore.getState().pendingVersionEvents).toEqual({
      p1: 'import',
    })

    vi.mocked(sync).mockResolvedValueOnce({
      ok: true,
      cursor: 1000,
      projects: [
        {
          id: 'p1',
          updatedAt: 500,
          deleted: false,
          revision: 1,
          data: makeData({ title: 'Project p1', text: '本地内容' }),
        },
      ],
      settings: null,
      conflicts: [],
    })

    await useSyncStore.getState().syncNow()

    const firstCall = vi.mocked(sync).mock.calls[0][0].data.projects[0]
    expect(firstCall.versionEvent).toBe('import')
    expect(useSyncStore.getState().pendingVersionEvents).toEqual({})
    expect(useSyncStore.getState().revisions).toEqual({ p1: 1 })

    // Verify revisions survive persist rehydration
    const stored = JSON.parse(localStorage.getItem('sync-state')!)
    expect(stored.state.revisions).toEqual({ p1: 1 })

    // Make a local edit and simulate a conflict from server
    useProjectsStore.getState().updateProject('p1', {
      pt: createPieceTable('本地冲突编辑'),
    })
    vi.mocked(sync).mockResolvedValueOnce({
      ok: true,
      cursor: 2000,
      projects: [
        {
          id: 'p1',
          updatedAt: 400, // even if server clock is older, conflict forces server head
          deleted: false,
          revision: 3,
          data: makeData({ title: 'Project p1', text: '另一台设备的改动' }),
        },
      ],
      settings: null,
      conflicts: [
        { projectId: 'p1', conflictVersionId: 'v-conflict', serverRevision: 3 },
      ],
    })

    await useSyncStore.getState().syncNow()

    const secondCall = vi.mocked(sync).mock.calls[1][0].data.projects[0]
    expect(secondCall.baseRevision).toBe(1)
    expect(getText(useProjectsStore.getState().getActiveProject().pt)).toBe(
      '另一台设备的改动',
    )
    expect(useSyncStore.getState().revisions.p1).toBe(3)
    expect(toastWarningMock).toHaveBeenCalledOnce()

    // Clicking the toast action opens Version History
    const toastOpts = toastWarningMock.mock.calls[0][1] as {
      action: { label: string; onClick: () => void }
    }
    expect(toastOpts.action.label).toBe('View history')
    toastOpts.action.onClick()
    expect(useUiStore.getState().versionHistoryOpen).toBe(true)
  })

  it('applies restored server projects cleanly via applyServerProject', () => {
    useSyncStore.getState().markVersionEvent('p1', 'reimport')
    useSyncStore.getState().applyServerProject({
      id: 'p1',
      updatedAt: 999,
      deleted: false,
      revision: 7,
      data: makeData({ title: 'Restored', text: '恢复后的内容' }),
    })

    expect(getText(useProjectsStore.getState().getActiveProject().pt)).toBe(
      '恢复后的内容',
    )
    expect(useSyncStore.getState().revisions.p1).toBe(7)
    expect(useSyncStore.getState().pushed.p1).toBe(999)
    expect(useSyncStore.getState().pendingVersionEvents.p1).toBeUndefined()
  })

  it('does not advance baseRevision when a non-forced remote update is rejected by a newer local edit', async () => {
    // Establish baseline revision 5 on this device
    useSyncStore.setState({
      pushed: { p1: 500 },
      revisions: { p1: 5 },
    })

    // User makes a local edit (e.g. Undo) with timestamp 900
    useProjectsStore.setState((s) => ({
      projects: s.projects.map((p) =>
        p.id === 'p1'
          ? { ...p, pt: createPieceTable('本地撤销'), lastUpdated: 900 }
          : p,
      ),
    }))

    // Server returns an unforced remote update from another device at rev 6 with older clock 800
    vi.mocked(sync).mockResolvedValueOnce({
      ok: true,
      cursor: 1500,
      projects: [
        {
          id: 'p1',
          updatedAt: 800,
          deleted: false,
          revision: 6,
          data: makeData({ title: 'Project p1', text: '另一台设备的恢复' }),
        },
      ],
      settings: null,
      conflicts: [],
    })

    // Force a pull-only sync where local pushed is temporarily kept behind so remote is evaluated
    useSyncStore.setState({ pushed: { p1: 900 } })
    await useSyncStore.getState().syncNow()

    // Local kept its newer clock 900, so baseRevision must remain 5 (not 6)
    expect(getText(useProjectsStore.getState().getActiveProject().pt)).toBe(
      '本地撤销',
    )
    expect(useSyncStore.getState().revisions.p1).toBe(5)
  })

  it('does not lose edits typed while a conflicting sync is in flight', async () => {
    useSyncStore.setState({
      pushed: { p1: 400 },
      revisions: { p1: 2 },
    })

    let resolveFirstSync!: (value: Awaited<ReturnType<typeof sync>>) => void
    vi.mocked(sync).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstSync = resolve
        }),
    )

    // Start syncing timestamp 500 ('本地内容')
    const syncPromise = useSyncStore.getState().syncNow()

    // While first sync is in flight, user types new text (timestamp advances past 500)
    useProjectsStore.getState().updateProject('p1', {
      pt: createPieceTable('同步期间新打的字'),
    })

    // Queue the second automatic follow-up sync response
    vi.mocked(sync).mockResolvedValueOnce({
      ok: true,
      cursor: 3000,
      projects: [
        {
          id: 'p1',
          updatedAt: 2500,
          deleted: false,
          revision: 4,
          data: makeData({ title: 'Project p1', text: '服务器版本' }),
        },
      ],
      settings: null,
      conflicts: [
        {
          projectId: 'p1',
          conflictVersionId: 'v-conflict-2',
          serverRevision: 4,
          reason: 'edit',
        },
      ],
    })

    // First sync resolves with a conflict from an older sent payload
    resolveFirstSync({
      ok: true,
      cursor: 2000,
      projects: [
        {
          id: 'p1',
          updatedAt: 2500,
          deleted: false,
          revision: 4,
          data: makeData({ title: 'Project p1', text: '服务器版本' }),
        },
      ],
      settings: null,
      conflicts: [
        {
          projectId: 'p1',
          conflictVersionId: 'v-conflict-1',
          serverRevision: 4,
          reason: 'edit',
        },
      ],
    })

    await syncPromise

    // The second pass MUST have sent the in-flight typed text so it was preserved
    expect(vi.mocked(sync)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(sync).mock.calls[1][0].data.projects[0].data?.text).toBe(
      '同步期间新打的字',
    )
    expect(vi.mocked(sync).mock.calls[1][0].data.projects[0].baseRevision).toBe(
      2,
    )
    // After the second pass (where no further edits happened), client converges to server head
    expect(getText(useProjectsStore.getState().getActiveProject().pt)).toBe(
      '服务器版本',
    )
    expect(useSyncStore.getState().revisions.p1).toBe(4)
  })

  it('resurrects project locally when a stale delete hits a server delete conflict', async () => {
    useSyncStore.setState({
      pushed: { p1: 500 },
      revisions: { p1: 2 },
    })
    useProjectsStore.getState().deleteProject('p1')
    expect(useProjectsStore.getState().projects).toHaveLength(0)

    vi.mocked(sync).mockResolvedValueOnce({
      ok: true,
      cursor: 2000,
      projects: [
        {
          id: 'p1',
          updatedAt: 400, // older clock than local delete tombstone
          deleted: false,
          revision: 3,
          data: makeData({ title: 'Still Alive', text: '另一台设备已更新' }),
        },
      ],
      settings: null,
      conflicts: [
        {
          projectId: 'p1',
          conflictVersionId: null,
          serverRevision: 3,
          reason: 'delete',
        },
      ],
    })

    await useSyncStore.getState().syncNow()

    expect(useProjectsStore.getState().projects).toHaveLength(1)
    expect(useProjectsStore.getState().projects[0].title).toBe('Still Alive')
    expect(useSyncStore.getState().revisions.p1).toBe(3)
    expect(toastWarningMock).toHaveBeenCalledWith(
      'This project was updated on another device, so the delete was cancelled.',
      undefined,
    )
  })

  it('resurrects an already-deleted local project when the server advances to a newer live revision', async () => {
    // Device A deleted p1 at timestamp 1000 and already pushed that delete at rev 5
    useProjectsStore.setState({
      projects: [],
      activeId: '',
      deleted: { p1: 1000 },
    })
    useSyncStore.setState({
      pushed: { p1: 1000 },
      revisions: { p1: 5 },
    })

    // Device B resurrected p1 on the server at rev 6, even with an earlier timestamp 900
    vi.mocked(sync).mockResolvedValueOnce({
      ok: true,
      cursor: 2000,
      projects: [
        {
          id: 'p1',
          updatedAt: 900,
          deleted: false,
          revision: 6,
          data: makeData({ title: 'Resurrected', text: '离线恢复的编辑' }),
        },
      ],
      settings: null,
      conflicts: [],
    })

    await useSyncStore.getState().syncNow()

    expect(useProjectsStore.getState().projects).toHaveLength(1)
    expect(useProjectsStore.getState().projects[0].title).toBe('Resurrected')
    expect(getText(useProjectsStore.getState().projects[0].pt)).toBe(
      '离线恢复的编辑',
    )
    expect(useProjectsStore.getState().deleted.p1).toBeUndefined()
    expect(useSyncStore.getState().revisions.p1).toBe(6)
  })
})

describe('VersionHistoryDialog component', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  const summaryV3: ProjectVersionSummary = {
    id: 'v3',
    projectId: 'p1',
    revision: 3,
    parentVersionId: 'v2',
    restoredFromVersionId: null,
    authorId: 'u1',
    authorName: 'Alice',
    kind: 'manual',
    label: 'Final draft',
    createdAt: 1_700_000_300_000,
    textPreview: '你好世界\n最新一行',
    charCount: 8,
  }

  const summaryV2: ProjectVersionSummary = {
    id: 'v2',
    projectId: 'p1',
    revision: 2,
    parentVersionId: 'v1',
    restoredFromVersionId: null,
    authorId: 'u1',
    authorName: 'Alice',
    kind: 'auto',
    label: null,
    createdAt: 1_700_000_200_000,
    textPreview: '你好世界\n旧的一行',
    charCount: 8,
  }

  const summaryV1: ProjectVersionSummary = {
    id: 'v1',
    projectId: 'p1',
    revision: 1,
    parentVersionId: null,
    restoredFromVersionId: null,
    authorId: 'u1',
    authorName: 'Alice',
    kind: 'import',
    label: null,
    createdAt: 1_700_000_100_000,
    textPreview: '初始导入内容',
    charCount: 6,
  }

  const detailById: Record<string, ProjectVersionDetail<ProjectData>> = {
    v3: {
      ...summaryV3,
      data: makeData({ title: 'Story', text: '你好世界\n最新一行' }),
    },
    v2: {
      ...summaryV2,
      data: makeData({ title: 'Story', text: '你好世界\n旧的一行' }),
    },
    v1: {
      ...summaryV1,
      data: makeData({ title: 'Story', text: '初始导入内容' }),
    },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true

    useProjectsStore.setState({
      projectCount: 1,
      projects: [makeProject('p1', '你好世界\n最新一行', 1000)],
      activeId: 'p1',
      deleted: {},
    })
    useSyncStore.setState({
      userId: 'u1',
      cursor: 0,
      pushed: { p1: 1000 },
      revisions: { p1: 3 },
      pendingVersionEvents: {},
      settingsUpdatedAt: 0,
      settingsPushed: 0,
      status: 'idle',
      lastSynced: null,
    })
    useUiStore.setState({ versionHistoryOpen: true })

    vi.mocked(sync).mockResolvedValue({
      ok: true,
      cursor: 1000,
      projects: [],
      settings: null,
      conflicts: [],
    })
    vi.mocked(listProjectVersions).mockResolvedValue({
      ok: true,
      versions: [summaryV3, summaryV2, summaryV1],
      currentRevision: 3,
    })
    vi.mocked(getProjectVersion).mockImplementation(async ({ data }) => {
      const found = detailById[data.versionId]
      return found
        ? { ok: true, version: found }
        : { ok: false, error: 'not-found' }
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    useUiStore.setState({ versionHistoryOpen: false })
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = false
  })

  function findButton(text: string): HTMLButtonElement {
    const buttons = Array.from(document.body.querySelectorAll('button'))
    const match = buttons.find((b) => b.textContent?.trim() === text)
    if (!match) throw new Error(`Button not found: ${text}`)
    return match
  }

  it('shows sign-in prompt when signed out', async () => {
    useSessionMock.mockReturnValue({ data: null, isPending: false })

    await act(async () => {
      root.render(createElement(VersionHistoryDialog))
      await flushMicrotasks()
    })

    expect(document.body.textContent).toContain(
      'Sign in for cloud version history',
    )
    const signInBtn = findButton('Sign in with Google')
    await act(async () => {
      signInBtn.click()
    })
    expect(signInSocialMock).toHaveBeenCalledWith({
      provider: 'google',
      callbackURL: window.location.pathname,
    })
  })

  it('lists versions, filters key events, toggles diff view, restores, and makes a copy', async () => {
    useSessionMock.mockReturnValue({
      data: { user: { id: 'u1', name: 'Alice', email: 'a@example.com' } },
      isPending: false,
    })

    await act(async () => {
      root.render(createElement(VersionHistoryDialog))
      await flushMicrotasks()
      await flushMicrotasks()
    })

    expect(listProjectVersions).toHaveBeenCalledWith({
      data: { projectId: 'p1' },
    })
    // Timeline shows all 3 versions
    const timelineItems = document.body.querySelectorAll(
      'ul[aria-label="Version timeline"] > li',
    )
    expect(timelineItems).toHaveLength(3)
    expect(document.body.textContent).toContain('Final draft')
    expect(document.body.textContent).toContain('Current')
    expect(document.body.textContent).toContain('Rev #3')

    // Restore is disabled on current version
    expect(findButton('Restore').disabled).toBe(true)

    // Filter to Key events hides unlabeled auto version (v2)
    await act(async () => {
      findButton('Key events').click()
      await flushMicrotasks()
    })
    expect(
      document.body.querySelectorAll('ul[aria-label="Version timeline"] > li'),
    ).toHaveLength(2)

    // Switch back to All and select v2
    await act(async () => {
      findButton('All').click()
      await flushMicrotasks()
    })
    const v2Button = Array.from(
      document.body.querySelectorAll(
        'ul[aria-label="Version timeline"] button',
      ),
    ).find((b) => b.textContent?.includes('旧的一行')) as HTMLButtonElement
    expect(v2Button).toBeDefined()

    await act(async () => {
      v2Button.click()
      await flushMicrotasks()
      await flushMicrotasks()
    })
    expect(document.body.textContent).toContain('Rev #2')
    expect(findButton('Restore').disabled).toBe(false)

    // Toggle Changes tab to inspect line diff
    await act(async () => {
      findButton('Changes').click()
      await flushMicrotasks()
    })
    expect(document.body.textContent).toContain('+1 / -1 lines')

    // Restore v2 through confirmation prompt
    const summaryV4: ProjectVersionSummary = {
      id: 'v4',
      projectId: 'p1',
      revision: 4,
      parentVersionId: 'v3',
      restoredFromVersionId: 'v2',
      authorId: 'u1',
      authorName: 'Alice',
      kind: 'restore',
      label: null,
      createdAt: 1_700_000_400_000,
      textPreview: '你好世界\n旧的一行',
      charCount: 8,
    }
    detailById.v4 = { ...summaryV4, data: detailById.v2.data }
    vi.mocked(restoreProjectVersion).mockResolvedValueOnce({
      ok: true,
      project: {
        id: 'p1',
        updatedAt: 2000,
        deleted: false,
        revision: 4,
        data: detailById.v2.data,
      },
      version: summaryV4,
    })
    vi.mocked(listProjectVersions).mockResolvedValueOnce({
      ok: true,
      versions: [summaryV4, summaryV3, summaryV2, summaryV1],
      currentRevision: 4,
    })

    await act(async () => {
      findButton('Restore').click()
      await flushMicrotasks()
    })
    expect(document.body.textContent).toContain(
      'Restoring creates a new version without losing your existing history.',
    )

    await act(async () => {
      findButton('Confirm restore').click()
      await flushMicrotasks()
      await flushMicrotasks()
    })

    expect(restoreProjectVersion).toHaveBeenCalledWith({
      data: expect.objectContaining({ projectId: 'p1', versionId: 'v2' }),
    })
    expect(getText(useProjectsStore.getState().getActiveProject().pt)).toBe(
      '你好世界\n旧的一行',
    )
    expect(useSyncStore.getState().revisions.p1).toBe(4)
    expect(toastSuccessMock).toHaveBeenCalledWith('Restored version')

    // Make a copy duplicates snapshot, closes dialog, and navigates
    await act(async () => {
      findButton('Make a copy').click()
      await flushMicrotasks()
    })

    const allProjects = useProjectsStore.getState().projects
    expect(allProjects).toHaveLength(2)
    const createdCopy = allProjects.find((p) => p.id !== 'p1')!
    expect(createdCopy.title).toBe('Story (Rev #4)')
    expect(getText(createdCopy.pt)).toBe('你好世界\n旧的一行')
    expect(useUiStore.getState().versionHistoryOpen).toBe(false)
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/projects/$projectId',
      params: { projectId: createdCopy.id },
    })
  })

  it('saves a named version and renames an existing version', async () => {
    useSessionMock.mockReturnValue({
      data: { user: { id: 'u1', name: 'Alice', email: 'a@example.com' } },
      isPending: false,
    })

    const savedSummary: ProjectVersionSummary = {
      ...summaryV3,
      id: 'v-saved',
      label: 'Before edit',
      createdAt: 1_700_000_500_000,
    }
    detailById['v-saved'] = { ...savedSummary, data: detailById.v3.data }
    vi.mocked(saveProjectVersion).mockResolvedValueOnce({
      ok: true,
      version: savedSummary,
    })
    vi.mocked(renameProjectVersion).mockResolvedValueOnce({
      ok: true,
      version: { ...savedSummary, label: 'Renamed snapshot' },
    })

    await act(async () => {
      root.render(createElement(VersionHistoryDialog))
      await flushMicrotasks()
      await flushMicrotasks()
    })

    // Open Save version form
    await act(async () => {
      findButton('Save version').click()
      await flushMicrotasks()
    })
    const nameInput = document.body.querySelector(
      'input[aria-label="Version name"]',
    ) as HTMLInputElement
    expect(nameInput).not.toBeNull()

    vi.mocked(listProjectVersions).mockResolvedValueOnce({
      ok: true,
      versions: [savedSummary, summaryV3, summaryV2, summaryV1],
      currentRevision: 3,
    })

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set
      setter?.call(nameInput, 'Before edit')
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      findButton('Save').click()
      await flushMicrotasks()
      await flushMicrotasks()
    })

    expect(saveProjectVersion).toHaveBeenCalledWith({
      data: { projectId: 'p1', label: 'Before edit' },
    })
    expect(document.body.textContent).toContain('Before edit')

    // Rename the top version inline
    const renameBtn = document.body.querySelector(
      'button[aria-label="Rename version"]',
    ) as HTMLButtonElement
    await act(async () => {
      renameBtn.click()
      await flushMicrotasks()
    })
    const renameInput = document.body.querySelector(
      'input[aria-label="Rename version input"]',
    ) as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set
      setter?.call(renameInput, 'Renamed snapshot')
      renameInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const saveRenameBtn = document.body.querySelector(
      'button[aria-label="Save version name"]',
    ) as HTMLButtonElement
    await act(async () => {
      saveRenameBtn.click()
      await flushMicrotasks()
    })

    expect(renameProjectVersion).toHaveBeenCalledWith({
      data: {
        projectId: 'p1',
        versionId: 'v-saved',
        label: 'Renamed snapshot',
      },
    })
    expect(document.body.textContent).toContain('Renamed snapshot')
  })

  it('moves focus inside the dialog on open and restores trigger focus on close', async () => {
    useSessionMock.mockReturnValue({ data: null, isPending: false })
    useUiStore.setState({ versionHistoryOpen: false })

    const trigger = document.createElement('button')
    trigger.textContent = 'Trigger'
    document.body.appendChild(trigger)
    trigger.focus()
    expect(document.activeElement).toBe(trigger)

    await act(async () => {
      root.render(createElement(VersionHistoryDialog))
      useUiStore.getState().setVersionHistoryOpen(true)
      await flushMicrotasks()
    })

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.contains(document.activeElement)).toBe(true)

    await act(async () => {
      useUiStore.getState().setVersionHistoryOpen(false)
      await flushMicrotasks()
    })

    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('syncs pending edits before restoring and aborts restore if sync fails', async () => {
    useSessionMock.mockReturnValue({
      data: { user: { id: 'u1', name: 'Alice', email: 'a@example.com' } },
      isPending: false,
    })

    await act(async () => {
      root.render(createElement(VersionHistoryDialog))
      await flushMicrotasks()
      await flushMicrotasks()
    })

    // Select an older version so Restore is enabled
    const v1Btn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Imported'),
    )!
    await act(async () => {
      v1Btn.click()
      await flushMicrotasks()
      await flushMicrotasks()
    })

    // Fail the pre-restore syncNow() call
    vi.mocked(sync).mockRejectedValueOnce(new Error('offline'))
    await act(async () => {
      findButton('Restore').click()
      await flushMicrotasks()
    })
    await act(async () => {
      findButton('Confirm restore').click()
      await flushMicrotasks()
      await flushMicrotasks()
    })

    expect(restoreProjectVersion).not.toHaveBeenCalled()
    expect(toastErrorMock).toHaveBeenCalledWith(
      'Could not sync your latest edits before restoring. Check your connection and try again.',
    )
  })
})
