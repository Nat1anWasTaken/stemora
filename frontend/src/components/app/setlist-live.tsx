import { useState, type ReactElement } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronDown, Loader2 } from "lucide-react"
import { ActionMenu } from "@/components/app/action-menu"
import { NumberStepper } from "@/components/app/number-stepper"
import { PanelSetting } from "@/components/app/panel-parts"
import { ResponsiveDialog, ResponsivePanel } from "@/components/app/responsive-panel"
import { Button } from "@/components/ui/button"
import { api, type CountIn, type Setlist, type SetlistDetail, type SetlistEntry, type SettingsSource, type Transition } from "@/lib/api"
import { formatClock } from "@/lib/format"
import { keys, useSetlistActions } from "@/lib/queries"
import { fetchAnalysis } from "@/player/analysis"
import { DEFAULT_GAP, formatSeconds, MAX_COUNT_IN_BARS, MAX_GAP, NO_COUNT_IN, startOptions } from "@/player/count-in"
import { parseSettings } from "@/player/settings"
import { buildGrid, defaultMarkers, normalizeMarkers } from "@/player/tempo-map"
import { offlineDetail } from "@/player/offline"
import { CountInFields } from "@/player/ui/count-in-fields"
import { SOURCE_LABEL } from "@/player/ui/settings-source"

/**
 * Playing a setlist live (docs/playback.md): what happens between songs (the gap) and how each song comes in (where it
 * starts, and its count-in, which is part of its settings set). Shared by the setlist page and Stage view.
 */

export const TRANSITION_LABEL: Record<Transition, string> = { continue: "Play the next song", stop: "Wait for Play" }
export const TRANSITION_OPTIONS = (["stop", "continue"] as const).map((v) => ({ value: v, label: TRANSITION_LABEL[v] }))
const SOURCE_OPTIONS = (["setlist", "song", "listening"] as const).map((v) => ({ value: v, label: SOURCE_LABEL[v] }))

const bars = (n: number) => `${n} ${n === 1 ? "bar" : "bars"}`
export const gapOf = (l: Setlist) => l.gap_s ?? DEFAULT_GAP

/** "Plays on after 2.0 s" / "Waits for Play": what follows a song, with the exact gap. */
export function describeTransition(t: Transition, l: Setlist) {
  if (t === "stop") return "Waits for Play"
  const gap = gapOf(l)
  return gap > 0 ? `Plays on after ${formatSeconds(gap)}` : "Plays straight on"
}

/** The setlist's line under its name: how it plays. */
export const describeSetlist = (l: Setlist) => describeTransition(l.transition, l)

/**
 * The count-in bars the setlist's songs share, or null when they differ. Entries without a set of their own (they play
 * with their song's) are left out: the setlist does not know their count-in.
 */
export function sharedCountInBars(d: SetlistDetail): number | null {
  const all = d.entries.flatMap((e) => (e.settings ? [e.settings.count_in?.bars ?? 0] : []))
  if (all.length === 0) return 0
  return all.every((b) => b === all[0]) ? all[0] : null
}

/**
 * The setlist's settings: where the player takes settings from, what happens after each song, the exact silence between
 * songs that play on, and every song's count-in at once (with Setlist settings; otherwise each song's set has its own).
 * Changes are heard at once (Up Next and the player follow the setlist being played).
 */
export function SetlistSettingsPanel({ d, trigger }: { d: SetlistDetail; trigger: ReactElement }) {
  const { update, countIn } = useSetlistActions()
  const l = d.setlist
  const id = l.id
  const gap = gapOf(l)
  const shared = sharedCountInBars(d)
  const shown = shared ?? d.entries.find((e) => e.settings)?.settings?.count_in?.bars ?? 0
  const own = l.settings_source === "setlist"
  const choice = (title: string, value: string, options: readonly { value: string; label: string }[], onValueChange: (v: string) => void) => (
    <ActionMenu
      title={title}
      trigger={<Button variant="outline" size="sm" aria-label={`${title}: ${options.find((o) => o.value === value)?.label}`}>{options.find((o) => o.value === value)?.label}<ChevronDown data-icon="inline-end" /></Button>}
      entries={[{ key: "choice", radio: { value, onValueChange, options } }]}
    />
  )
  return (
    <ResponsivePanel title="Setlist settings" size="wide" trigger={trigger}>
      <PanelSetting label="Play with">{choice("Play with", l.settings_source, SOURCE_OPTIONS, (v) => update.mutate({ id, settings_source: v as SettingsSource }))}</PanelSetting>
      <PanelSetting label="After each song">{choice("After each song", l.transition, TRANSITION_OPTIONS, (v) => update.mutate({ id, transition: v as Transition }))}</PanelSetting>
      <PanelSetting label="Gap between songs">
        <NumberStepper label="Gap between songs" value={gap} min={0} max={MAX_GAP} step={0.5} decimals={1} unit="s" onChange={(v) => update.mutate({ id, gap_s: v })} />
      </PanelSetting>
      {own && (
        <PanelSetting label="Count-in, every song">
          <NumberStepper label="Count-in bars for every song" value={shown} min={0} max={MAX_COUNT_IN_BARS} step={1} zero="Off" unit={shown === 1 ? "bar" : "bars"} derived={shared === null} onChange={(v) => countIn.mutate({ id, bars: v })} />
        </PanelSetting>
      )}
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {l.transition === "continue"
          ? `When a song ends, ${gap > 0 ? `${formatSeconds(gap)} of silence, then ` : ""}the next song starts, after its count-in.`
          : "When a song ends, the next one is ready and waits for Play, then counts in."}
        {" "}
        {own
          ? shared === null
            ? "The songs count in differently: changing the count-in here sets them all; each one's clicks a bar and tempo stay."
            : "A song's own count-in is in the player's Metronome, under Count-in."
          : `With ${SOURCE_LABEL[l.settings_source]}, each song counts in as that set says: change it in the player's Metronome, under Count-in.`}
      </p>
    </ResponsivePanel>
  )
}

/** The playback speed an entry is heard at, as far as the setlist knows (its own settings, else the song's). */
function entrySpeed(l: Setlist, e: SetlistEntry, songSpeed: number | undefined) {
  if (l.settings_source === "setlist") return e.settings?.speed ?? songSpeed ?? 1
  if (l.settings_source === "song") return songSpeed ?? 1
  return 1
}

/** "from 0:32 · 2 bars count-in", for the entry's line; empty when it has neither. */
export function describeEntrance(l: Setlist, e: SetlistEntry) {
  const n = l.settings_source === "setlist" ? (e.settings?.count_in?.bars ?? 0) : 0
  const bpm = e.settings?.count_in?.bpm
  return [
    (e.start_s ?? 0) > 0 ? `from ${formatClock(e.start_s)}` : null,
    n > 0 ? `${bars(n)} count-in${bpm ? ` at ${Math.round(bpm)}` : ""}` : null,
  ].filter(Boolean).join(" · ")
}

/**
 * One song's start and count-in in a setlist: where it comes in (the beginning or a tempo marker) and, with Setlist
 * settings, its count-in (part of the entry's settings set). `count_in` is saved as null when it was not changed.
 */
export function EntranceDialog({ d, e, open, onOpenChange, onSave }: {
  d: SetlistDetail
  e: SetlistEntry
  open: boolean
  onOpenChange: (o: boolean) => void
  onSave: (v: { count_in: CountIn | null; start_s: number }) => void
}) {
  const [draft, setDraft] = useState<{ count_in: CountIn | null; start_s: number }>({ count_in: null, start_s: e.start_s })
  // The song's details (its tempo map), the copy kept offline when there is no network.
  const song = useQuery({
    queryKey: keys.song(e.song.id),
    queryFn: async () => api.song(e.song.id).catch(async (err) => (await offlineDetail(e.song.id)) ?? Promise.reject(err)),
    enabled: open,
    staleTime: 30 * 60_000,
  })
  const analysisUrl = song.data?.analysis_url ?? null
  const analysis = useQuery({ queryKey: ["analysis", e.song.id, analysisUrl], queryFn: () => fetchAnalysis(analysisUrl!), enabled: open && !!analysisUrl, staleTime: Infinity })
  const reset = (o: boolean) => {
    if (o) setDraft({ count_in: null, start_s: e.start_s })
    onOpenChange(o)
  }

  const duration = song.data?.song.duration_s ?? Infinity
  const markers = normalizeMarkers(song.data?.tempo_markers ?? defaultMarkers(), duration)
  const grid = buildGrid(markers, analysis.data ?? null, Number.isFinite(duration) ? duration : 0)
  const options = startOptions(markers, grid, analysis.data?.sections ?? [], formatClock)
  const speed = entrySpeed(d.setlist, e, song.data?.settings?.speed)
  const own = d.setlist.settings_source === "setlist"
  // An entry without a set of its own plays with its song's, count-in included.
  const countIn = draft.count_in ?? (e.settings ? parseSettings(e.settings).count_in : song.data?.settings ? parseSettings(song.data.settings).count_in : NO_COUNT_IN)
  const loading = song.isLoading || (!!analysisUrl && analysis.isLoading)
  const startKnown = options.some((o) => Math.abs(o.time - draft.start_s) < 0.005)

  return (
    <ResponsiveDialog
      title={own ? "Start and count-in" : "Start"}
      description={e.song.title}
      open={open}
      onOpenChange={reset}
      footer={
        <>
          <Button variant="secondary" onClick={() => reset(false)}>Cancel</Button>
          <Button
            onClick={() => {
              onSave(draft)
              onOpenChange(false)
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <section className="flex flex-col gap-2" aria-labelledby="entrance-start">
        <h3 id="entrance-start" className="text-sm font-semibold">Start at</h3>
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Reading the tempo map…</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {options.map((o) => (
              <Button key={o.time} variant="cell" size="cell" aria-pressed={Math.abs(o.time - draft.start_s) < 0.005} onClick={() => setDraft((x) => ({ ...x, start_s: o.time }))}>
                <span className="font-semibold">{o.label}</span>
                <span className="text-xs text-muted-foreground">{o.detail}</span>
              </Button>
            ))}
            {!startKnown && (
              <Button variant="cell" size="cell" aria-pressed>
                <span className="font-semibold">{formatClock(draft.start_s)}</span>
                <span className="text-xs text-muted-foreground">No marker there any more: pick one above</span>
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              {options.length === 1 ? "Add tempo markers in the player's Tempo view to start from them. " : ""}
              While this song plays, a marker picked in the Tempo view can also be made its start there.
            </p>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3 border-t border-border pt-3" aria-labelledby="entrance-count-in">
        <h3 id="entrance-count-in" className="text-sm font-semibold">Count-in</h3>
        {own ? (
          <CountInFields value={countIn} onChange={(c) => setDraft((x) => ({ ...x, count_in: c }))} grid={grid} pos={draft.start_s} speed={speed} />
        ) : (
          <p className="text-sm text-muted-foreground">
            This setlist plays with {SOURCE_LABEL[d.setlist.settings_source]}, so the song counts in as that set says: change it in the player's Metronome, under Count-in.
          </p>
        )}
      </section>
    </ResponsiveDialog>
  )
}
