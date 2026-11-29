import type { StemName } from "@/lib/api"
import { SECTION_KINDS, splitChord, type SectionKind } from "@/player/analysis"
import { STEM_NAMES } from "@/player/mixer"

/** A colour as OKLCH parts, so scenes can change its alpha and lightness per frame. */
export type Lch = { l: number; c: number; h: number }

export const css = (k: Lch, alpha = 1) => `oklch(${k.l.toFixed(3)} ${k.c.toFixed(3)} ${k.h.toFixed(1)} / ${alpha.toFixed(3)})`
export const lighten = (k: Lch, dl: number, dc = 0): Lch => ({ l: Math.min(1, Math.max(0, k.l + dl)), c: Math.max(0, k.c + dc), h: k.h })
/** Mix two colours (hue the short way round). */
export function mix(a: Lch, b: Lch, t: number): Lch {
  let dh = b.h - a.h
  if (dh > 180) dh -= 360
  if (dh < -180) dh += 360
  return { l: a.l + (b.l - a.l) * t, c: a.c + (b.c - a.c) * t, h: (a.h + dh * t + 360) % 360 }
}

export function parseLch(value: string): Lch | null {
  const m = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)/.exec(value)
  if (!m) return null
  return { l: Number(m[1]) / (m[2] ? 100 : 1), c: Number(m[3]), h: Number(m[4]) }
}

export type Palette = {
  background: Lch
  foreground: Lch
  stems: Record<StemName, Lch>
  sections: Record<SectionKind, Lch>
  /** Colour of the time before any section, and of songs without sections. */
  neutral: Lch
}

const FALLBACK: Lch = { l: 0.75, c: 0.1, h: 220 }

/** Reads the theme tokens (index.css) once; colours on the canvas come from the same tokens as the rest of the app. */
export function readPalette(el: Element = document.documentElement): Palette {
  const style = getComputedStyle(el)
  const token = (name: string, fallback: Lch = FALLBACK) => parseLch(style.getPropertyValue(name)) ?? fallback
  const stems = Object.fromEntries(STEM_NAMES.map((n) => [n, token(`--stem-${n}`)])) as Record<StemName, Lch>
  const neutral = token("--primary")
  const sections = Object.fromEntries(SECTION_KINDS.map((k) => [k, k === "silence" ? lighten(neutral, -0.3, -0.08) : token(`--section-${k}`)])) as Record<SectionKind, Lch>
  return {
    background: token("--visualizer-bg", { l: 0.12, c: 0.02, h: 260 }),
    foreground: token("--foreground", { l: 0.96, c: 0.006, h: 250 }),
    stems,
    sections,
    neutral,
  }
}

/** Order of the roots round the circle of fifths, so related keys get neighbouring hues. */
const FIFTHS = ["C", "G", "D", "A", "E", "B", "Gb", "Db", "Ab", "Eb", "Bb", "F"]
const ENHARMONIC: Record<string, string> = { "C#": "Db", "D#": "Eb", "F#": "Gb", "G#": "Ab", "A#": "Bb", Cb: "B", Fb: "E", "E#": "F", "B#": "C" }

/** Position of a chord's root on the circle of fifths (0 = C, 1 = G, ...), or -1 for no chord. */
export function fifthsIndex(label: string | null): number {
  if (!label || label === "N") return -1
  const { root } = splitChord(label)
  return FIFTHS.indexOf(ENHARMONIC[root] ?? root)
}

/**
 * The chord's tint: its root's place on the circle of fifths picks the hue, so a I-IV-V moves through neighbouring
 * colours and a key change shifts the whole palette. Minor chords are darker and cooler, diminished and augmented ones
 * greyer, sevenths a little richer. Null for no chord.
 */
export function chordColor(label: string | null): Lch | null {
  const i = fifthsIndex(label)
  if (i < 0) return null
  const { suffix } = splitChord(label!)
  const minor = /^m(?!aj)/.test(suffix)
  const unstable = /dim|aug|b5/.test(suffix)
  const seventh = /7|6/.test(suffix)
  let l = 0.8
  let c = 0.14
  if (minor) {
    l -= 0.07
    c -= 0.02
  }
  if (unstable) c *= 0.5
  if (seventh) c += 0.02
  return { l, c, h: (i * 30 + 20) % 360 }
}
