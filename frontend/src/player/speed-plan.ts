import type { PlaybackSettings } from "@/lib/api"
import { lastAtOrBefore } from "@/player/analysis"
import { MAX_SPEED, MIN_SPEED } from "@/player/tempo"
import type { BeatGrid, TempoMarker } from "@/player/tempo-map"

/**
 * Fixed BPM (docs/playback.md): a settings set can hold a target tempo instead of a speed. The song is then cut into
 * sections of steady tempo and each gets the speed that brings it to the target. Without a target the plan is a single
 * section at the set's speed, so the engine only ever follows a plan.
 */

/** From song time `start` on, the song plays at `speed`. The first section starts at 0. */
export type SpeedSection = {
  start: number
  speed: number
  /** The song's own tempo here; null when unknown (or when no target is set, as it is not needed). */
  bpm: number | null
  /** Half / double time: the section is brought to `target * 2 ** octave`. */
  octave: number
}
export type SpeedPlan = SpeedSection[]
export type TempoSection = { start: number; bpm: number | null }

/** Range of the target, and of the dial while it is set: the same for every song. */
export const TARGET_BPM = { min: 40, max: 240 } as const
export const clampTarget = (bpm: number) => Math.round(Math.min(TARGET_BPM.max, Math.max(TARGET_BPM.min, bpm)) * 100) / 100

export const constantSpeed = (speed: number): SpeedPlan => [{ start: 0, speed, bpm: null, octave: 0 }]

/** A detected tempo counts as changed once this many bars in a row are off by more than TEMPO_CHANGE. */
const CHANGE_BARS = 4
const TEMPO_CHANGE = 0.04
/** Fewest beat lengths a detected tempo is read from. */
const MIN_BEATS = 4

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]

/** Average beat length, leaving out missed and extra beats; averaging evens out the detector's time resolution. */
function steadyLength(gaps: number[]): number {
  const m = median(gaps)
  const near = gaps.filter((g) => Math.abs(g / m - 1) < 0.15)
  return near.reduce((a, b) => a + b, 0) / near.length
}

/** How far apart two beat lengths are, counting half and double time as the same tempo (detectors switch between them). */
function drift(a: number, b: number): number {
  const octaves = Math.log2(a / b)
  return 2 ** (octaves - Math.round(octaves)) - 1
}

/** Detected beats cut where the tempo changes for good, at a bar line. Passing wobble and drift within 4 % stay together. */
function detectedSections(start: number, bars: { start: number; gaps: number[] }[]): TempoSection[] {
  const out: TempoSection[] = []
  let from = start
  let gaps: number[] = []
  const close = () => out.push({ start: from, bpm: gaps.length >= MIN_BEATS ? 60 / steadyLength(gaps) : null })
  bars.forEach((bar, i) => {
    if (gaps.length >= MIN_BEATS) {
      const len = steadyLength(gaps)
      const ahead = bars.slice(i, i + CHANGE_BARS).map((b) => drift(median(b.gaps), len))
      if (ahead.length === CHANGE_BARS && (ahead.every((d) => d > TEMPO_CHANGE) || ahead.every((d) => d < -TEMPO_CHANGE))) {
        close()
        from = bar.start
        gaps = []
      }
    }
    gaps.push(...bar.gaps)
  })
  close()
  return out
}

/** The song's stretches of steady tempo: each manual marker's own, and the detected beats' where the map leaves it to them. */
export function tempoSections(markers: TempoMarker[], grid: BeatGrid): TempoSection[] {
  const out = markers.flatMap((m, k): TempoSection[] => {
    if (m.kind === "manual") return [{ start: m.time, bpm: m.bpm }]
    const bars = grid.bars.flatMap((bar) => {
      const beats = grid.beats.slice(bar.first, bar.first + bar.count + 1).filter((b) => b.marker === k)
      const gaps = beats.slice(1).map((b, i) => b.time - beats[i].time)
      return gaps.length > 0 ? [{ start: bar.start, gaps }] : []
    })
    return detectedSections(m.time, bars)
  })
  return out.length > 0 ? out : [{ start: 0, bpm: null }]
}

const inRange = (speed: number) => speed >= MIN_SPEED - 1e-9 && speed <= MAX_SPEED + 1e-9
/** As it is first, then half and double time, and so on: enough for any target against any marker's 20-400 BPM. */
const OCTAVES = [0, -1, 1, -2, 2, -3, 3, -4, 4]

/**
 * The speeds that bring every section to `target`. Where that is outside the speed range, `halfDouble` aims for half or
 * double the target instead (the beats still line up), the same for the whole song when one choice fits every section, so
 * similar sections are not sped up and slowed down in turn; without it the speed stops at the limit. A section without a
 * tempo keeps the speed around it, and a song without any plays as it is.
 */
export function targetPlan(sections: TempoSection[], target: number, halfDouble: boolean): SpeedPlan {
  const fits = (bpm: number, k: number) => inRange((target * 2 ** k) / bpm)
  const known = sections.flatMap((s) => (s.bpm === null ? [] : [s.bpm]))
  const shared = OCTAVES.find((k) => known.every((bpm) => fits(bpm, k)))
  let last: SpeedSection | null = null
  const plan = sections.map((s): SpeedSection | null => {
    if (s.bpm === null) return last && { ...last, start: s.start, bpm: null }
    const bpm = s.bpm
    const octave = halfDouble ? (shared ?? OCTAVES.find((k) => fits(bpm, k)) ?? 0) : 0
    const goal = target * 2 ** octave
    // The same whole BPM as the original is the original, as on the dial, so it plays untouched.
    const speed = Math.round(goal) === Math.round(bpm) ? 1 : Math.min(MAX_SPEED, Math.max(MIN_SPEED, goal / bpm))
    return (last = { start: s.start, speed, bpm, octave })
  })
  const first = plan.find((s) => s !== null)
  return plan.map((s, i) => s ?? { start: sections[i].start, speed: first?.speed ?? 1, bpm: null, octave: first?.octave ?? 0 })
}

/** The speeds a settings set plays a song at. */
export function planFor(s: Pick<PlaybackSettings, "speed" | "target_bpm" | "half_double_time">, markers: TempoMarker[], grid: BeatGrid): SpeedPlan {
  return s.target_bpm === null ? constantSpeed(s.speed) : targetPlan(tempoSections(markers, grid), s.target_bpm, s.half_double_time)
}

/** The section holding song time `t`. */
export const sectionAt = (plan: SpeedPlan, t: number): SpeedSection => plan[Math.max(0, lastAtOrBefore(plan.map((s) => s.start), t + 1e-6))]

/** Seconds it takes to play the song from `from` to `to`. */
export function secondsBetween(plan: SpeedPlan, from: number, to: number): number {
  return plan.reduce((sum, s, i) => sum + Math.max(0, Math.min(to, plan[i + 1]?.start ?? Infinity) - Math.max(from, s.start)) / s.speed, 0)
}

/** Why the song is not heard at the target at `t`; null when it is. */
export function describeSection(plan: SpeedPlan, t: number, target: number): string | null {
  if (plan.every((s) => s.bpm === null)) return "No tempo found in this song: playing at the original speed"
  const s = sectionAt(plan, t)
  if (s.bpm === null) return null
  const heard = Math.round(s.bpm * s.speed)
  if (s.octave !== 0) {
    const share = ({ [-1]: "half of", [1]: "double", [-2]: "a quarter of", [2]: "four times" } as Record<number, string>)[s.octave] ?? "in time with"
    return `Playing at ${heard} BPM (${share} ${Math.round(target)})`
  }
  return Math.abs(s.bpm * s.speed - target) > 1 ? `Playing at ${heard} BPM (${s.speed}× limit)` : null
}
