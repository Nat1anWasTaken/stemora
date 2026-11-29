import type { StemName } from "@/lib/api"
import type { DrumHit } from "@/player/visualizer/drum-events"
import type { Levels } from "@/player/visualizer/levels"
import type { Palette } from "@/player/visualizer/palette"
import type { Moment, Timeline } from "@/player/visualizer/timeline"

/** Everything a scene gets each frame. Times: `t` is song time, `now` and `dt` are wall-clock seconds. */
export type Frame = {
  t: number
  now: number
  dt: number
  width: number
  height: number
  /** Device pixels per CSS pixel the canvas draws at (capped), for crisp hairlines. */
  pixelRatio: number
  playing: boolean
  moment: Moment
  levels: Levels
  /** Drum hits heard this frame (transcribed, or detected live when the song has none). */
  hits: DrumHit[]
  /** Every transcribed hit and their times, for scenes that draw ahead of the playhead (empty without). */
  allHits: DrumHit[]
  hitTimes: number[]
  /** Each stem's mixer gain (0 when muted or another stem is soloed). */
  gains: Record<StemName, number>
  /** Heard key change, for labels taken straight from the timeline (the moment's chords are already transposed). */
  semitones: number
  timeline: Timeline
  palette: Palette
  reducedMotion: boolean
  /** Call before a full-frame flash: false when one happened too recently (photosensitivity guard). */
  allowFlash: () => boolean
}

/** A visual. `draw` paints the whole canvas (CSS pixels; the canvas is already scaled for the device). */
export type Scene = {
  draw: (ctx: CanvasRenderingContext2D, f: Frame) => void
  /** Forget transient state (particles, smoothing) after a seek or a song change. */
  reset: () => void
}

export const SCENES = ["orb", "lanes"] as const
export type SceneId = (typeof SCENES)[number]
export const SCENE_LABEL: Record<SceneId, string> = { orb: "Orb", lanes: "Lanes" }

/** At most `perSecond` flashes, so strobing never exceeds safe rates whatever the music does. */
export function flashLimiter(perSecond = 3) {
  let last = -Infinity
  return (now: number) => {
    if (now - last < 1 / perSecond) return false
    last = now
    return true
  }
}

/** Exponential smoothing factor for a time constant, frame-rate independent. */
export const ease = (dt: number, tau: number) => 1 - Math.exp(-dt / Math.max(1e-3, tau))
