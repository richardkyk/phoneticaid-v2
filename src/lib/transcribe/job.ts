import { DurableObject } from 'cloudflare:workers'
import type {
  EnabledTranscribeLanguage,
  ImportJobSnapshot,
  TranscribeEvent,
  TranscribeMode,
  TranscribeStage,
} from './types'
import {
  fetchYouTubeOEmbedTitle,
  jsonError,
  parseIncomingRequest,
  runAudioPipeline,
  runYouTubePipeline,
} from './worker'

const AUDIO_CHUNK_BYTES = 1024 * 1024
const JOB_TTL_MS = 24 * 60 * 60 * 1000
const OEMBED_TIMEOUT_MS = 2000
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type TranscribeJobPayload =
  | {
      kind: 'youtube'
      videoId: string
      url: string
      language: EnabledTranscribeLanguage
      mode: TranscribeMode
      cleanPunctuation: boolean
      initialTitle: string
    }
  | {
      kind: 'audio'
      mimeType: string
      filename: string
      title: string
      language: EnabledTranscribeLanguage
      cleanPunctuation: boolean
    }

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

async function fetchOEmbedTitleQuick(url: string): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), OEMBED_TIMEOUT_MS)
  try {
    return await fetchYouTubeOEmbedTitle(url, controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

export class TranscribeJob extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        create table if not exists job_meta (
          id integer primary key check (id = 1),
          payload text not null,
          snapshot text not null
        );
        create table if not exists audio_chunk (
          seq integer primary key,
          data blob not null
        );
      `)
    })
  }

  private readMeta(): {
    payload: TranscribeJobPayload
    snapshot: ImportJobSnapshot
  } | null {
    const rows = this.ctx.storage.sql
      .exec<{
        payload: string
        snapshot: string
      }>('select payload, snapshot from job_meta where id = 1')
      .toArray()
    if (rows.length === 0) return null
    return {
      payload: JSON.parse(rows[0].payload) as TranscribeJobPayload,
      snapshot: JSON.parse(rows[0].snapshot) as ImportJobSnapshot,
    }
  }

  private writeSnapshot(snapshot: ImportJobSnapshot): void {
    this.ctx.storage.sql.exec(
      'update job_meta set snapshot = ?1 where id = 1',
      JSON.stringify(snapshot),
    )
  }

  private isCancelled(): boolean {
    const rows = this.ctx.storage.sql
      .exec<{ snapshot: string }>('select snapshot from job_meta where id = 1')
      .toArray()
    if (rows.length === 0) return true
    const snapshot = JSON.parse(rows[0].snapshot) as ImportJobSnapshot
    return snapshot.status === 'cancelled'
  }

  private readAudioBytes(): Uint8Array {
    const rows = this.ctx.storage.sql
      .exec<{
        data: ArrayBuffer
      }>('select data from audio_chunk order by seq asc')
      .toArray()
    const chunks = rows.map((r) => new Uint8Array(r.data))
    const total = chunks.reduce((sum, c) => sum + c.byteLength, 0)
    const out = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }
    return out
  }

  async start(
    jobId: string,
    payload: TranscribeJobPayload,
    audioBytes?: Uint8Array,
  ): Promise<ImportJobSnapshot> {
    const initialStage: TranscribeStage =
      payload.kind === 'youtube' ? 'fetching' : 'transcribing'
    const initialDetail =
      payload.kind === 'youtube'
        ? 'Queued YouTube import'
        : 'Queued audio transcription'
    const title =
      payload.kind === 'youtube' ? payload.initialTitle : payload.title

    const snapshot: ImportJobSnapshot = {
      jobId,
      status: 'queued',
      stage: initialStage,
      stageDetail: initialDetail,
      title,
      kind: payload.kind,
      ...(payload.kind === 'youtube' ? { url: payload.url } : {}),
      language: payload.language,
      updatedAt: Date.now(),
    }

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec('delete from audio_chunk')
      this.ctx.storage.sql.exec(
        'insert or replace into job_meta (id, payload, snapshot) values (1, ?1, ?2)',
        JSON.stringify(payload),
        JSON.stringify(snapshot),
      )

      if (audioBytes && audioBytes.byteLength > 0) {
        let seq = 0
        for (
          let offset = 0;
          offset < audioBytes.byteLength;
          offset += AUDIO_CHUNK_BYTES
        ) {
          const end = Math.min(
            offset + AUDIO_CHUNK_BYTES,
            audioBytes.byteLength,
          )
          const chunkBuffer = audioBytes.buffer.slice(
            audioBytes.byteOffset + offset,
            audioBytes.byteOffset + end,
          )
          this.ctx.storage.sql.exec(
            'insert into audio_chunk (seq, data) values (?1, ?2)',
            seq++,
            chunkBuffer,
          )
        }
      }
    })

    await this.ctx.storage.setAlarm(Date.now() + 50)
    return snapshot
  }

  getSnapshot(): ImportJobSnapshot | null {
    const rows = this.ctx.storage.sql
      .exec<{ snapshot: string }>('select snapshot from job_meta where id = 1')
      .toArray()
    if (rows.length === 0) return null
    return JSON.parse(rows[0].snapshot) as ImportJobSnapshot
  }

  async cancel(): Promise<ImportJobSnapshot | null> {
    const current = this.getSnapshot()
    if (!current) return null

    if (
      current.status === 'done' ||
      current.status === 'failed' ||
      current.status === 'cancelled'
    ) {
      this.ctx.storage.sql.exec('delete from audio_chunk')
      return current
    }

    const cancelled: ImportJobSnapshot = {
      ...current,
      status: 'cancelled',
      stage: undefined,
      stageDetail: undefined,
      updatedAt: Date.now(),
    }
    this.ctx.storage.transactionSync(() => {
      this.writeSnapshot(cancelled)
      this.ctx.storage.sql.exec('delete from audio_chunk')
    })
    await this.ctx.storage.setAlarm(Date.now() + JOB_TTL_MS)
    return cancelled
  }

  override async alarm(): Promise<void> {
    const meta = this.readMeta()
    if (!meta) return

    const { payload, snapshot } = meta
    if (
      snapshot.status === 'done' ||
      snapshot.status === 'failed' ||
      snapshot.status === 'cancelled'
    ) {
      await this.ctx.storage.deleteAll()
      return
    }

    let current: ImportJobSnapshot = {
      ...snapshot,
      status: 'running',
      updatedAt: Date.now(),
    }
    this.writeSnapshot(current)

    const emit = (event: TranscribeEvent) => {
      if (event.type !== 'stage') return
      if (this.isCancelled()) return
      current = {
        ...current,
        status: 'running',
        stage: event.stage,
        stageDetail: event.detail,
        updatedAt: Date.now(),
      }
      this.writeSnapshot(current)
    }

    try {
      const result =
        payload.kind === 'youtube'
          ? await runYouTubePipeline(
              {
                kind: 'youtube',
                videoId: payload.videoId,
                url: payload.url,
                language: payload.language,
                mode: payload.mode,
                cleanPunctuation: payload.cleanPunctuation,
              },
              this.env.AI,
              emit,
            )
          : await (async () => {
              const bytes = this.readAudioBytes()
              if (bytes.byteLength === 0) {
                throw new Error('Uploaded audio data was unavailable')
              }
              return runAudioPipeline(
                {
                  kind: 'audio',
                  bytes,
                  mimeType: payload.mimeType,
                  filename: payload.filename,
                  title: payload.title,
                  language: payload.language,
                  cleanPunctuation: payload.cleanPunctuation,
                },
                this.env.AI,
                emit,
              )
            })()

      if (this.isCancelled()) return

      const doneSnapshot: ImportJobSnapshot = {
        ...current,
        status: 'done',
        stage: undefined,
        stageDetail: undefined,
        title: result.title,
        result,
        error: undefined,
        updatedAt: Date.now(),
      }
      this.writeSnapshot(doneSnapshot)
    } catch (err) {
      if (this.isCancelled()) return
      const message =
        err instanceof Error ? err.message : 'Transcription failed'
      const failedSnapshot: ImportJobSnapshot = {
        ...current,
        status: 'failed',
        stage: undefined,
        stageDetail: undefined,
        error: message,
        updatedAt: Date.now(),
      }
      this.writeSnapshot(failedSnapshot)
    } finally {
      this.ctx.storage.sql.exec('delete from audio_chunk')
      await this.ctx.storage.setAlarm(Date.now() + JOB_TTL_MS)
    }
  }
}

export async function handleTranscribeJobs(
  request: Request,
  cfEnv: Env,
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonError('Method not allowed', 405)
  }

  const parsed = await parseIncomingRequest(request)
  if (parsed instanceof Response) {
    return parsed
  }

  const jobId = crypto.randomUUID()
  const stub = cfEnv.TRANSCRIBE_JOB.get(cfEnv.TRANSCRIBE_JOB.idFromName(jobId))

  if (parsed.kind === 'youtube') {
    const initialTitle =
      (await fetchOEmbedTitleQuick(parsed.url)) || 'YouTube Transcript'
    const snapshot = await stub.start(jobId, {
      kind: 'youtube',
      videoId: parsed.videoId,
      url: parsed.url,
      language: parsed.language,
      mode: parsed.mode,
      cleanPunctuation: parsed.cleanPunctuation,
      initialTitle,
    })
    return jsonResponse(snapshot, 202)
  }

  const snapshot = await stub.start(
    jobId,
    {
      kind: 'audio',
      mimeType: parsed.mimeType,
      filename: parsed.filename,
      title: parsed.title,
      language: parsed.language,
      cleanPunctuation: parsed.cleanPunctuation,
    },
    parsed.bytes,
  )
  return jsonResponse(snapshot, 202)
}

export async function handleTranscribeJobById(
  request: Request,
  jobId: string,
  cfEnv: Env,
): Promise<Response> {
  if (!UUID_RE.test(jobId)) {
    return jsonError('Invalid transcription job ID', 400)
  }

  const stub = cfEnv.TRANSCRIBE_JOB.get(cfEnv.TRANSCRIBE_JOB.idFromName(jobId))

  if (request.method === 'GET') {
    const snapshot = await stub.getSnapshot()
    if (!snapshot) {
      return jsonError('Transcription job not found', 404)
    }
    return jsonResponse(snapshot, 200)
  }

  if (request.method === 'DELETE') {
    const snapshot = await stub.cancel()
    return jsonResponse(snapshot ?? { jobId, status: 'cancelled' }, 200)
  }

  return jsonError('Method not allowed', 405)
}
