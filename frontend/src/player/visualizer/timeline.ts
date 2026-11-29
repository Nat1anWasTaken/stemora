import type { StemName } from "@/lib/api"
import { lastAtOrBefore, transposeChord, type ChordSegment, type Section } from "@/player/analysis"
import type { Peaks } from "@/player/peaks"
import type { BeatGrid } from "@/player/tempo-map"

/** What the song is doing at one instant: everything a scene needs besides the live audio levels. */
export type Moment = {
  time: number
  /** Whether the song has a beat grid; without one the beat fields tick at a calm 120 BPM so scenes still move. */
  hasBeats: boolean
  /** 0..1 through the current beat and bar. */
  beatPhase: number
  barPhase: number
  /** 1-based beat within the bar (0 in the gap before the first beat). */
  beatInBar: number
  beatsPerBar: number
  /** Seconds per beat here (0.5 without a grid). */
  beatLength: number
  /** Running count of beats and downbeats from the start of the song, for scenes that alternate on them. */
  beatIndex: number
  barIndex: number
  downbeat: boolean
  /** Heard chord label (transposed), null for no chord. */
  chord: string | null
  nextChord: string | null
  chordProgress: number
  section: Section | null
  nextSection: Section | null
  sectionProgress: number
  /** 1-based bar within the section, and the section's length in bars (0 when unknown). */
  barInSection: number
  barsInSection: number
  /** Loudness of the full mix here (0..1, relative to the loudest part of the song), from the peaks. */
  energy: number
  /** How much louder the next few seconds get than now (0..1): the feeling of a build. */
  rising: number
}

export type Timeline = {
  at: (t: number, semitones: number) => Moment
  /** Mix energy at any time (0..1), for scenes that draw ahead or behind the playhead. */
  energyAt: (t: number) => number
  /** One stem's envelope (0..1) at a time, from the peaks; 0 without peaks. */
  stemAt: (name: StemName, t: number) => number
  chords: ChordSegment[]
  sections: Section[]
  beats: number[]
  bars: number[]
  duration: number
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const FALLBACK_BEAT = 0.5

/** Sum of every stem's envelope, smoothed over about half a second and scaled so the loudest moment is 1. */
export function mixEnvelope(peaks: Peaks | null): { rate: number; values: Float32Array } {
  const lists = Object.values(peaks?.stems ?? {}).filter((l): l is number[] => !!l?.length)
  const rate = peaks?.samplesPerSecond ?? 20
  const len = Math.max(0, ...lists.map((l) => l.length))
  const raw = new Float32Array(len)
  for (const l of lists) for (let i = 0; i < l.length; i++) raw[i] += l[i]
  const half = Math.max(1, Math.round(rate * 0.25))
  const out = new Float32Array(len)
  let max = 0
  for (let i = 0; i < len; i++) {
    let s = 0
    let n = 0
    for (let j = Math.max(0, i - half); j <= Math.min(len - 1, i + half); j++) {
      s += raw[j]
      n++
    }
    out[i] = n ? s / n : 0
    max = Math.max(max, out[i])
  }
  if (max > 0) for (let i = 0; i < len; i++) out[i] /= max
  return { rate, values: out }
}

function sample(values: ArrayLike<number>, rate: number, t: number): number {
  if (values.length === 0) return 0
  const x = t * rate
  const i = Math.floor(x)
  if (i < 0) return values[0]
  if (i >= values.length - 1) return values[values.length - 1]
  const f = x - i
  return values[i] * (1 - f) + values[i + 1] * f
}

const chordLabel = (c: ChordSegment | undefined, semitones: number) => (c && c.label !== "N" ? transposeChord(c.label, semitones) : null)

/**
 * Precomputes the song's beats, bars, chords, sections and mix envelope so `at(t)` is a few binary searches per frame.
 * `grid` is the tempo map as it is now (the beats the metronome clicks); `sections` should already be snapped to it.
 */
export function buildTimeline(opts: { grid: BeatGrid; chords: ChordSegment[]; sections: Section[]; peaks: Peaks | null; duration: number }): Timeline {
  const { grid, chords, sections, peaks, duration } = opts
  const beats = grid.beats.map((b) => b.time)
  const bars = grid.bars.map((b) => b.start)
  const chordStarts = chords.map((c) => c.start)
  const sectionStarts = sections.map((s) => s.start)
  const env = mixEnvelope(peaks)
  const energyAt = (t: number) => sample(env.values, env.rate, t)
  const stemAt = (name: StemName, t: number) => {
    const l = peaks?.stems[name]
    return l ? sample(l, peaks!.samplesPerSecond, t) : 0
  }
  // Bars of each section, for "bar 3 of 8".
  const sectionBars = sections.map((s) => {
    const from = lastAtOrBefore(bars, s.start + 0.05)
    const to = lastAtOrBefore(bars, s.end - 0.05)
    return { from, count: from >= 0 && to >= from ? to - from + 1 : 0 }
  })

  const at = (t: number, semitones: number): Moment => {
    let hasBeats = beats.length > 1
    let beatPhase: number
    let beatLength = FALLBACK_BEAT
    let beatInBar = 0
    let beatsPerBar = 4
    let beatIndex: number
    let downbeat = false
    let barPhase: number
    let barIndex: number
    if (hasBeats) {
      const i = lastAtOrBefore(beats, t)
      if (i < 0) {
        // Before the first beat: count back at the first beat's length so the pulse leads in.
        beatLength = beats[1] - beats[0]
        const x = (t - beats[0]) / beatLength
        beatPhase = x - Math.floor(x)
        beatIndex = Math.floor(x)
      } else {
        const next = beats[i + 1] ?? beats[i] + (beats[i] - beats[i - 1])
        beatLength = Math.max(0.05, next - beats[i])
        beatPhase = clamp01((t - beats[i]) / beatLength)
        beatIndex = i
        const gb = grid.beats[i]
        beatInBar = gb.beat
        downbeat = gb.downbeat
      }
      const bi = lastAtOrBefore(bars, t)
      if (bi >= 0) {
        const bar = grid.bars[bi]
        beatsPerBar = bar.count
        barPhase = clamp01((t - bar.start) / Math.max(0.05, bar.end - bar.start))
        barIndex = bi
      } else {
        barPhase = 0
        barIndex = -1
      }
    } else {
      hasBeats = false
      const x = t / FALLBACK_BEAT
      beatIndex = Math.floor(x)
      beatPhase = x - beatIndex
      beatInBar = (((beatIndex % 4) + 4) % 4) + 1
      downbeat = beatInBar === 1
      barIndex = Math.floor(beatIndex / 4)
      barPhase = ((beatInBar - 1) + beatPhase) / 4
    }

    const ci = lastAtOrBefore(chordStarts, t + 0.02)
    const cur = ci >= 0 ? chords[ci] : undefined
    const chordProgress = cur ? clamp01((t - cur.start) / Math.max(0.05, cur.end - cur.start)) : 0
    let nextChord: string | null = null
    for (let j = ci + 1; j < chords.length && nextChord === null; j++) nextChord = chordLabel(chords[j], semitones)

    const si = lastAtOrBefore(sectionStarts, t + 0.02)
    const section = si >= 0 ? sections[si] : null
    const sectionProgress = section ? clamp01((t - section.start) / Math.max(0.05, section.end - section.start)) : 0
    const sb = si >= 0 ? sectionBars[si] : null
    const barInSection = sb && sb.count > 0 && barIndex >= sb.from ? Math.min(sb.count, barIndex - sb.from + 1) : 0

    const energy = energyAt(t)
    const ahead = Math.max(2, beatLength * 8)
    let future = 0
    for (let k = 1; k <= 4; k++) future = Math.max(future, energyAt(t + (ahead * k) / 4))
    return {
      time: t,
      hasBeats,
      beatPhase,
      barPhase,
      beatInBar,
      beatsPerBar,
      beatLength,
      beatIndex,
      barIndex,
      downbeat,
      chord: chordLabel(cur, semitones),
      nextChord,
      chordProgress,
      section,
      nextSection: si + 1 < sections.length ? sections[si + 1] : null,
      sectionProgress,
      barInSection,
      barsInSection: sb?.count ?? 0,
      energy,
      rising: clamp01((future - energy) * 2),
    }
  }

  return { at, energyAt, stemAt, chords, sections, beats, bars, duration }
}
