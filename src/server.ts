import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { env } from 'cloudflare:workers'
import { getAuth } from './lib/auth'
import { handlePdfExport } from './lib/pdf-worker'
import {
  handleTranscribeJobById,
  handleTranscribeJobRetry,
  handleTranscribeJobs,
} from './lib/transcribe/job'
import { handleTranscribe } from './lib/transcribe/worker'

// The worker's entry: TanStack Start, plus the sync websocket (SyncRoom),
// server-side PDF export (Cloudflare Browser Rendering), and transcription

export { SyncRoom } from './lib/sync/room'
export { TranscribeJob } from './lib/transcribe/job'

const SYNC_SOCKET = '/api/sync/socket'
const PDF_EXPORT = '/api/export/pdf'
const TRANSCRIBE = '/api/transcribe'
const TRANSCRIBE_JOBS = '/api/transcribe/jobs'
const TRANSCRIBE_JOBS_PREFIX = '/api/transcribe/jobs/'

export default createServerEntry({
  async fetch(request, opts) {
    const { pathname } = new URL(request.url)
    if (pathname === PDF_EXPORT) {
      return handlePdfExport(request, env.BROWSER)
    }
    if (pathname === TRANSCRIBE) {
      return handleTranscribe(request, env.AI)
    }
    if (pathname === TRANSCRIBE_JOBS) {
      return handleTranscribeJobs(request, env)
    }
    if (pathname.startsWith(TRANSCRIBE_JOBS_PREFIX)) {
      const rest = pathname.slice(TRANSCRIBE_JOBS_PREFIX.length)
      if (!rest.includes('/')) {
        return handleTranscribeJobById(request, rest, env)
      }
      if (rest.endsWith('/retry')) {
        const jobId = rest.slice(0, -'/retry'.length)
        if (!jobId.includes('/')) {
          return handleTranscribeJobRetry(request, jobId, env)
        }
      }
    }
    if (pathname === SYNC_SOCKET) {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected a websocket', { status: 426 })
      }
      const session = await (
        await getAuth()
      ).api.getSession({ headers: request.headers })
      if (!session) return new Response('Signed out', { status: 401 })
      const room = env.SYNC_ROOM.get(env.SYNC_ROOM.idFromName(session.user.id))
      return room.fetch(request)
    }
    return handler.fetch(request, opts)
  },
})
