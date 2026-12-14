import { createPieceTable, getText } from '@/lib/piece-table'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { useSyncStore } from '@/lib/stores/sync-store'
import { retryTranscriptionJob, startTranscriptionJob } from './client'
import { UserFacingTranscribeError } from './errors'
import type { EnabledTranscribeLanguage, TranscribeMode } from './types'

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
    const latest =
      useProjectsStore.getState().projects.find((p) => p.id === project.id) ??
      project
    const isReimport = Boolean(
      latest.source || getText(latest.pt).trim().length > 0,
    )
    useSyncStore
      .getState()
      .markVersionEvent(project.id, isReimport ? 'reimport' : 'import')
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

export async function reimportProject(
  project: Project,
  options?: { mode?: TranscribeMode; cleanPunctuation?: boolean },
): Promise<void> {
  const source = project.source
  if (source?.kind !== 'youtube' || !source.url?.trim()) {
    throw new UserFacingTranscribeError(
      'Only YouTube imports can be re-imported automatically.',
    )
  }

  const mode = options?.mode ?? 'auto'
  const cleanPunctuation = options?.cleanPunctuation ?? true
  const snapshot = await startTranscriptionJob({
    kind: 'youtube',
    url: source.url,
    language: resolveEnabledLanguage(source.language),
    mode,
    cleanPunctuation,
  })

  if (snapshot.status === 'done' && snapshot.result) {
    const latest =
      useProjectsStore.getState().projects.find((p) => p.id === project.id) ??
      project
    const isReimport = Boolean(
      latest.source || getText(latest.pt).trim().length > 0,
    )
    useSyncStore
      .getState()
      .markVersionEvent(project.id, isReimport ? 'reimport' : 'import')
    useProjectsStore.getState().updateProject(project.id, {
      title: snapshot.result.title,
      pt: createPieceTable(snapshot.result.text),
      source: snapshot.result.source,
      importJob: undefined,
    })
    return
  }

  useProjectsStore.getState().updateProject(project.id, {
    importJob: {
      jobId: snapshot.jobId,
      status: snapshot.status === 'running' ? 'running' : 'queued',
      stage: snapshot.stage,
      stageDetail: snapshot.stageDetail,
      kind: 'youtube',
      url: source.url,
      language: source.language,
      mode,
      cleanPunctuation,
    },
  })
}
