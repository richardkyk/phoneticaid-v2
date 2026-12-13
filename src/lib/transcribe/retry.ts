import { createPieceTable } from '@/lib/piece-table'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { retryTranscriptionJob, startTranscriptionJob } from './client'
import { UserFacingTranscribeError } from './errors'
import type { EnabledTranscribeLanguage } from './types'

function resolveEnabledLanguage(
  language: string | undefined,
): EnabledTranscribeLanguage {
  return language === 'zh' ? 'zh' : 'zh'
}

export async function retryProjectImport(project: Project): Promise<void> {
  const job = project.importJob
  if (!job) {
    throw new UserFacingTranscribeError(
      'This project does not have an import job to retry.',
    )
  }

  let snapshot = await retryTranscriptionJob(job.jobId)

  if (!snapshot) {
    if (job.kind === 'youtube' && job.url) {
      snapshot = await startTranscriptionJob({
        kind: 'youtube',
        url: job.url,
        language: resolveEnabledLanguage(job.language),
        mode: job.mode ?? 'auto',
        cleanPunctuation: job.cleanPunctuation ?? true,
      })
    } else {
      throw new UserFacingTranscribeError(
        'Uploaded audio expired. Please import the file again.',
      )
    }
  }

  if (snapshot.status === 'done' && snapshot.result) {
    useProjectsStore.getState().updateProject(project.id, {
      title: snapshot.result.title,
      pt: createPieceTable(snapshot.result.text),
      source: snapshot.result.source,
      importJob: undefined,
    })
    return
  }

  const { error: _prevError, ...restJob } = job
  useProjectsStore.getState().updateProject(project.id, {
    importJob: {
      ...restJob,
      jobId: snapshot.jobId,
      status: snapshot.status === 'running' ? 'running' : 'queued',
      stage: snapshot.stage,
      stageDetail: snapshot.stageDetail,
    },
  })
}
