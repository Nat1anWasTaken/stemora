import { useState, type ReactElement } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronDown, Loader2 } from "lucide-react"
import { ActionMenu } from "@/components/app/action-menu"
import { NumberStepper } from "@/components/app/number-stepper"
import { PanelSetting } from "@/components/app/panel-parts"
import { ResponsiveDialog, ResponsivePanel } from "@/components/app/responsive-panel"
import { Button } from "@/components/ui/button"
import { api, type CountIn, type PlaybackSettings, type Setlist, type SetlistDetail, type SetlistEntry, type SettingsSource, type Transition } from "@/lib/api"
import { formatClock } from "@/lib/format"
import { keys, useSetlistActions } from "@/lib/queries"
import { fetchAnalysis } from "@/player/analysis"
import {
  COUNT_IN_BPM, countInPlan, DEFAULT_GAP, describeCountIn, formatSeconds, MAX_COUNT_IN_BARS, MAX_COUNT_IN_BEATS, MAX_GAP, startOptions,
} from "@/player/count-in"
import { parseSettings } from "@/player/settings"
import { planFor, sectionAt } from "@/player/speed-plan"
import { buildGrid, defaultMarkers, normalizeMarkers } from "@/player/tempo-map"
import { offlineDetail } from "@/player/offline"
import { SOURCE_LABEL } from "@/player/ui/settings-source"

/**
 * Playing a setlist live (docs/playback.md): what happens between songs (the gap, the count-in) and how each song comes
 * in (its count-in and where it starts). Shared by the setlist page and Stage view.
 */

export const TRANSITION_LABEL: Record<Transition, string> = { continue: "Play the next song", stop: "Wait for Play" }
export const TRANSITION_OPTIONS = (["stop", "continue"] as const).map((v) => ({ value: v, label: TRANSITION_LABEL[v] }))
const SOURCE_OPTIONS = (["setlist", "song", "listening"] as const).map((v) => ({ value: v, label: SOURCE_LABEL[v] }))

const bars = (n: number) => `${n} ${n === 1 ? "bar" : "bars"}`
export const gapOf = (l: Setlist) => l.gap_s ?? DEFAULT_GAP
export const countInBarsOf = (l: Setlist) => l.count_in_bars ?? 0

/** "Plays on after 2.0 s" / "Waits for Play": what follows a song, with the exact gap. */
export function describeTransition(t: Transition, l: Setlist) {
  if (t === "stop") return "Waits for Play"
  const gap = gapOf(l)
  return gap > 0 ? `Plays on after ${formatSeconds(gap)}` : "Plays straight on"
}

/** The setlist's line under its name: songs and length, then how it plays. */
export function describeSetlist(l: Setlist) {
  const n = countInBarsOf(l)
  return [describeTransition(l.transition, l), n > 0 ? `${bars(n)} count-in` : "No count-in"].join(" · ")
}

/**
 * The setlist's settings: where the player takes settings from, what happens after each song, the exact silence between
 * songs that play on and the count-in bars. Changes are heard at once (Up Next follows the setlist being played).
 */
export function SetlistSettingsPanel({ d, trigger }: { d: SetlistDetail; trigger: ReactElement }) {
  const { update } = useSetlistActions()
  const l = d.setlist
  const id = l.id
  const gap = gapOf(l)
  const countIn = countInBarsOf(l)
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
      <PanelSetting label="Count-in">
        <NumberStepper label="Count-in bars" value={countIn} min={0} max={MAX_COUNT_IN_BARS} step={1} zero="Off" unit={countIn === 1 ? "bar" : "bars"} onChange={(v) => update.mutate({ id, count_in_bars: v })} />
      </PanelSetting>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {l.transition === "continue"
          ? `When a song ends, ${gap > 0 ? `${formatSeconds(gap)} of silence, then ` : ""}${countIn > 0 ? `a ${bars(countIn)} count-in, then ` : ""}the next song starts. Each song's own count-in and start are in its menu.`
          : `When a song ends, the next one is ready and waits for Play${countIn > 0 ? `, then counts in ${bars(countIn)}` : ""}. The gap applies to songs set to play on.`}
      </p>
    </ResponsivePanel>
  )
}

/** The settings an entry is heard with, from the setlist's source (an entry without its own uses the song's). */
function entrySettings(l: Setlist, e: SetlistEntry, song: PlaybackSettings | null | undefined, listening: PlaybackSettings | null | undefined) {
  if (l.settings_source === "listening") return parseSettings(listening)
  return parseSettings((l.settings_source === "setlist" ? e.settings : null) ?? song)
}

/** "Count-in 2 bars · from 0:32", for the entry's line; empty when it has neither. */
export function describeEntrance(l: Setlist, e: SetlistEntry) {
  const n = e.count_in?.bars ?? countInBarsOf(l)
  const own = e.count_in && (e.count_in.bars !== null || e.count_in.beats !== null || e.count_in.bpm !== null)
  return [
    (e.start_s ?? 0) > 0 ? `from ${formatClock(e.start_s)}` : null,
    own ? (n > 0 ? `${bars(n)} count-in${e.count_in.bpm ? ` at ${Math.round(e.count_in.bpm)}` : ""}` : "no count-in") : null,
  ].filter(Boolean).join(" · ")
}

/**
 * One song's count-in and start in a setlist: where it comes in (the beginning or a tempo marker), how many bars of
 * count-in (the setlist's unless set), how many clicks a bar and how fast (the song's where it starts unless set). The
 * song's own values are worked out from its tempo map, so what the count-in will be is shown exactly.
 */
export function EntranceDialog({ d, e, open, onOpenChange, onSave }: {
  d: SetlistDetail
  e: SetlistEntry
  open: boolean
  onOpenChange: (o: boolean) => void
  onSave: (v: { count_in: CountIn; start_s: number }) => void
}) {
  const [draft, setDraft] = useState<{ count_in: CountIn; start_s: number }>({ count_in: e.count_in, start_s: e.start_s })
  // The song's details (its tempo map), the copy kept offline when there is no network.
  const song = useQuery({
    queryKey: keys.song(e.song.id),
    queryFn: async () => api.song(e.song.id).catch(async (err) => (await offlineDetail(e.song.id)) ?? Promise.reject(err)),
    enabled: open,
    staleTime: 30 * 60_000,
  })
  const analysisUrl = song.data?.analysis_url ?? null
  const analysis = useQuery({ queryKey: ["analysis", e.song.id, analysisUrl], queryFn: () => fetchAnalysis(analysisUrl!), enabled: open && !!analysisUrl, staleTime: Infinity })
  const listening = useQuery({ queryKey: keys.listening, queryFn: api.listeningSettings, enabled: open && d.setlist.settings_source === "listening", staleTime: Infinity })
  const reset = (o: boolean) => {
    if (o) setDraft({ count_in: e.count_in, start_s: e.start_s })
    onOpenChange(o)
  }

  const duration = song.data?.song.duration_s ?? Infinity
  const markers = normalizeMarkers(song.data?.tempo_markers ?? defaultMarkers(), duration)
  const grid = buildGrid(markers, analysis.data ?? null, Number.isFinite(duration) ? duration : 0)
  const options = startOptions(markers, grid, analysis.data?.sections ?? [], formatClock)
  const speed = sectionAt(planFor(entrySettings(d.setlist, e, song.data?.settings, listening.data?.settings), markers, grid), draft.start_s).speed
  const setlistBars = countInBarsOf(d.setlist)
  const ci = draft.count_in
  const barCount = ci.bars ?? setlistBars
  // What the song itself gives where it starts (one bar asked for, to read its meter and tempo).
  const fromSong = countInPlan(grid, draft.start_s, speed, { bars: 1, beats: null, bpm: null })
  const plan = barCount > 0 ? countInPlan(grid, draft.start_s, speed, { bars: barCount, beats: ci.beats, bpm: ci.bpm }) : null
  const set = (p: Partial<CountIn>) => setDraft((x) => ({ ...x, count_in: { ...x.count_in, ...p } }))
  const loading = song.isLoading || (!!analysisUrl && analysis.isLoading)
  const startKnown = options.some((o) => Math.abs(o.time - draft.start_s) < 0.005)

  const resetLink = (label: string, onClick: () => void) => <Button variant="link" size="inline" onClick={onClick}>{label}</Button>

  return (
    <ResponsiveDialog
      title="Count-in and start"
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
            {options.length === 1 && <p className="text-xs text-muted-foreground">Add tempo markers in the player's Tempo view to start from them.</p>}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3 border-t border-border pt-3" aria-labelledby="entrance-count-in">
        <h3 id="entrance-count-in" className="text-sm font-semibold">Count-in</h3>
        <PanelSetting label="Bars">
          <div className="flex flex-col items-end gap-1">
            <NumberStepper label="Count-in bars" value={barCount} min={0} max={MAX_COUNT_IN_BARS} step={1} zero="Off" unit={barCount === 1 ? "bar" : "bars"} derived={ci.bars === null} onChange={(v) => set({ bars: v })} />
            {ci.bars === null ? <span className="text-xs text-muted-foreground">The setlist's</span> : resetLink(`Use the setlist's (${setlistBars ? bars(setlistBars) : "off"})`, () => set({ bars: null }))}
          </div>
        </PanelSetting>
        {barCount > 0 && (
          <>
            <PanelSetting label="Clicks a bar">
              <div className="flex flex-col items-end gap-1">
                <NumberStepper label="Clicks a bar" value={ci.beats ?? fromSong?.beats ?? 4} min={1} max={MAX_COUNT_IN_BEATS} step={1} derived={ci.beats === null} onChange={(v) => set({ beats: v })} />
                {ci.beats === null ? <span className="text-xs text-muted-foreground">{fromSong ? "The song's meter" : "No meter in the song here"}</span> : resetLink("Use the song's", () => set({ beats: null }))}
              </div>
            </PanelSetting>
            <PanelSetting label="Tempo">
              <div className="flex flex-col items-end gap-1">
                <NumberStepper label="Count-in tempo" value={ci.bpm ?? Math.round(fromSong?.bpm ?? 120)} min={COUNT_IN_BPM.min} max={COUNT_IN_BPM.max} step={1} unit="BPM" derived={ci.bpm === null} onChange={(v) => set({ bpm: v })} />
                {ci.bpm === null
                  ? <span className="text-xs text-muted-foreground">{fromSong ? `The song's${speed !== 1 ? `, at ${Math.round(speed * 100)}% speed` : ""}` : "No tempo in the song here"}</span>
                  : resetLink("Use the song's", () => set({ bpm: null }))}
              </div>
            </PanelSetting>
          </>
        )}
        <p className="text-sm" aria-live="polite">
          {barCount === 0
            ? "No count-in: the song starts at once."
            : plan
              ? <><span className="font-semibold">{describeCountIn(plan)}</span> <span className="text-muted-foreground">· {formatSeconds(plan.seconds)} before the song</span></>
              : <span className="text-muted-foreground">The song has no beat grid here: set the clicks a bar and the tempo.</span>}
        </p>
      </section>
    </ResponsiveDialog>
  )
}
