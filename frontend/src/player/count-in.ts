import type { CountIn } from "@/lib/api"
import type { CountInClick } from "@/player/engine"
import type { BeatGrid } from "@/player/tempo-map"

/**
 * Count-ins (docs/playback.md, Count-in and start): clicks in the metronome's sound before a song starts, part of a
 * settings set. A set says how many bars and may set the clicks a bar and the tempo; left unset they are the song's:
 * the meter and tempo of the bar it starts in, heard at the set's speed.
 */
export type CountInSpec = CountIn

export const MAX_COUNT_IN_BARS = 8
export const MAX_COUNT_IN_BEATS = 32
export const COUNT_IN_BPM = { min: 20, max: 400 } as const
/** Seconds of silence between songs that play on: the most, and what a setlist starts with. */
export const MAX_GAP = 60
export const DEFAULT_GAP = 2

/** Clicks a bar when neither the set nor the song says (a song without a beat grid). */
const FALLBACK_BEATS = 4

/** No count-in: what a set starts with. */
export const NO_COUNT_IN: CountIn = { bars: 0, beats: null, bpm: null }

/** A complete count-in from untrusted JSON, normalised like the server does (out-of-range clicks or tempo: the song's). */
export function parseCountIn(raw: unknown): CountIn {
  if (!raw || typeof raw !== "object") return { ...NO_COUNT_IN }
  const r = raw as Record<string, unknown>
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null)
  const bars = num(r.bars)
  const beats = num(r.beats)
  const bpm = num(r.bpm)
  return {
    bars: bars === null ? 0 : Math.min(MAX_COUNT_IN_BARS, Math.max(0, Math.round(bars))),
    beats: beats !== null && Math.round(beats) >= 1 && Math.round(beats) <= MAX_COUNT_IN_BEATS ? Math.round(beats) : null,
    bpm: bpm !== null && bpm >= COUNT_IN_BPM.min && bpm <= COUNT_IN_BPM.max ? Math.round(bpm * 100) / 100 : null,
  }
}

export const sameCountIn = (a: CountIn, b: CountIn) => a.bars === b.bars && a.beats === b.beats && a.bpm === b.bpm

/** The count-in to play, or null when it is off. */
export const activeCountIn = (c: CountIn | null | undefined): CountInSpec | null => (c && c.bars > 0 ? c : null)

/** The count-in worked out for one song start: what it plays and whether the song gave the meter and tempo. */
export type CountInPlan = {
  bars: number
  beats: number
  /** Heard tempo, in clicks a minute. */
  bpm: number
  /** Seconds from the first click to the song. */
  seconds: number
  beatsFromSong: boolean
  bpmFromSong: boolean
}

const clampBpm = (bpm: number) => Math.min(COUNT_IN_BPM.max, Math.max(COUNT_IN_BPM.min, bpm))

/**
 * The count-in before the song starts at `pos`: the given clicks a bar and tempo, else the meter and tempo of the bar
 * being started (heard at `speed`). Null when it needs the song's and the song has no beat grid there.
 */
export function countInPlan(grid: BeatGrid, pos: number, speed: number, spec: CountInSpec): CountInPlan | null {
  const bar = grid.bars.find((b) => pos >= b.start && pos < b.end) ?? grid.bars.find((b) => b.start >= pos)
  const songBar = bar && bar.count >= 1 && bar.end > bar.start ? bar : null
  const beats = spec.beats ?? (songBar ? Math.min(MAX_COUNT_IN_BEATS, songBar.count) : spec.bpm ? FALLBACK_BEATS : null)
  const bpm = spec.bpm ?? (songBar ? (60 * songBar.count * speed) / (songBar.end - songBar.start) : null)
  if (beats === null || bpm === null) return null
  const heard = clampBpm(bpm)
  return { bars: spec.bars, beats, bpm: heard, seconds: (spec.bars * beats * 60) / heard, beatsFromSong: spec.beats === null, bpmFromSong: spec.bpm === null }
}

/** The plan's clicks, as seconds before the song: beat 1 of every bar accented. */
export function planClicks(plan: CountInPlan | null): CountInClick[] {
  if (!plan) return []
  const n = plan.bars * plan.beats
  const beat = 60 / plan.bpm
  return Array.from({ length: n }, (_, i) => ({ before: (n - i) * beat, level: i % plan.beats === 0 ? "accent" : "normal" }))
}

/** The clicks before the song starts at `pos` (one bar in the song's meter and tempo unless `spec` says otherwise). */
export function countInClicks(grid: BeatGrid, pos: number, speed: number, spec: CountInSpec = { bars: 1, beats: null, bpm: null }): CountInClick[] {
  return planClicks(countInPlan(grid, pos, speed, spec))
}

/** Seconds as the stage shows them: one decimal ("2.0 s"). */
export const formatSeconds = (s: number) => `${(Math.round(s * 10) / 10).toFixed(1)} s`

/** "2 bars of 4 at 120 BPM", for settings and the stage. */
export function describeCountIn(plan: Pick<CountInPlan, "bars" | "beats" | "bpm">) {
  return `${plan.bars} ${plan.bars === 1 ? "bar" : "bars"} of ${plan.beats} at ${Math.round(plan.bpm)} BPM`
}

/** A place a setlist entry can start: the song's beginning or one of its tempo markers. */
export type StartOption = { time: number; label: string; detail: string }

/**
 * Where a song can start: the beginning, then every tempo marker with its bar, time, tempo and the section it opens.
 * `sections` are the analysis's; `clock` formats a time.
 */
export function startOptions(
  markers: readonly ({ time: number; kind: "auto" } | { time: number; kind: "manual"; bpm: number; num: number; den: number })[],
  grid: BeatGrid,
  sections: readonly { start: number; end: number; name: string }[],
  clock: (s: number) => string,
): StartOption[] {
  const out: StartOption[] = [{ time: 0, label: "Beginning", detail: clock(0) }]
  markers.forEach((m, i) => {
    if (m.time <= 0) return
    const bar = grid.bars.find((b) => Math.abs(b.start - m.time) < 0.005)?.bar
    const section = sections.find((s) => m.time >= s.start - 0.05 && m.time < s.end)?.name
    const tempo = m.kind === "manual" ? `${Math.round(m.bpm)} BPM ${m.num}/${m.den}` : "detected beats"
    out.push({ time: m.time, label: `Marker ${markers[0]?.kind === "auto" ? i : i + 1}${bar ? ` · bar ${bar}` : ""}`, detail: [clock(m.time), tempo, section].filter(Boolean).join(" · ") })
  })
  return out
}
