import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon, PlusIcon, XIcon } from 'lucide-react'
import {
  MAX_TAGS_PER_PROJECT,
  collectTags,
  normalizeTag,
  normalizeTags,
} from '@/lib/project-organization'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { Label } from './ui/label'

interface EditTagsDialogProps {
  project: Project | null
  onOpenChange: (open: boolean) => void
}

function splitRawTags(raw: string): Array<string> {
  return raw.split(/[,，]/)
}

export function EditTagsDialog({ project, onOpenChange }: EditTagsDialogProps) {
  const titleId = useId()
  const inputId = useId()
  const projects = useProjectsStore((state) => state.projects)

  const projectId = project?.id ?? null
  const [draftTags, setDraftTags] = useState<Array<string>>([])
  const [input, setInput] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!projectId) return
    const current = useProjectsStore
      .getState()
      .projects.find((p) => p.id === projectId)
    setDraftTags(current?.tags ? normalizeTags(current.tags) : [])
    setInput('')
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [projectId])

  useEffect(() => {
    if (!projectId) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onOpenChange(false)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [projectId, onOpenChange])

  if (!project || typeof document === 'undefined') return null

  const atLimit = draftTags.length >= MAX_TAGS_PER_PROJECT
  const pendingTag = normalizeTag(input)
  const suggestions = collectTags(projects.filter((p) => p.id !== project.id))

  const hasTag = (tag: string) => {
    const key = tag.toLowerCase()
    return draftTags.some((t) => t.toLowerCase() === key)
  }

  const commitInput = () => {
    if (!pendingTag) return
    setDraftTags((prev) => normalizeTags([...prev, ...splitRawTags(input)]))
    setInput('')
    inputRef.current?.focus()
  }

  const handleInputChange = (value: string) => {
    if (/[,，]/.test(value)) {
      const parts = splitRawTags(value)
      const tail = parts.pop() ?? ''
      setDraftTags((prev) => normalizeTags([...prev, ...parts]))
      setInput(tail)
      return
    }
    setInput(value)
  }

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    if (pendingTag) {
      e.preventDefault()
      commitInput()
    }
  }

  const removeTag = (tag: string) => {
    const key = tag.toLowerCase()
    setDraftTags((prev) => prev.filter((t) => t.toLowerCase() !== key))
  }

  const toggleSuggestion = (tag: string) => {
    const key = tag.toLowerCase()
    setDraftTags((prev) => {
      if (prev.some((t) => t.toLowerCase() === key)) {
        return prev.filter((t) => t.toLowerCase() !== key)
      }
      return normalizeTags([...prev, tag])
    })
  }

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault()
    const finalTags = pendingTag
      ? normalizeTags([...draftTags, ...splitRawTags(input)])
      : normalizeTags(draftTags)
    useProjectsStore.getState().setProjectTags(project.id, finalTags)
    onOpenChange(false)
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false)
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-xl border bg-card text-card-foreground shadow-lg"
      >
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div className="min-w-0 pr-2">
            <h2 id={titleId} className="text-sm font-semibold">
              Edit tags
            </h2>
            <p className="truncate text-xs text-muted-foreground">
              {project.title}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close"
            onClick={() => onOpenChange(false)}
          >
            <XIcon className="size-4" />
          </Button>
        </div>

        <form onSubmit={handleSave} className="space-y-4 p-5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor={inputId} className="text-xs">
                Tags
              </Label>
              <span className="text-[11px] text-muted-foreground">
                {draftTags.length}/{MAX_TAGS_PER_PROJECT}
              </span>
            </div>

            <div className="flex min-h-7 flex-wrap items-center gap-1.5">
              {draftTags.length > 0 ? (
                draftTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-input bg-accent/60 pr-1 pl-2.5 text-xs text-foreground"
                  >
                    <span>{tag}</span>
                    <button
                      type="button"
                      aria-label={`Remove tag ${tag}`}
                      onClick={() => removeTag(tag)}
                      className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                ))
              ) : (
                <p className="text-xs text-muted-foreground">No tags yet</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              id={inputId}
              type="text"
              value={input}
              onChange={(e) => handleInputChange(e.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder="Add a tag..."
              className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!pendingTag || (atLimit && !hasTag(pendingTag))}
              onClick={commitInput}
            >
              <PlusIcon className="size-3.5" />
              Add
            </Button>
          </div>

          {suggestions.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Existing tags
              </span>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map(({ tag }) => {
                  const selected = hasTag(tag)
                  const disabled = !selected && atLimit
                  return (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={selected}
                      disabled={disabled}
                      onClick={() => toggleSuggestion(tag)}
                      className={cn(
                        'inline-flex h-6 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors disabled:opacity-40',
                        selected
                          ? 'border-[var(--brand)] bg-accent text-foreground'
                          : 'border-input bg-background text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {selected ? (
                        <CheckIcon className="size-3 shrink-0 text-[var(--brand)]" />
                      ) : (
                        <PlusIcon className="size-3 shrink-0 opacity-60" />
                      )}
                      <span>{tag}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm">
              Save
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
