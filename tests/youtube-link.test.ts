// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { KaraokeTimingPanel } from '@/components/karaoke-timing-panel'
import { canUseKaraoke } from '@/lib/karaoke'
import { createPieceTable } from '@/lib/piece-table'
import { defaultDocumentState } from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { setYouTubeLink, useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { canReimportSource } from '@/lib/transcribe/source-meta'
import type { ProjectSource } from '@/lib/transcribe/types'

vi.mock('@/lib/auth-client', () => ({
  authClient: { useSession: () => ({ data: null, isPending: false }) },
}))
vi.mock('@/lib/share/functions', () => ({
  getProjectShare: vi.fn(),
  setProjectShare: vi.fn(),
  getSharedProject: vi.fn(),
}))
vi.mock('@/lib/sync/functions', () => ({ sync: vi.fn() }))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const LINK = 'https://youtu.be/dQw4w9WgXcQ'

const useProject = (source?: ProjectSource) => {
  const project: Project = {
    id: 'p',
    title: 'p',
    pt: createPieceTable('你好世界\n今天天气很好\n再见'),
    doc: defaultDocumentState(),
    ...(source ? { source } : {}),
    lastUpdated: 1,
  }
  useProjectsStore.setState({ projects: [project], activeId: 'p', deleted: {} })
}
const source = () => useProjectsStore.getState().getActiveProject().source

beforeEach(() => {
  useHistoryStore.setState({ past: [], future: [], inactive: {} })
  useKaraokeStore.getState().exit()
})

describe('setYouTubeLink', () => {
  it('links a project with no source, turning karaoke on', () => {
    useProject()
    expect(setYouTubeLink(LINK)).toBe(true)
    expect(source()).toMatchObject({
      kind: 'youtube',
      url: LINK,
      videoId: 'dQw4w9WgXcQ',
      method: 'manual',
    })
    expect(canUseKaraoke(source())).toBe(true)
    expect(canReimportSource(source())).toBe(false)
  })

  it('rejects a link that is not a YouTube video', () => {
    useProject()
    expect(setYouTubeLink('https://example.com/song')).toBe(false)
    expect(source()).toBeUndefined()
  })

  it('keeps timings when the link is removed and when it is changed', () => {
    const segments = [{ startMs: 1000, endMs: 2000, charStart: 0, charEnd: 4 }]
    useProject({
      kind: 'youtube',
      url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
      videoId: 'aaaaaaaaaaa',
      title: 'Old video',
      language: 'zh',
      method: 'captions',
      segments,
      syncOffsetMs: 300,
    })

    setYouTubeLink(null)
    expect(canUseKaraoke(source())).toBe(false)
    expect(source()).toMatchObject({ segments, syncOffsetMs: 300 })
    expect(source()?.url).toBeUndefined()

    setYouTubeLink(LINK)
    expect(source()).toMatchObject({
      videoId: 'dQw4w9WgXcQ',
      method: 'captions',
      segments,
      syncOffsetMs: 300,
    })
    expect(source()?.title).toBeUndefined()

    act(() => useHistoryStore.getState().undo())
    act(() => useHistoryStore.getState().undo())
    expect(source()?.videoId).toBe('aaaaaaaaaaa')
  })
})

describe('timing a song by hand', () => {
  it('Enter times the selected line and moves on to the next', () => {
    useProject()
    setYouTubeLink(LINK)
    useKaraokeStore.getState().enter('p')

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    act(() => root.render(createElement(KaraokeTimingPanel)))
    const press = (ms: number) =>
      act(() => {
        useKaraokeStore.setState({ currentMs: ms })
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        )
      })

    try {
      press(1000)
      press(4000)
      press(9000)
      expect(source()?.segments?.map((s) => [s.charStart, s.startMs])).toEqual([
        [0, 1000],
        [5, 4000],
        [12, 9000],
      ])
      expect(useKaraokeStore.getState().selectedKey).toBe('line-12')
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})
