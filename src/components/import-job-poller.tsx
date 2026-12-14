import { useEffect } from 'react'
import { toast } from 'sonner'
import { createPieceTable, getText } from '@/lib/piece-table'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useSyncStore } from '@/lib/stores/sync-store'
import { getTranscriptionJob } from '@/lib/transcribe/client'
import { formatDisplayImportError } from '@/lib/transcribe/errors'

const POLL_INTERVAL_MS = 2000

export function ImportJobPoller() {
  const activeJobsKey = useProjectsStore((state) =>
    state.projects
      .filter(
        (p) =>
          p.importJob &&
          (p.importJob.status === 'queued' || p.importJob.status === 'running'),
      )
      .map((p) => `${p.id}:${p.importJob!.jobId}`)
      .join(','),
  )

  useEffect(() => {
    if (!activeJobsKey) return

    let cancelled = false
    const inFlight = new Set<string>()
    const controller = new AbortController()

    const pollOnce = async () => {
      if (cancelled || document.visibilityState === 'hidden') return

      const pending = useProjectsStore
        .getState()
        .projects.filter(
          (p) =>
            p.importJob &&
            (p.importJob.status === 'queued' ||
              p.importJob.status === 'running'),
        )

      await Promise.all(
        pending.map(async (project) => {
          const job = project.importJob
          if (!job || inFlight.has(project.id)) return
          inFlight.add(project.id)

          try {
            const snapshot = await getTranscriptionJob(
              job.jobId,
              controller.signal,
            )
            if (cancelled) return

            const latest = useProjectsStore
              .getState()
              .projects.find((p) => p.id === project.id)
            if (!latest?.importJob || latest.importJob.jobId !== job.jobId) {
              return
            }

            if (!snapshot) {
              const error = 'Transcription job expired or could not be found.'
              useProjectsStore.getState().updateProject(project.id, {
                importJob: {
                  ...latest.importJob,
                  status: 'failed',
                  stage: undefined,
                  stageDetail: undefined,
                  error,
                },
              })
              toast.error(`Import failed for "${latest.title}"`)
              return
            }

            if (snapshot.status === 'done' && snapshot.result) {
              const isReimport = Boolean(
                latest.source || getText(latest.pt).trim().length > 0,
              )
              useSyncStore
                .getState()
                .markVersionEvent(
                  project.id,
                  isReimport ? 'reimport' : 'import',
                )
              useProjectsStore.getState().updateProject(project.id, {
                title: snapshot.result.title,
                pt: createPieceTable(snapshot.result.text),
                source: snapshot.result.source,
                importJob: undefined,
              })
              toast.success(`Imported "${snapshot.result.title}"`)
              return
            }

            if (snapshot.status === 'done') {
              const error = 'Transcription finished without returning text.'
              useProjectsStore.getState().updateProject(project.id, {
                importJob: {
                  ...latest.importJob,
                  status: 'failed',
                  stage: undefined,
                  stageDetail: undefined,
                  error,
                },
              })
              toast.error(`Import failed for "${latest.title}"`)
              return
            }

            if (
              snapshot.status === 'failed' ||
              snapshot.status === 'cancelled'
            ) {
              const error =
                snapshot.status === 'cancelled'
                  ? 'Import was cancelled.'
                  : formatDisplayImportError(snapshot.error)
              useProjectsStore.getState().updateProject(project.id, {
                importJob: {
                  ...latest.importJob,
                  status: 'failed',
                  stage: undefined,
                  stageDetail: undefined,
                  error,
                },
              })
              if (snapshot.status === 'failed') {
                toast.error(`Import failed for "${latest.title}": ${error}`)
              }
              return
            }

            const nextTitle =
              snapshot.title && snapshot.title !== latest.title
                ? snapshot.title
                : latest.title
            const changed =
              latest.importJob.status !== snapshot.status ||
              latest.importJob.stage !== snapshot.stage ||
              latest.importJob.stageDetail !== snapshot.stageDetail ||
              nextTitle !== latest.title

            if (changed) {
              useProjectsStore.getState().updateProject(project.id, {
                ...(nextTitle !== latest.title ? { title: nextTitle } : {}),
                importJob: {
                  ...latest.importJob,
                  status: snapshot.status,
                  stage: snapshot.stage,
                  stageDetail: snapshot.stageDetail,
                },
              })
            }
          } catch {
            // Transient network or abort error: retry on the next poll tick
          } finally {
            inFlight.delete(project.id)
          }
        }),
      )
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void pollOnce()
      }
    }

    void pollOnce()
    const timer = setInterval(() => {
      void pollOnce()
    }, POLL_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      cancelled = true
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [activeJobsKey])

  return null
}
