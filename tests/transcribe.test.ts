// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPieceTable, getText } from '@/lib/piece-table'
import { defaultDocumentState } from '@/lib/stores/document-store'
import { useCursorStore } from '@/lib/stores/cursor-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import {
  cancelTranscriptionJob,
  getTranscriptionJob,
  retryTranscriptionJob,
  startTranscriptionJob,
  streamTranscription,
} from '@/lib/transcribe/client'
import {
  TRANSCRIBE_ERROR_MESSAGES,
  UserFacingTranscribeError,
  formatDisplayImportError,
  toUserFacingTranscribeError,
} from '@/lib/transcribe/errors'
import { reimportProject, retryProjectImport } from '@/lib/transcribe/retry'
import {
  canReimportSource,
  formatSourceContentType,
  formatSourceKind,
  formatSourceMethod,
} from '@/lib/transcribe/source-meta'
import { transcribeYouTubeWithGemini } from '@/lib/transcribe/worker'
import {
  PUNCTUATION_SYSTEM_PROMPT,
  acceptCleanedTranscript,
  assembleTranscript,
  needsPunctuationCleanup,
  parseGeminiSegments,
} from '@/lib/transcribe/format'
import {
  LANGUAGE_REGISTRY,
  MAX_AUDIO_BYTES,
  projectImportJobSchema,
  projectSourceSchema,
  youtubeRequestSchema,
} from '@/lib/transcribe/types'
import type {
  ImportJobSnapshot,
  ProjectImportJob,
  ProjectSource,
} from '@/lib/transcribe/types'
import {
  canonicalYouTubeUrl,
  isAllowedYouTubeAudioUrl,
  isAllowedYouTubeCaptionUrl,
  parseJson3Captions,
  parseTimedTextXml,
  parseYouTubeVideoId,
  selectAudioFormat,
  selectCaptionTrack,
} from '@/lib/transcribe/youtube'

vi.mock('@/lib/sync/functions', () => ({ sync: vi.fn() }))
vi.mock('@/lib/translate/server', () => ({ serverProviders: {} }))
vi.mock('@/env', () => ({ env: { GEMINI_API_KEY: 'test-gemini-key' } }))

describe('parseYouTubeVideoId', () => {
  it('extracts 11-char IDs from supported YouTube URL formats', () => {
    expect(
      parseYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
    ).toBe('dQw4w9WgXcQ')
    expect(
      parseYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?si=abc123&t=42'),
    ).toBe('dQw4w9WgXcQ')
    expect(
      parseYouTubeVideoId('https://www.youtube.com/shorts/AbC_123-xyz'),
    ).toBe('AbC_123-xyz')
    expect(
      parseYouTubeVideoId('https://www.youtube.com/embed/AbC_123-xyz?rel=0'),
    ).toBe('AbC_123-xyz')
    expect(
      parseYouTubeVideoId('https://www.youtube.com/live/AbC_123-xyz'),
    ).toBe('AbC_123-xyz')
    expect(
      parseYouTubeVideoId('https://m.youtube.com/watch?v=dQw4w9WgXcQ'),
    ).toBe('dQw4w9WgXcQ')
    expect(
      parseYouTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'),
    ).toBe('dQw4w9WgXcQ')
    expect(parseYouTubeVideoId('http://youtube.com/watch?v=dQw4w9WgXcQ')).toBe(
      'dQw4w9WgXcQ',
    )
    expect(parseYouTubeVideoId('youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(parseYouTubeVideoId('www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(
      'dQw4w9WgXcQ',
    )
  })

  it('rejects invalid hosts, protocols, paths, and video IDs', () => {
    expect(parseYouTubeVideoId('')).toBeNull()
    expect(parseYouTubeVideoId('not a url')).toBeNull()
    expect(
      parseYouTubeVideoId(
        'javascript:alert(1)//youtube.com/watch?v=dQw4w9WgXcQ',
      ),
    ).toBeNull()
    expect(
      parseYouTubeVideoId('https://evil-youtube.com/watch?v=dQw4w9WgXcQ'),
    ).toBeNull()
    expect(
      parseYouTubeVideoId('https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ'),
    ).toBeNull()
    expect(
      parseYouTubeVideoId('https://www.youtube.com/watch?v=short'),
    ).toBeNull()
    expect(
      parseYouTubeVideoId('https://www.youtube.com/watch?v=toolong123456'),
    ).toBeNull()
    expect(
      parseYouTubeVideoId('https://www.youtube.com/watch?v=bad!char123'),
    ).toBeNull()
    expect(
      parseYouTubeVideoId('https://www.youtube.com/@channelname'),
    ).toBeNull()
    expect(parseYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ/extra')).toBeNull()
  })

  it('builds canonical watch URLs', () => {
    expect(canonicalYouTubeUrl('dQw4w9WgXcQ')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    )
  })
})

describe('YouTube SSRF URL allowlists', () => {
  it('allows only https YouTube timedtext caption URLs', () => {
    expect(
      isAllowedYouTubeCaptionUrl(
        'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=zh-Hans',
      ),
    ).toBe(true)
    expect(
      isAllowedYouTubeCaptionUrl('https://youtube.com/api/timedtext?v=abc'),
    ).toBe(true)

    expect(
      isAllowedYouTubeCaptionUrl('http://www.youtube.com/api/timedtext?v=abc'),
    ).toBe(false)
    expect(
      isAllowedYouTubeCaptionUrl('https://www.youtube.com/watch?v=abc'),
    ).toBe(false)
    expect(
      isAllowedYouTubeCaptionUrl(
        'https://www.youtube.com.evil.com/api/timedtext?v=abc',
      ),
    ).toBe(false)
    expect(
      isAllowedYouTubeCaptionUrl('https://127.0.0.1/api/timedtext?v=abc'),
    ).toBe(false)
    expect(
      isAllowedYouTubeCaptionUrl(
        'https://user:pass@www.youtube.com/api/timedtext?v=abc',
      ),
    ).toBe(false)
    expect(
      isAllowedYouTubeCaptionUrl(
        'https://www.youtube.com:8443/api/timedtext?v=abc',
      ),
    ).toBe(false)
  })

  it('allows only https *.googlevideo.com audio URLs', () => {
    expect(
      isAllowedYouTubeAudioUrl(
        'https://rr1---sn-ab5l6nzy.googlevideo.com/videoplayback?itag=140',
      ),
    ).toBe(true)

    expect(
      isAllowedYouTubeAudioUrl(
        'http://rr1---sn-ab5l6nzy.googlevideo.com/videoplayback?itag=140',
      ),
    ).toBe(false)
    expect(
      isAllowedYouTubeAudioUrl('https://googlevideo.com/videoplayback'),
    ).toBe(false)
    expect(
      isAllowedYouTubeAudioUrl('https://notgooglevideo.com/videoplayback'),
    ).toBe(false)
    expect(
      isAllowedYouTubeAudioUrl(
        'https://rr1.googlevideo.com.attacker.test/videoplayback',
      ),
    ).toBe(false)
    expect(
      isAllowedYouTubeAudioUrl('https://169.254.169.254/latest/meta-data/'),
    ).toBe(false)
    expect(
      isAllowedYouTubeAudioUrl(
        'https://rr1.googlevideo.com:8080/videoplayback',
      ),
    ).toBe(false)
  })
})

describe('selectCaptionTrack', () => {
  const mkTrack = (languageCode: string, kind?: string) => ({
    languageCode,
    kind,
    baseUrl: `https://www.youtube.com/api/timedtext?lang=${languageCode}`,
  })

  it('prefers manual captions over auto-generated ASR tracks', () => {
    const tracks = [
      mkTrack('zh-Hans', 'asr'),
      mkTrack('zh-Hant'),
      mkTrack('en'),
    ]
    const selected = selectCaptionTrack(tracks, 'zh')
    expect(selected?.languageCode).toBe('zh-Hant')
    expect(selected?.kind).toBeUndefined()
  })

  it('orders Chinese variants by LANGUAGE_REGISTRY priority', () => {
    const tracks = [
      mkTrack('zh-TW'),
      mkTrack('zh-Hant'),
      mkTrack('zh'),
      mkTrack('zh-CN'),
      mkTrack('zh-Hans'),
    ]
    expect(selectCaptionTrack(tracks, 'zh')?.languageCode).toBe('zh-Hans')
    expect(selectCaptionTrack(tracks.slice(0, 4), 'zh')?.languageCode).toBe(
      'zh-CN',
    )
    expect(selectCaptionTrack(tracks.slice(0, 3), 'zh')?.languageCode).toBe(
      'zh',
    )
    expect(selectCaptionTrack(tracks.slice(0, 2), 'zh')?.languageCode).toBe(
      'zh-Hant',
    )
  })

  it('matches subtags accurately without zh shadowing zh-Hant', () => {
    const tracks = [mkTrack('zh-Hant-TW'), mkTrack('zh')]
    expect(selectCaptionTrack(tracks, 'zh')?.languageCode).toBe('zh')

    const hansSubtag = [mkTrack('zh-Hant'), mkTrack('zh-Hans-CN')]
    expect(selectCaptionTrack(hansSubtag, 'zh')?.languageCode).toBe(
      'zh-Hans-CN',
    )
  })

  it('returns null when no track matches the requested language', () => {
    const tracks = [mkTrack('en'), mkTrack('ja'), mkTrack('ko', 'asr')]
    expect(selectCaptionTrack(tracks, 'zh')).toBeNull()
    expect(selectCaptionTrack(tracks, 'ja')?.languageCode).toBe('ja')
    expect(selectCaptionTrack(tracks, 'ko')?.languageCode).toBe('ko')
  })
})

describe('parseJson3Captions and parseTimedTextXml', () => {
  it('parses json3 captions and drops empty or pure sound-cue events', () => {
    const raw = JSON.stringify({
      events: [
        { tStartMs: 0, dDurationMs: 1200, segs: [{ utf8: '[音乐]' }] },
        { tStartMs: 1200, dDurationMs: 800, segs: [{ utf8: '  \n  ' }] },
        {
          tStartMs: 2000,
          dDurationMs: 2500,
          segs: [{ utf8: '大家好' }, { utf8: '\n欢迎来到北京' }],
        },
        { tStartMs: 5000, dDurationMs: 1000, segs: [{ utf8: '[Music]' }] },
        { tStartMs: 6000, dDurationMs: 1800, segs: [{ utf8: '今天天气很好' }] },
      ],
    })

    expect(parseJson3Captions(raw)).toEqual([
      { startMs: 2000, endMs: 4500, text: '大家好 欢迎来到北京' },
      { startMs: 6000, endMs: 7800, text: '今天天气很好' },
    ])
  })

  it('parses format 3 timedtext XML with nested <s> tags and entities', () => {
    const xml = `
      <timedtext format="3">
        <body>
          <p t="500" d="1000">[掌声]</p>
          <p t="1500" d="2400"><s>你好</s><s> &amp; </s><s>&quot;世界&quot;</s></p>
          <p t="4000" d="1600">It&#39;s &lt;good&gt; &#x4E2D;&#25991;</p>
        </body>
      </timedtext>
    `
    expect(parseTimedTextXml(xml)).toEqual([
      { startMs: 1500, endMs: 3900, text: '你好 & "世界"' },
      { startMs: 4000, endMs: 5600, text: "It's <good> 中文" },
    ])
  })

  it('parses legacy <text start="..." dur="..."> timedtext XML', () => {
    const xml = `
      <transcript>
        <text start="1.25" dur="2.5">第一句&amp;测试</text>
        <text start="4.0" dur="1.5">（音乐）</text>
        <text start="6.5" dur="1.2">第二句</text>
      </transcript>
    `
    expect(parseTimedTextXml(xml)).toEqual([
      { startMs: 1250, endMs: 3750, text: '第一句&测试' },
      { startMs: 6500, endMs: 7700, text: '第二句' },
    ])
  })
})

describe('selectAudioFormat', () => {
  const audioUrl = (itag: number) =>
    `https://rr1---sn-test.googlevideo.com/videoplayback?itag=${itag}`

  it('prefers audio/mp4 over audio/webm and selects compact bitrate >= 40kbps', () => {
    const selected = selectAudioFormat(
      [
        {
          itag: 251,
          url: audioUrl(251),
          mimeType: 'audio/webm; codecs="opus"',
          bitrate: 130_000,
          contentLength: '3000000',
        },
        {
          itag: 140,
          url: audioUrl(140),
          mimeType: 'audio/mp4; codecs="mp4a.40.2"',
          bitrate: 128_000,
          contentLength: '4000000',
        },
        {
          itag: 139,
          url: audioUrl(139),
          mimeType: 'audio/mp4; codecs="mp4a.40.5"',
          bitrate: 48_000,
          contentLength: '1500000',
        },
      ],
      MAX_AUDIO_BYTES,
    )
    expect(selected?.itag).toBe(139)
  })

  it('excludes oversized formats, signatureCipher formats, video formats, and disallowed hosts', () => {
    const selected = selectAudioFormat(
      [
        {
          itag: 139,
          url: audioUrl(139),
          signatureCipher: 's=encrypted',
          mimeType: 'audio/mp4',
          bitrate: 48_000,
        },
        {
          itag: 140,
          url: audioUrl(140),
          mimeType: 'audio/mp4',
          bitrate: 128_000,
          contentLength: String(MAX_AUDIO_BYTES + 1),
        },
        {
          itag: 18,
          url: audioUrl(18),
          mimeType: 'video/mp4',
          bitrate: 500_000,
        },
        {
          itag: 999,
          url: 'https://evil.example.com/audio.mp4',
          mimeType: 'audio/mp4',
          bitrate: 64_000,
        },
        {
          itag: 250,
          url: audioUrl(250),
          mimeType: 'audio/webm; codecs="opus"',
          bitrate: 70_000,
          contentLength: '2000000',
        },
      ],
      MAX_AUDIO_BYTES,
    )
    expect(selected?.itag).toBe(250)
  })

  it('returns null when no format fits constraints', () => {
    expect(
      selectAudioFormat(
        [
          {
            itag: 140,
            url: audioUrl(140),
            mimeType: 'audio/mp4',
            contentLength: String(MAX_AUDIO_BYTES + 100),
          },
        ],
        MAX_AUDIO_BYTES,
      ),
    ).toBeNull()
  })
})

describe('assembleTranscript', () => {
  it('joins Chinese segments without stray spaces and keeps exact char offsets', () => {
    const raw = [
      { startMs: 0, endMs: 1000, text: '你 好\u200b世界' },
      { startMs: 1200, endMs: 2200, text: '欢迎来到 AI' },
      { startMs: 2400, endMs: 3200, text: 'world 时代' },
    ]
    const assembled = assembleTranscript(raw, 'zh')

    expect(assembled.text).toBe('你好世界欢迎来到 AI world 时代')
    expect(assembled.segments).toHaveLength(3)
    for (const seg of assembled.segments) {
      expect(seg.charEnd).toBeGreaterThan(seg.charStart)
    }
    expect(
      assembled.text.slice(
        assembled.segments[0].charStart,
        assembled.segments[0].charEnd,
      ),
    ).toBe('你好世界')
    expect(
      assembled.text.slice(
        assembled.segments[1].charStart,
        assembled.segments[1].charEnd,
      ),
    ).toBe('欢迎来到 AI')
    expect(
      assembled.text.slice(
        assembled.segments[2].charStart,
        assembled.segments[2].charEnd,
      ),
    ).toBe('world 时代')
  })

  it('starts a new paragraph on silence gaps >= 1500ms', () => {
    const assembled = assembleTranscript(
      [
        { startMs: 0, endMs: 1000, text: '第一段内容。' },
        { startMs: 2500, endMs: 3500, text: '第二段开始。' },
      ],
      'zh',
    )
    expect(assembled.text).toBe('第一段内容。\n第二段开始。')
    expect(
      assembled.text.slice(
        assembled.segments[1].charStart,
        assembled.segments[1].charEnd,
      ),
    ).toBe('第二段开始。')
  })

  it('starts a new paragraph after >= 120 chars ending with sentence punctuation', () => {
    const longSentence =
      '今天我们学习中文阅读理解的方法并且练习发音和词汇'.repeat(6) + '。'
    expect(longSentence.length).toBeGreaterThanOrEqual(120)

    const assembled = assembleTranscript(
      [
        { startMs: 0, endMs: 5000, text: longSentence },
        { startMs: 5100, endMs: 6000, text: '下一段继续。' },
      ],
      'zh',
    )
    expect(assembled.text).toBe(`${longSentence}\n下一段继续。`)
    expect(
      assembled.text.slice(
        assembled.segments[0].charStart,
        assembled.segments[0].charEnd,
      ),
    ).toBe(longSentence)
    expect(
      assembled.text.slice(
        assembled.segments[1].charStart,
        assembled.segments[1].charEnd,
      ),
    ).toBe('下一段继续。')
  })

  it('formats lyrics one line per phrase with blank lines on stanza pauses and internal sentence ends', () => {
    const assembled = assembleTranscript(
      [
        {
          startMs: 0,
          endMs: 3200,
          text: '我從海上渡過萬重浪，借鹿耳門潮勢入台江。',
        },
        {
          startMs: 3500,
          endMs: 6800,
          text: '若我等不到天明，誰替東都守住孤城？澎湖一路只剩潮聲。',
        },
        {
          startMs: 11000,
          endMs: 14500,
          text: '金門的月照著戰船，父親的降書擱在案前。',
        },
      ],
      'zh',
      'lyrics',
    )

    expect(assembled.text).toBe(
      [
        '我從海上渡過萬重浪，借鹿耳門潮勢入台江。',
        '若我等不到天明，誰替東都守住孤城？',
        '澎湖一路只剩潮聲。',
        '',
        '金門的月照著戰船，父親的降書擱在案前。',
      ].join('\n'),
    )
    expect(
      assembled.text.slice(
        assembled.segments[0].charStart,
        assembled.segments[0].charEnd,
      ),
    ).toBe('我從海上渡過萬重浪，借鹿耳門潮勢入台江。')
    expect(
      assembled.text.slice(
        assembled.segments[1].charStart,
        assembled.segments[1].charEnd,
      ),
    ).toBe('若我等不到天明，誰替東都守住孤城？\n澎湖一路只剩潮聲。')
    expect(
      assembled.text.slice(
        assembled.segments[2].charStart,
        assembled.segments[2].charEnd,
      ),
    ).toBe('金門的月照著戰船，父親的降書擱在案前。')
  })

  it('extracts contentType from structured Gemini JSON', () => {
    const parsed = parseGeminiSegments(
      JSON.stringify({
        contentType: 'lyrics',
        segments: [{ startSec: 1.2, endSec: 4.5, text: '我從海上渡過萬重浪' }],
      }),
    )
    expect(parsed.contentType).toBe('lyrics')
    expect(parsed.segments).toEqual([
      { startMs: 1200, endMs: 4500, text: '我從海上渡過萬重浪' },
    ])
  })

  it('joins Korean segments with spaces per LANGUAGE_REGISTRY', () => {
    expect(LANGUAGE_REGISTRY.ko.joinWithSpace).toBe(true)
    const assembled = assembleTranscript(
      [
        { startMs: 0, endMs: 1000, text: '안녕하세요' },
        { startMs: 1100, endMs: 2000, text: '반갑습니다' },
      ],
      'ko',
    )
    expect(assembled.text).toBe('안녕하세요 반갑습니다')
    expect(
      assembled.text.slice(
        assembled.segments[1].charStart,
        assembled.segments[1].charEnd,
      ),
    ).toBe('반갑습니다')
  })
})

describe('punctuation cleanup helpers', () => {
  it('flags unpunctuated long Chinese transcripts and skips short or punctuated ones', () => {
    const unpunctuated =
      '大家好今天我们来聊一聊学习中文的方法其实每天坚持听写和朗读非常有帮助'
    const punctuated =
      '大家好，今天我们来聊一聊学习中文的方法。其实，每天坚持听写和朗读非常有帮助！'

    expect(needsPunctuationCleanup('太短了', 'zh')).toBe(false)
    expect(needsPunctuationCleanup(unpunctuated, 'zh')).toBe(true)
    expect(needsPunctuationCleanup(punctuated, 'zh')).toBe(false)
  })

  it('accepts punctuation and paragraph edits while rejecting truncations or rewrites', () => {
    const original =
      '大家好今天我们来聊一聊学习中文的方法其实每天坚持听写和朗读非常有帮助'
    const punctuationOnly =
      '大家好，今天我们来聊一聊学习中文的方法。\n其实，每天坚持听写和朗读非常有帮助！'
    const truncated = '大家好，今天我们来聊一聊学习中文的方法。'
    const rewritten =
      '各位朋友下午好，这次节目分享一些完全不同的外语训练技巧以及笔记经验总结。'
    const withCommentary = `以下是标点后的文本：\n${punctuationOnly}`

    expect(acceptCleanedTranscript(original, punctuationOnly)).toBe(
      punctuationOnly,
    )
    expect(
      acceptCleanedTranscript(
        original,
        '大家好，今天我们来聊一聊学习中文的方法。  \n\n其实，每天坚持听写和朗读非常有帮助！',
      ),
    ).toBe(punctuationOnly)
    expect(acceptCleanedTranscript(original, truncated)).toBeNull()
    expect(acceptCleanedTranscript(original, rewritten)).toBeNull()
    expect(acceptCleanedTranscript(original, withCommentary)).toBeNull()
    expect(acceptCleanedTranscript(original, '   ')).toBeNull()
    expect(PUNCTUATION_SYSTEM_PROMPT('zh')).toContain('Chinese')
  })
})

describe('parseGeminiSegments', () => {
  it('parses structured JSON objects and converts seconds to integer ms', () => {
    const raw = JSON.stringify({
      segments: [
        { startSec: 0.25, endSec: 2.754, text: '大家好！' },
        { startSec: 3.1, endSec: 2.5, text: '欢迎来到这里。' },
        { startSec: -1, endSec: 4, text: '负数应跳过' },
        { startSec: 5, endSec: 6, text: '   ' },
      ],
    })

    expect(parseGeminiSegments(raw)).toEqual({
      segments: [
        { startMs: 250, endMs: 2754, text: '大家好！' },
        { startMs: 3100, endMs: 3100, text: '欢迎来到这里。' },
      ],
    })
  })

  it('tolerates fenced JSON blocks and bare arrays with start/end aliases', () => {
    const fenced = [
      '```json',
      JSON.stringify({
        segments: [{ startSec: 1.2, endSec: 3.4, text: '第一句。' }],
      }),
      '```',
    ].join('\n')
    expect(parseGeminiSegments(fenced)).toEqual({
      segments: [{ startMs: 1200, endMs: 3400, text: '第一句。' }],
    })

    const bareArray = JSON.stringify([
      { start: 0, end: 1.5, text: '你好' },
      { start: 2, text: '世界' },
    ])
    expect(parseGeminiSegments(bareArray)).toEqual({
      segments: [
        { startMs: 0, endMs: 1500, text: '你好' },
        { startMs: 2000, endMs: 2000, text: '世界' },
      ],
    })
  })

  it('falls back cleanly to plainText for invalid or non-segment output', () => {
    expect(parseGeminiSegments('  大家好，这是纯文本转录。  ')).toEqual({
      plainText: '大家好，这是纯文本转录。',
    })
    expect(parseGeminiSegments('{"segments": []}')).toEqual({
      plainText: '{"segments": []}',
    })
    expect(parseGeminiSegments('   ')).toEqual({ plainText: '' })
  })
})

describe('schemas and store integration', () => {
  const sampleSource: ProjectSource = {
    kind: 'youtube',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    videoId: 'dQw4w9WgXcQ',
    title: '中文播客第一集',
    language: 'zh',
    method: 'captions',
    provider: 'youtube-captions',
    segments: [
      { startMs: 0, endMs: 1800, charStart: 0, charEnd: 5 },
      { startMs: 2000, endMs: 4000, charStart: 5, charEnd: 11 },
    ],
  }

  beforeEach(() => {
    useHistoryStore.setState({ past: [], future: [], inactive: {} })
    useProjectsStore.setState({
      projectCount: 0,
      projects: [],
      activeId: '',
      deleted: {},
    })
  })

  it('validates youtube requests and project sources via zod', () => {
    expect(
      youtubeRequestSchema.parse({
        url: ' https://youtu.be/dQw4w9WgXcQ ',
      }),
    ).toEqual({
      url: 'https://youtu.be/dQw4w9WgXcQ',
      language: 'zh',
      mode: 'auto',
      cleanPunctuation: true,
    })

    expect(projectSourceSchema.safeParse(sampleSource).success).toBe(true)
    expect(
      youtubeRequestSchema.safeParse({
        url: 'https://youtu.be/dQw4w9WgXcQ',
        language: 'ja',
      }).success,
    ).toBe(false)
  })

  it('preserves zero-arg addProject behavior and supports initial title, text, and source', () => {
    const blank = useProjectsStore.getState().addProject()
    expect(blank.title).toBe('Untitled #1')
    expect(getText(blank.pt)).toBe('')
    expect(blank.source).toBeUndefined()

    const imported = useProjectsStore.getState().addProject({
      title: '中文播客第一集',
      text: '大家好欢迎来到这里！',
      source: sampleSource,
    })
    expect(imported.title).toBe('中文播客第一集')
    expect(getText(imported.pt)).toBe('大家好欢迎来到这里！')
    expect(imported.source).toEqual(sampleSource)
    expect(useProjectsStore.getState().activeId).toBe(imported.id)
  })

  it('clones source on duplicateProject and preserves source on applySynced', () => {
    const imported = useProjectsStore.getState().addProject({
      title: '中文播客第一集',
      text: '大家好欢迎来到这里！',
      source: sampleSource,
    })

    const copy = useProjectsStore.getState().duplicateProject(imported.id)
    expect(copy?.source).toEqual(sampleSource)
    expect(copy?.source).not.toBe(imported.source)

    useProjectsStore.getState().applySynced([
      {
        id: 'remote-yt-1',
        updatedAt: 5000,
        deleted: false,
        data: {
          title: '远端转录',
          text: '这是同步下来的内容。',
          doc: defaultDocumentState(),
          source: sampleSource,
        },
      },
    ])

    const synced = useProjectsStore
      .getState()
      .projects.find((p) => p.id === 'remote-yt-1')
    expect(synced?.title).toBe('远端转录')
    expect(synced?.source).toEqual(sampleSource)
  })

  it('validates projectImportJobSchema and handles background import project lifecycle', () => {
    const sampleJob: ProjectImportJob = {
      jobId: '11111111-2222-3333-4444-555555555555',
      status: 'running',
      stage: 'transcribing',
      stageDetail: 'Transcribing YouTube video with Gemini',
      kind: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      language: 'zh',
    }

    expect(projectImportJobSchema.safeParse(sampleJob).success).toBe(true)
    expect(
      projectImportJobSchema.safeParse({ ...sampleJob, status: 'done' })
        .success,
    ).toBe(false)
    expect(
      projectImportJobSchema.safeParse({ ...sampleJob, jobId: '' }).success,
    ).toBe(false)

    const existing = useProjectsStore.getState().addProject({
      title: 'Current doc',
      text: '正在编辑',
    })
    expect(useProjectsStore.getState().activeId).toBe(existing.id)

    const placeholder = useProjectsStore.getState().addProject(
      {
        title: 'YouTube Transcript',
        text: '',
        importJob: sampleJob,
      },
      { activate: false },
    )
    expect(useProjectsStore.getState().activeId).toBe(existing.id)
    expect(placeholder.importJob).toEqual(sampleJob)

    const copy = useProjectsStore.getState().duplicateProject(placeholder.id)
    expect(copy?.importJob).toBeUndefined()

    useProjectsStore.getState().setActiveProject(placeholder.id)
    useCursorStore.setState({ index: 3 })
    useProjectsStore.getState().updateProject(placeholder.id, {
      title: '中文播客第一集',
      pt: createPieceTable('大家好，欢迎来到这里！'),
      source: sampleSource,
      importJob: undefined,
    })

    const finished = useProjectsStore
      .getState()
      .projects.find((p) => p.id === placeholder.id)
    expect(finished?.title).toBe('中文播客第一集')
    expect(getText(finished!.pt)).toBe('大家好，欢迎来到这里！')
    expect(finished?.source).toEqual(sampleSource)
    expect(finished?.importJob).toBeUndefined()
    expect(useCursorStore.getState().index).toBe(0)

    useProjectsStore.getState().applySynced([
      {
        id: 'remote-pending-1',
        updatedAt: 9000,
        deleted: false,
        data: {
          title: '后台转录中',
          text: '',
          doc: defaultDocumentState(),
          importJob: sampleJob,
        },
      },
    ])
    const syncedPending = useProjectsStore
      .getState()
      .projects.find((p) => p.id === 'remote-pending-1')
    expect(syncedPending?.importJob).toEqual(sampleJob)

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'cancelled' }), { status: 200 }),
      )
    useProjectsStore.getState().deleteProject('remote-pending-1')
    expect(fetchSpy).toHaveBeenCalledWith(
      `/api/transcribe/jobs/${sampleJob.jobId}`,
      { method: 'DELETE' },
    )
    fetchSpy.mockRestore()
  })
})

describe('streamTranscription client', () => {
  it('parses chunked NDJSON stage and result events across chunk boundaries', async () => {
    const encoder = new TextEncoder()
    const payload =
      [
        JSON.stringify({
          type: 'stage',
          stage: 'fetching',
          detail: 'Fetching YouTube video details',
        }),
        JSON.stringify({
          type: 'stage',
          stage: 'formatting',
          detail: 'Formatting transcript',
        }),
        JSON.stringify({
          type: 'result',
          result: {
            title: '测试视频',
            text: '你好世界。',
            language: 'zh',
            method: 'captions',
            provider: 'youtube-captions',
            source: {
              kind: 'youtube',
              url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
              videoId: 'dQw4w9WgXcQ',
              title: '测试视频',
              language: 'zh',
              method: 'captions',
              provider: 'youtube-captions',
            },
          },
        }),
      ].join('\n') + '\n'

    // Split right through the middle of JSON lines to verify buffering
    const part1 = encoder.encode(payload.slice(0, 35))
    const part2 = encoder.encode(payload.slice(35, 110))
    const part3 = encoder.encode(payload.slice(110))

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(part1)
        controller.enqueue(part2)
        controller.enqueue(part3)
        controller.close()
      },
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson' },
      }),
    )

    const stages: Array<string> = []
    const result = await streamTranscription(
      { kind: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ' },
      {
        onStage: (stage, detail) => stages.push(`${stage}:${detail}`),
      },
    )

    expect(stages).toEqual([
      'fetching:Fetching YouTube video details',
      'formatting:Formatting transcript',
    ])
    expect(result.title).toBe('测试视频')
    expect(result.text).toBe('你好世界。')
    fetchSpy.mockRestore()
  })

  it('throws server JSON error messages on non-2xx responses', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Enter a valid YouTube link' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    await expect(
      streamTranscription({ kind: 'youtube', url: 'https://example.com' }),
    ).rejects.toThrow('Enter a valid YouTube link')

    fetchSpy.mockRestore()
  })
})

describe('background transcription job client helpers', () => {
  const sampleSnapshot: ImportJobSnapshot = {
    jobId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    status: 'queued',
    stage: 'fetching',
    stageDetail: 'Queued YouTube import',
    title: '中文测试',
    kind: 'youtube',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    language: 'zh',
    updatedAt: 1700000000000,
  }

  it('starts, polls, handles 404, and cancels background transcription jobs', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify(sampleSnapshot), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...sampleSnapshot, status: 'running' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ...sampleSnapshot, status: 'cancelled' }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      )

    const started = await startTranscriptionJob({
      kind: 'youtube',
      url: 'https://youtu.be/dQw4w9WgXcQ',
    })
    expect(started).toEqual(sampleSnapshot)
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      '/api/transcribe/jobs',
      expect.objectContaining({ method: 'POST' }),
    )

    const polled = await getTranscriptionJob(sampleSnapshot.jobId)
    expect(polled?.status).toBe('running')

    const missing = await getTranscriptionJob(sampleSnapshot.jobId)
    expect(missing).toBeNull()

    await cancelTranscriptionJob(sampleSnapshot.jobId)
    expect(fetchSpy).toHaveBeenNthCalledWith(
      4,
      `/api/transcribe/jobs/${sampleSnapshot.jobId}`,
      { method: 'DELETE' },
    )

    fetchSpy.mockRestore()
  })

  it('surfaces JSON error messages when starting a job fails', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Audio file exceeds 24 MB' }), {
        status: 413,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    await expect(
      startTranscriptionJob({
        kind: 'youtube',
        url: 'https://youtu.be/dQw4w9WgXcQ',
      }),
    ).rejects.toThrow('Audio file exceeds 24 MB')

    fetchSpy.mockRestore()
  })

  it('retries a job via POST /retry and returns null on 404', async () => {
    const retriedSnapshot: ImportJobSnapshot = {
      ...sampleSnapshot,
      status: 'queued',
      stage: 'fetching',
      stageDetail: 'Retrying YouTube import',
    }
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify(retriedSnapshot), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Transcription job not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      )

    const retried = await retryTranscriptionJob(sampleSnapshot.jobId)
    expect(retried).toEqual(retriedSnapshot)
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      `/api/transcribe/jobs/${sampleSnapshot.jobId}/retry`,
      expect.objectContaining({ method: 'POST' }),
    )

    const expired = await retryTranscriptionJob(sampleSnapshot.jobId)
    expect(expired).toBeNull()

    fetchSpy.mockRestore()
  })
})

describe('transcribe error sanitization', () => {
  it('maps upstream provider errors to clean user-facing sentences without raw JSON or model names', () => {
    const raw503 =
      'Gemini transcription failed: gemini-3.8-flash (503): { "error": { "code": 503, "message": "This model is currently experiencing high demand.", "status": "UNAVAILABLE" } }'
    const msg503 = toUserFacingTranscribeError(new Error(raw503))
    expect(msg503).toBe(TRANSCRIBE_ERROR_MESSAGES.busy)
    expect(msg503).not.toMatch(/gemini|503|\{/i)

    expect(
      toUserFacingTranscribeError(
        new Error(
          'OpenAI Whisper failed (429): {"error":{"type":"rate_limit_error"}}',
        ),
      ),
    ).toBe(TRANSCRIBE_ERROR_MESSAGES.rateLimit)

    expect(
      toUserFacingTranscribeError(
        new Error(
          'Gemini transcription failed: gemini-3.8-flash (401): bad key',
        ),
      ),
    ).toBe(TRANSCRIBE_ERROR_MESSAGES.unavailable)

    expect(
      toUserFacingTranscribeError(
        new Error('OpenAI Whisper failed (403): forbidden'),
      ),
    ).toBe(TRANSCRIBE_ERROR_MESSAGES.unavailable)

    expect(
      toUserFacingTranscribeError(new Error('Audio exceeds the 24 MB limit.')),
    ).toBe(TRANSCRIBE_ERROR_MESSAGES.tooLarge)

    expect(
      toUserFacingTranscribeError(
        new Error(
          'This YouTube video is unavailable (Private video). You can upload an audio file directly instead.',
        ),
      ),
    ).toBe(TRANSCRIBE_ERROR_MESSAGES.videoAccess)

    expect(
      toUserFacingTranscribeError(new DOMException('Aborted', 'AbortError')),
    ).toBe(TRANSCRIBE_ERROR_MESSAGES.timeout)

    const captionMsg =
      'No Chinese captions were found for this video. Try "Auto" or "Transcribe audio" instead.'
    expect(toUserFacingTranscribeError(new Error(captionMsg))).toBe(captionMsg)

    const userFacing = new UserFacingTranscribeError(
      'Uploaded audio expired. Please import the file again.',
    )
    expect(toUserFacingTranscribeError(userFacing)).toBe(userFacing.message)

    const unknownRaw =
      'Gemini transcription failed: gemini-3.8-flash (400): { "error": { "message": "internal" } }'
    expect(toUserFacingTranscribeError(new Error(unknownRaw))).toBe(
      TRANSCRIBE_ERROR_MESSAGES.generic,
    )
  })

  it('sanitizes persisted errors idempotently in formatDisplayImportError', () => {
    const rawPersisted =
      'Gemini transcription failed: gemini-3.8-flash (503): { "error": { "code": 503, "status": "UNAVAILABLE" } }'
    expect(formatDisplayImportError(rawPersisted)).toBe(
      TRANSCRIBE_ERROR_MESSAGES.busy,
    )

    for (const canonical of Object.values(TRANSCRIBE_ERROR_MESSAGES)) {
      expect(formatDisplayImportError(canonical)).toBe(canonical)
    }

    expect(formatDisplayImportError('Import was cancelled.')).toBe(
      'Import was cancelled.',
    )
    expect(
      formatDisplayImportError(
        'Uploaded audio expired. Please import the file again.',
      ),
    ).toBe('Uploaded audio expired. Please import the file again.')
    expect(formatDisplayImportError(undefined)).toBe(
      TRANSCRIBE_ERROR_MESSAGES.generic,
    )
  })
})

describe('retryProjectImport', () => {
  beforeEach(() => {
    useHistoryStore.setState({ past: [], future: [], inactive: {} })
    useProjectsStore.setState({
      projectCount: 0,
      projects: [],
      activeId: '',
      deleted: {},
    })
  })

  it('reuses the Durable Object retry endpoint and updates the project in place', async () => {
    const project = useProjectsStore.getState().addProject({
      title: '测试播客',
      text: '',
      importJob: {
        jobId: '11111111-2222-3333-4444-555555555555',
        status: 'failed',
        error: TRANSCRIBE_ERROR_MESSAGES.busy,
        kind: 'youtube',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        language: 'zh',
        mode: 'audio',
        cleanPunctuation: false,
      },
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jobId: '11111111-2222-3333-4444-555555555555',
          status: 'queued',
          stage: 'fetching',
          stageDetail: 'Retrying YouTube import',
          title: '测试播客',
          kind: 'youtube',
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          language: 'zh',
          updatedAt: 1700000001000,
        } satisfies ImportJobSnapshot),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    await retryProjectImport(project)

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/transcribe/jobs/11111111-2222-3333-4444-555555555555/retry',
      expect.objectContaining({ method: 'POST' }),
    )
    const projects = useProjectsStore.getState().projects
    expect(projects).toHaveLength(1)
    expect(projects[0].id).toBe(project.id)
    expect(projects[0].importJob).toEqual({
      jobId: '11111111-2222-3333-4444-555555555555',
      status: 'queued',
      stage: 'fetching',
      stageDetail: 'Retrying YouTube import',
      kind: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      language: 'zh',
      mode: 'audio',
      cleanPunctuation: false,
    })

    fetchSpy.mockRestore()
  })

  it('starts a fresh YouTube job when the original DO job has expired without duplicating the project', async () => {
    const project = useProjectsStore.getState().addProject({
      title: '过期视频',
      text: '',
      importJob: {
        jobId: '11111111-2222-3333-4444-555555555555',
        status: 'failed',
        error: TRANSCRIBE_ERROR_MESSAGES.busy,
        kind: 'youtube',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        language: 'zh',
        mode: 'captions',
        cleanPunctuation: false,
      },
    })

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Transcription job not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            jobId: '99999999-8888-7777-6666-555555555555',
            status: 'queued',
            stage: 'fetching',
            stageDetail: 'Queued YouTube import',
            title: '过期视频',
            kind: 'youtube',
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            language: 'zh',
            updatedAt: 1700000002000,
          } satisfies ImportJobSnapshot),
          { status: 202, headers: { 'Content-Type': 'application/json' } },
        ),
      )

    await retryProjectImport(project)

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      '/api/transcribe/jobs',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          language: 'zh',
          mode: 'captions',
          cleanPunctuation: false,
        }),
      }),
    )

    const projects = useProjectsStore.getState().projects
    expect(projects).toHaveLength(1)
    expect(projects[0].id).toBe(project.id)
    expect(projects[0].importJob?.jobId).toBe(
      '99999999-8888-7777-6666-555555555555',
    )
    expect(projects[0].importJob?.status).toBe('queued')
    expect(projects[0].importJob?.error).toBeUndefined()

    fetchSpy.mockRestore()
  })

  it('throws a clear message when an expired audio job cannot be retried', async () => {
    const project = useProjectsStore.getState().addProject({
      title: '录音',
      text: '',
      importJob: {
        jobId: '22222222-2222-3333-4444-555555555555',
        status: 'failed',
        error: TRANSCRIBE_ERROR_MESSAGES.generic,
        kind: 'audio',
        language: 'zh',
      },
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Transcription job not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    await expect(retryProjectImport(project)).rejects.toThrow(
      'Uploaded audio expired. Please import the file again.',
    )

    fetchSpy.mockRestore()
  })
})

describe('source metadata display helpers', () => {
  it('formats source kind, method/provider, content type, and re-import eligibility', () => {
    expect(formatSourceKind('youtube')).toBe('YouTube')
    expect(formatSourceKind('audio')).toBe('Audio file')

    expect(formatSourceMethod('captions')).toBe('YouTube captions')
    expect(formatSourceMethod('captions', 'youtube-captions')).toBe(
      'YouTube captions',
    )
    expect(formatSourceMethod('gemini')).toBe('Gemini (audio + video)')
    expect(formatSourceMethod('gemini', 'gemini-3.8-flash')).toBe(
      'Gemini (audio + video)',
    )
    expect(formatSourceMethod('asr', 'openai-whisper')).toBe('Whisper (OpenAI)')
    expect(formatSourceMethod('asr', 'workers-ai-whisper')).toBe(
      'Whisper (Workers AI)',
    )
    expect(formatSourceMethod('asr')).toBe('Whisper')
    expect(formatSourceMethod('asr', 'custom-asr')).toBe('Whisper')

    expect(formatSourceContentType('lyrics')).toBe('Lyrics')
    expect(formatSourceContentType('speech')).toBe('Speech')
    expect(formatSourceContentType(undefined)).toBeNull()

    expect(
      canReimportSource({
        kind: 'youtube',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        language: 'zh',
        method: 'gemini',
      }),
    ).toBe(true)
    expect(
      canReimportSource({
        kind: 'youtube',
        language: 'zh',
        method: 'captions',
      }),
    ).toBe(false)
    expect(
      canReimportSource({
        kind: 'youtube',
        url: '   ',
        language: 'zh',
        method: 'captions',
      }),
    ).toBe(false)
    expect(
      canReimportSource({
        kind: 'audio',
        url: 'https://example.com/audio.mp3',
        language: 'zh',
        method: 'asr',
      }),
    ).toBe(false)
    expect(canReimportSource(undefined)).toBe(false)
  })
})

describe('reimportProject', () => {
  beforeEach(() => {
    useHistoryStore.setState({ past: [], future: [], inactive: {} })
    useProjectsStore.setState({
      projectCount: 0,
      projects: [],
      activeId: '',
      deleted: {},
    })
  })

  it('starts a new YouTube job in place while preserving id, tags, archived, and doc settings', async () => {
    const project = useProjectsStore.getState().addProject({
      title: '鹿耳門',
      text: '舊的歌詞內容',
      tags: ['Songs', 'Taiwan'],
      archived: true,
      source: {
        kind: 'youtube',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        videoId: 'dQw4w9WgXcQ',
        language: 'zh',
        method: 'gemini',
        contentType: 'lyrics',
        provider: 'gemini-3.8-flash',
      },
    })
    const customDoc = {
      ...defaultDocumentState(),
      fontSize: 16,
      columns: 12,
      script: 'traditional' as const,
    }
    useProjectsStore.getState().setActiveProjectAttribute({ doc: customDoc })
    const currentProject = useProjectsStore
      .getState()
      .projects.find((p) => p.id === project.id)!

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jobId: '77777777-8888-9999-aaaa-bbbbbbbbbbbb',
          status: 'running',
          stage: 'transcribing',
          stageDetail: 'Transcribing YouTube video with Gemini',
          title: '鹿耳門',
          kind: 'youtube',
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          language: 'zh',
          updatedAt: 1700000003000,
        } satisfies ImportJobSnapshot),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    try {
      await reimportProject(currentProject)

      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/transcribe/jobs',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            language: 'zh',
            mode: 'auto',
            cleanPunctuation: true,
          }),
        }),
      )

      const projects = useProjectsStore.getState().projects
      expect(projects).toHaveLength(1)
      expect(projects[0].id).toBe(project.id)
      expect(projects[0].tags).toEqual(['Songs', 'Taiwan'])
      expect(projects[0].archived).toBe(true)
      expect(projects[0].doc).toEqual(customDoc)
      expect(projects[0].importJob).toEqual({
        jobId: '77777777-8888-9999-aaaa-bbbbbbbbbbbb',
        status: 'running',
        stage: 'transcribing',
        stageDetail: 'Transcribing YouTube video with Gemini',
        kind: 'youtube',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        language: 'zh',
        mode: 'auto',
        cleanPunctuation: true,
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('rejects audio, missing-url, and manual projects with UserFacingTranscribeError', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const audioProject = useProjectsStore.getState().addProject({
      title: 'Voice memo',
      text: '你好',
      source: {
        kind: 'audio',
        language: 'zh',
        method: 'asr',
        provider: 'openai-whisper',
      },
    })
    const manualProject = useProjectsStore.getState().addProject({
      title: 'Manual note',
      text: '手寫筆記',
    })
    const missingUrlProject = useProjectsStore.getState().addProject({
      title: 'Missing URL',
      text: '內容',
      source: {
        kind: 'youtube',
        language: 'zh',
        method: 'captions',
      },
    })

    try {
      for (const candidate of [
        audioProject,
        manualProject,
        missingUrlProject,
      ]) {
        await expect(reimportProject(candidate)).rejects.toThrow(
          UserFacingTranscribeError,
        )
        await expect(reimportProject(candidate)).rejects.toThrow(
          'Only YouTube imports can be re-imported automatically.',
        )
      }
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('transcribeYouTubeWithGemini resilience', () => {
  it('retries once on transient 503 and falls back to gemini-3.5-flash-lite', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE' } }),
          { status: 503 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE' } }),
          { status: 503 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        segments: [
                          { startSec: 0, endSec: 2, text: '你好世界。' },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )

    try {
      const result = await transcribeYouTubeWithGemini(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'zh',
        undefined,
        0,
      )
      expect(result.provider).toBe('gemini-3.5-flash-lite')
      expect(result.segments).toEqual([
        { startMs: 0, endMs: 2000, text: '你好世界。' },
      ])
      expect(fetchSpy).toHaveBeenCalledTimes(3)
      expect(String(fetchSpy.mock.calls[0][0])).toContain('gemini-3.8-flash')
      expect(String(fetchSpy.mock.calls[1][0])).toContain('gemini-3.8-flash')
      expect(String(fetchSpy.mock.calls[2][0])).toContain(
        'gemini-3.5-flash-lite',
      )
    } finally {
      fetchSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })

  it('throws a sanitized UserFacingTranscribeError when all Gemini models fail with 503', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 503,
              message: 'This model is currently experiencing high demand.',
              status: 'UNAVAILABLE',
            },
          }),
          { status: 503 },
        ),
    )

    try {
      await expect(
        transcribeYouTubeWithGemini(
          'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          'zh',
          undefined,
          0,
        ),
      ).rejects.toThrow(TRANSCRIBE_ERROR_MESSAGES.busy)
      expect(fetchSpy).toHaveBeenCalledTimes(4)
    } finally {
      fetchSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })
})
