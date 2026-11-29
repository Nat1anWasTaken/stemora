import { DRUM_KINDS, lastAtOrBefore, type DrumHits, type DrumKind } from "@/player/analysis"

export type DrumHit = { time: number; kind: DrumKind }

/** Gaps longer than this between frames are seeks (or a hidden tab coming back): nothing fires for them. */
const MAX_STEP = 0.25
/** After a jump only hits this close before the new position fire, so a loop's first downbeat still lands. */
const JUMP_WINDOW = 0.02

/** Every transcribed drum hit in one list, in time order (kinds struck together keep DRUM_KINDS order). */
export function mergeHits(drums: DrumHits | null): DrumHit[] {
  if (!drums) return []
  const out: DrumHit[] = []
  for (const kind of DRUM_KINDS) for (const time of drums[kind] ?? []) out.push({ time, kind })
  return out.sort((a, b) => a.time - b.time || DRUM_KINDS.indexOf(a.kind) - DRUM_KINDS.indexOf(b.kind))
}

/**
 * Turns the playhead's frame-to-frame movement into the drum hits it crossed, so each one fires exactly once as it is
 * heard. A jump backwards (seek, loop wrap) or forwards by more than a frame or two fires only what lies right at the
 * new position (a loop's first downbeat) and carries on from there, so a seek never sets off a burst of stale hits.
 */
export class DrumCursor {
  private hits: DrumHit[]
  private times: number[]
  private last: number | null = null
  constructor(hits: DrumHit[]) {
    this.hits = hits
    this.times = hits.map((h) => h.time)
  }
  get empty() {
    return this.hits.length === 0
  }
  /** Hits in (previous t, t]; `lead` fires them that many seconds early (to land with the sound, not after it). */
  advance(t: number, lead = 0.015): DrumHit[] {
    const now = t + lead
    let prev = this.last
    this.last = now
    if (prev === null) return []
    if (now < prev || now - prev > MAX_STEP) prev = now - JUMP_WINDOW
    const from = lastAtOrBefore(this.times, prev) + 1
    const to = lastAtOrBefore(this.times, now)
    return to >= from ? this.hits.slice(from, to + 1) : []
  }
  reset() {
    this.last = null
  }
}

/** Hits in [from, to], for scenes that draw upcoming or recent hits. */
export function hitsBetween(hits: DrumHit[], times: number[], from: number, to: number): DrumHit[] {
  const a = lastAtOrBefore(times, from - 1e-6) + 1
  const b = lastAtOrBefore(times, to)
  return b >= a ? hits.slice(a, b + 1) : []
}

/**
 * Fallback for songs without transcribed drums: a spectral-flux onset detector on the drums stem's analyser. Rises in
 * the low band count as kicks, in the high band as hi-hats, in the middle as snares; each band has its own refractory
 * time and an adaptive threshold, so a busy part does not fire on every frame.
 */
export class OnsetDetector {
  private prev = { low: 0, mid: 0, high: 0 }
  private avg = { low: 0, mid: 0, high: 0 }
  private lastFire = { low: -1, mid: -1, high: -1 }
  detect(bands: { low: number; mid: number; high: number }, now: number): DrumKind[] {
    const out: DrumKind[] = []
    const kinds = { low: "kick", mid: "snare", high: "hihat" } as const
    for (const band of ["low", "mid", "high"] as const) {
      const flux = Math.max(0, bands[band] - this.prev[band])
      this.prev[band] = bands[band]
      this.avg[band] = this.avg[band] * 0.92 + flux * 0.08
      const gap = band === "high" ? 0.07 : 0.12
      if (flux > 0.08 && flux > this.avg[band] * 2.5 && now - this.lastFire[band] > gap) {
        this.lastFire[band] = now
        out.push(kinds[band])
      }
    }
    return out
  }
}
