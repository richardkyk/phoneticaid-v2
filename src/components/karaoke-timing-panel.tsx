import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  Link2Icon,
  Loader2Icon,
  MinusIcon,
  MusicIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  TimerIcon,
  Trash2Icon,
} from 'lucide-react'
import { toast } from 'sonner'
import { authClient } from '@/lib/auth-client'
import {
  KARAOKE_NUDGE_MS,
  KARAOKE_SYNC_OFFSET_LIMIT_MS,
  KARAOKE_SYNC_OFFSET_STEP_MS,
  buildKaraokeBlocks,
  buildKaraokeTimingItems,
  clampSyncOffsetMs,
  formatLineTime,
  formatSyncOffset,
  karaokeMarkerKey,
  musicMarkers,
  segmentSeekMs,
} from '@/lib/karaoke'
import type { KaraokeTimingItem } from '@/lib/karaoke'
import { getText } from '@/lib/piece-table'
import { getDisplayText, useScriptStore } from '@/lib/script'
import { getProjectShare, setProjectShare } from '@/lib/share/functions'
import { useDocumentStore } from '@/lib/stores/document-store'
import {
  addMusicMarker,
  nudgeTimingStart,
  removeMusicMarker,
  retimeLine,
  retimeMusicMarker,
  setSyncOffset,
  useKaraokeStore,
} from '@/lib/stores/karaoke-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useSyncStore } from '@/lib/stores/sync-store'
import { cn } from '@/lib/utils'
import { CollapsibleToolbar, SettingRow } from './collapsible-toolbar'
import { Button } from './ui/button'
import { Switch } from './ui/switch'

interface KaraokeTimingPanelProps {
  className?: string
  bottomInset?: string
}

export function KaraokeTimingPanel(props: KaraokeTimingPanelProps) {
  const project = useProjectsStore((state) => state.getActiveProject())
  const script = useDocumentStore((state) => state.script)
  useScriptStore((state) => state.converters[script])
  const selectedKey = useKaraokeStore((state) => state.selectedKey)

  const text = useMemo(() => getText(project.pt), [project.pt])
  const display = getDisplayText(project.pt, script)
  const segments = project.source?.segments ?? []
  const syncOffsetMs = clampSyncOffsetMs(project.source?.syncOffsetMs)
  const blocks = useMemo(
    () => buildKaraokeBlocks(text, segments),
    [text, segments],
  )
  const markers = useMemo(() => musicMarkers(project.source), [project.source])
  const markerAfter = useMemo(
    () => new Set(markers.map((m) => m.at)),
    [markers],
  )
  const items = useMemo(
    () => buildKaraokeTimingItems(blocks, segments, markers),
    [blocks, segments, markers],
  )

  const selectedIndex = selectedKey
    ? items.findIndex((item) => item.key === selectedKey)
    : -1
  const selectedItem = selectedIndex >= 0 ? items[selectedIndex] : null

  const selectedStartMs = selectedItem
    ? selectedItem.kind === 'line'
      ? selectedItem.block.startMs
      : selectedItem.marker.startMs
    : null

  const selectedLineText =
    selectedItem?.kind === 'line'
      ? (display ?? text).slice(
          selectedItem.block.charStart,
          selectedItem.block.charEnd,
        )
      : null

  const setStart = (item: KaraokeTimingItem, ms: number) => {
    if (item.kind === 'line') {
      retimeLine(item.block.charStart, item.block.charEnd, ms)
    } else {
      retimeMusicMarker(item.markerIndex, ms)
    }
  }
  const handleSetStart = (ms: number) => {
    if (selectedItem) setStart(selectedItem, ms)
  }

  const handleNudge = (deltaMs: number) => {
    if (selectedStartMs === null) return
    nudgeTimingStart(selectedStartMs, deltaMs, syncOffsetMs, handleSetStart)
  }

  // Times the selected row (the first, if none) and moves on to the next,
  // so a song can be timed by pressing Enter at the start of each line
  const handleSetToNow = () => {
    const index = Math.max(0, selectedIndex)
    const item = items[index]
    if (!item) return
    setStart(
      item,
      Math.max(0, useKaraokeStore.getState().currentMs - syncOffsetMs),
    )
    useKaraokeStore.getState().setSelectedKey(items[index + 1]?.key ?? item.key)
  }
  const setToNowRef = useRef(handleSetToNow)
  setToNowRef.current = handleSetToNow
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.repeat) return
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const target = e.target
      if (
        target instanceof HTMLElement &&
        (target.closest(
          'input, textarea, select, [contenteditable], [role="dialog"]',
        ) ||
          // the panel's own buttons keep Enter
          target.closest('[data-karaoke-timing-panel] button'))
      ) {
        return
      }
      e.preventDefault()
      setToNowRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const stepSelection = (delta: -1 | 1) => {
    if (items.length === 0) return
    const nextIndex =
      selectedIndex < 0
        ? delta > 0
          ? 0
          : items.length - 1
        : Math.max(0, Math.min(items.length - 1, selectedIndex + delta))
    useKaraokeStore.getState().setSelectedKey(items[nextIndex].key)
  }

  const handleAddMarkerAfter = () => {
    if (!selectedItem || selectedItem.kind !== 'line') return
    const at = selectedItem.block.charEnd
    if (markerAfter.has(at)) return
    addMusicMarker(at)
    useKaraokeStore.getState().setSelectedKey(karaokeMarkerKey(at))
  }

  const handleRemoveMarker = () => {
    if (!selectedItem || selectedItem.kind !== 'marker') return
    const fallback =
      items[selectedIndex + 1]?.key ?? items[selectedIndex - 1]?.key ?? null
    removeMusicMarker(selectedItem.markerIndex)
    useKaraokeStore.getState().setSelectedKey(fallback)
  }

  const shifted = syncOffsetMs !== 0
  const hasSegments = segments.length > 0

  return (
    <aside
      data-karaoke-timing-panel=""
      className={cn(
        'flex w-[296px] shrink-0 flex-col border-l bg-sidebar print:hidden',
        props.className,
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b px-3.5">
        <span className="text-xs font-semibold text-foreground">Timing</span>
        {items.length > 0 && selectedIndex >= 0 && (
          <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
            {selectedIndex + 1} / {items.length}
          </span>
        )}
      </div>

      <div
        className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-3 py-3"
        style={
          props.bottomInset
            ? { paddingBottom: `calc(0.75rem + ${props.bottomInset})` }
            : undefined
        }
      >
        <CollapsibleToolbar name="Selected line" icon={<TimerIcon />}>
          <SettingRow className="gap-3">
            {selectedItem ? (
              <>
                <div className="space-y-1">
                  {selectedItem.kind === 'line' ? (
                    <p
                      data-karaoke-selected-text=""
                      className="line-clamp-3 font-chinese text-base leading-snug text-foreground"
                    >
                      {selectedLineText}
                    </p>
                  ) : (
                    <div
                      data-karaoke-selected-text=""
                      className="flex items-center gap-1.5 text-sm font-medium text-foreground"
                    >
                      <MusicIcon className="size-4 text-[var(--brand)]" />
                      <span>Instrumental break</span>
                    </div>
                  )}
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] text-muted-foreground">
                      Starts at
                    </span>
                    {selectedStartMs !== null ? (
                      <span
                        data-karaoke-line-start=""
                        data-karaoke-out-of-order={
                          selectedItem.outOfOrder ? '' : undefined
                        }
                        className={cn(
                          'text-lg font-semibold tabular-nums',
                          selectedItem.outOfOrder
                            ? 'text-destructive'
                            : shifted
                              ? 'text-[var(--brand)]'
                              : 'text-foreground',
                        )}
                      >
                        {formatLineTime(
                          segmentSeekMs(selectedStartMs, syncOffsetMs),
                        )}
                      </span>
                    ) : (
                      <span className="text-xs font-medium text-muted-foreground">
                        {selectedItem.kind === 'line' &&
                        selectedItem.block.segmentIndex >= 0
                          ? 'Plays with line above'
                          : 'Untimed'}
                      </span>
                    )}
                  </div>
                </div>

                {selectedItem.outOfOrder && (
                  <div
                    role="alert"
                    data-karaoke-out-of-order-warning=""
                    className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-[11px] leading-snug text-destructive"
                  >
                    <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                    <span>
                      Out of order with surrounding lines. Skipped during
                      playback until fixed.
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    aria-label="Start earlier"
                    title={`Start earlier (-${KARAOKE_NUDGE_MS / 1000}s)`}
                    disabled={selectedStartMs === null}
                    className="h-10 min-h-10 min-w-10 gap-1 text-xs font-medium tabular-nums shadow-none"
                    onClick={() => handleNudge(-KARAOKE_NUDGE_MS)}
                  >
                    <MinusIcon className="size-4" />
                    {(KARAOKE_NUDGE_MS / 1000).toFixed(1)}s
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    aria-label="Start later"
                    title={`Start later (+${KARAOKE_NUDGE_MS / 1000}s)`}
                    disabled={selectedStartMs === null}
                    className="h-10 min-h-10 min-w-10 gap-1 text-xs font-medium tabular-nums shadow-none"
                    onClick={() => handleNudge(KARAOKE_NUDGE_MS)}
                  >
                    <PlusIcon className="size-4" />
                    {(KARAOKE_NUDGE_MS / 1000).toFixed(1)}s
                  </Button>
                </div>

                <Button
                  type="button"
                  aria-label="Start this line now"
                  title="Start at the current playback time, then select the next line (Enter)"
                  className="h-9 w-full gap-1.5 bg-[var(--brand)] text-xs font-medium text-white shadow-none hover:bg-[var(--brand)]/90"
                  onClick={handleSetToNow}
                >
                  <TimerIcon className="size-3.5" />
                  Set to now
                </Button>

                {selectedItem.kind === 'line' ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Add music marker after this line"
                    disabled={markerAfter.has(selectedItem.block.charEnd)}
                    className="h-8 w-full justify-start gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                    onClick={handleAddMarkerAfter}
                  >
                    <PlusIcon className="size-3.5" />
                    <MusicIcon className="size-3.5" />
                    Add instrumental break after
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Remove music marker"
                    className="h-8 w-full justify-start gap-1.5 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={handleRemoveMarker}
                  >
                    <Trash2Icon className="size-3.5" />
                    Remove instrumental break
                  </Button>
                )}
              </>
            ) : (
              <p className="py-1 text-xs leading-relaxed text-muted-foreground">
                Tap a line or instrumental break in the lyrics to adjust its
                timing. To time from the start, play the song and press Enter as
                each line begins.
              </p>
            )}

            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Previous line"
                disabled={items.length === 0 || selectedIndex === 0}
                className="h-9 gap-1 text-xs shadow-none"
                onClick={() => stepSelection(-1)}
              >
                <ChevronUpIcon className="size-3.5" />
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Next line"
                disabled={
                  items.length === 0 || selectedIndex === items.length - 1
                }
                className="h-9 gap-1 text-xs shadow-none"
                onClick={() => stepSelection(1)}
              >
                <ChevronDownIcon className="size-3.5" />
                Next
              </Button>
            </div>
          </SettingRow>
        </CollapsibleToolbar>

        <CollapsibleToolbar
          name="Shift every line"
          icon={<SlidersHorizontalIcon />}
        >
          <SettingRow className="gap-2.5">
            <div
              data-karaoke-sync-controls=""
              className="flex flex-col gap-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  Sync offset
                </span>
                <span
                  data-karaoke-sync-offset=""
                  className={cn(
                    'text-sm font-semibold tabular-nums',
                    shifted ? 'text-[var(--brand)]' : 'text-muted-foreground',
                  )}
                >
                  {formatSyncOffset(syncOffsetMs)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  aria-label="Highlight earlier"
                  title={`Every line earlier (-${KARAOKE_SYNC_OFFSET_STEP_MS / 1000}s)`}
                  disabled={
                    !hasSegments ||
                    syncOffsetMs <= -KARAOKE_SYNC_OFFSET_LIMIT_MS
                  }
                  className="h-9 flex-1 gap-1 text-xs font-medium tabular-nums shadow-none"
                  onClick={() =>
                    setSyncOffset((ms) => ms - KARAOKE_SYNC_OFFSET_STEP_MS)
                  }
                >
                  <MinusIcon className="size-3.5" />
                  {(KARAOKE_SYNC_OFFSET_STEP_MS / 1000).toFixed(1)}s
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  aria-label="Highlight later"
                  title={`Every line later (+${KARAOKE_SYNC_OFFSET_STEP_MS / 1000}s)`}
                  disabled={
                    !hasSegments || syncOffsetMs >= KARAOKE_SYNC_OFFSET_LIMIT_MS
                  }
                  className="h-9 flex-1 gap-1 text-xs font-medium tabular-nums shadow-none"
                  onClick={() =>
                    setSyncOffset((ms) => ms + KARAOKE_SYNC_OFFSET_STEP_MS)
                  }
                >
                  <PlusIcon className="size-3.5" />
                  {(KARAOKE_SYNC_OFFSET_STEP_MS / 1000).toFixed(1)}s
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Reset sync offset"
                  title="Reset the shift"
                  disabled={!shifted}
                  className="h-9 w-9 shrink-0 text-muted-foreground"
                  onClick={() => setSyncOffset(0)}
                >
                  <RotateCcwIcon className="size-3.5" />
                </Button>
              </div>
            </div>
          </SettingRow>
        </CollapsibleToolbar>

        <ShareSection projectId={project.id} />
      </div>
    </aside>
  )
}

function ShareSection({ projectId }: { projectId: string }) {
  const { data: session, isPending: sessionPending } = authClient.useSession()
  const syncUserId = useSyncStore((s) => s.userId)
  const canShare = Boolean(
    !sessionPending && session?.user.id && syncUserId === session.user.id,
  )

  const [token, setToken] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const requestSeqRef = useRef(0)
  const copyTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    return () => {
      window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    setCopied(false)
    if (!canShare || !projectId) {
      setToken(null)
      setLoading(false)
      return
    }
    const seq = ++requestSeqRef.current
    setLoading(true)
    void getProjectShare({ data: { projectId } })
      .then((res) => {
        if (requestSeqRef.current !== seq) return
        setToken(res.ok ? res.token : null)
      })
      .catch(() => {
        if (requestSeqRef.current !== seq) return
        setToken(null)
      })
      .finally(() => {
        if (requestSeqRef.current === seq) setLoading(false)
      })
  }, [canShare, projectId])

  const handleToggle = async (enabled: boolean) => {
    if (!canShare || !projectId || saving) return
    const seq = ++requestSeqRef.current
    setSaving(true)
    setCopied(false)
    try {
      if (enabled) {
        await useSyncStore.getState().syncNow()
      }
      const res = await setProjectShare({ data: { projectId, enabled } })
      if (requestSeqRef.current !== seq) return
      if (!res.ok) {
        toast.error('Sign in to share this project')
        setToken(null)
        return
      }
      setToken(res.token)
    } catch {
      if (requestSeqRef.current === seq) {
        toast.error('Could not update share link')
      }
    } finally {
      if (requestSeqRef.current === seq) setSaving(false)
    }
  }

  const shareUrl =
    token && typeof window !== 'undefined'
      ? `${window.location.origin}/share/${token}`
      : null

  const handleCopy = async () => {
    if (!shareUrl) return
    try {
      await navigator.clipboard.writeText(shareUrl)
      setCopied(true)
      toast.success('Share link copied')
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error('Could not copy share link')
    }
  }

  return (
    <CollapsibleToolbar name="Share" icon={<Link2Icon />}>
      <SettingRow className="gap-2.5">
        <div className="flex min-h-8 items-center justify-between gap-2">
          <div className="min-w-0">
            <label
              htmlFor="karaoke-share-toggle"
              className="text-xs font-medium text-foreground"
            >
              Public link
            </label>
            <p className="text-[11px] text-muted-foreground">
              {canShare ? 'Read-only karaoke view' : 'Sign in to share'}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {(loading || saving) && (
              <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" />
            )}
            <Switch
              id="karaoke-share-toggle"
              aria-label="Share public karaoke link"
              checked={Boolean(token)}
              disabled={!canShare || loading || saving}
              onCheckedChange={(checked) => void handleToggle(checked)}
            />
          </div>
        </div>

        {shareUrl && (
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              readOnly
              aria-label="Share link"
              value={shareUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Copy share link"
              className="h-8 shrink-0 gap-1 px-2.5 text-xs shadow-none"
              onClick={() => void handleCopy()}
            >
              {copied ? (
                <>
                  <CheckIcon className="size-3.5 text-[var(--brand)]" />
                  Copied
                </>
              ) : (
                <>
                  <CopyIcon className="size-3.5" />
                  Copy
                </>
              )}
            </Button>
          </div>
        )}
      </SettingRow>
    </CollapsibleToolbar>
  )
}
