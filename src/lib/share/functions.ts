import { createServerFn } from '@tanstack/react-start'
import z from 'zod'
import { readProjectShare, readSharedProject, writeProjectShare } from './core'
import type { SharedProjectLookup } from './core'

const GetProjectShareSchema = z.object({
  projectId: z.string().min(1).max(64),
})

const SetProjectShareSchema = z.object({
  projectId: z.string().min(1).max(64),
  enabled: z.boolean(),
})

const GetSharedProjectSchema = z.object({
  token: z.string().min(1).max(64),
})

export type ProjectShareResult =
  { ok: true; token: string | null } | { ok: false; error: 'signed-out' }

export type GetSharedProjectResult = SharedProjectLookup

export const getProjectShare = createServerFn({ method: 'POST' })
  .validator(GetProjectShareSchema)
  .handler(async ({ data }): Promise<ProjectShareResult> => {
    const { currentUser } = await import('../auth')
    const user = await currentUser()
    if (!user) return { ok: false, error: 'signed-out' }

    const { env: cf } = await import('cloudflare:workers')
    const token = await readProjectShare(cf.DB, user.id, data.projectId)
    return { ok: true, token }
  })

export const setProjectShare = createServerFn({ method: 'POST' })
  .validator(SetProjectShareSchema)
  .handler(async ({ data }): Promise<ProjectShareResult> => {
    const { currentUser } = await import('../auth')
    const user = await currentUser()
    if (!user) return { ok: false, error: 'signed-out' }

    const { env: cf } = await import('cloudflare:workers')
    const token = await writeProjectShare(
      cf.DB,
      user.id,
      data.projectId,
      data.enabled,
    )
    return { ok: true, token }
  })

export const getSharedProject = createServerFn({ method: 'POST' })
  .validator(GetSharedProjectSchema)
  .handler(async ({ data }): Promise<GetSharedProjectResult> => {
    const { env: cf } = await import('cloudflare:workers')
    return readSharedProject(cf.DB, data.token)
  })
