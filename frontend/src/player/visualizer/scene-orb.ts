import { chordColor, css, mix, type Lch } from "@/player/visualizer/palette"
import { ease, type Frame, type Scene } from "@/player/visualizer/scene"

/**
 * The Orb, drawn like an instrument dial: hairlines, near-monochrome ink, colour only as accents, glow on three lines.
 * From the centre out: the beat core, the bar clock with its sweeping hand, the bass as a live oscilloscope trace,
 * the other instruments as a spectrum "minute track", the voice as a stack of contour lines, and the song bezel (every
 * bar a tick, the sections as longer ticks, the part playing in the accent colour, a notch at the playhead). Drum hits
 * mark the dial with eased hairline gestures. No words: the picture carries it.
 */

const TAU = Math.PI * 2
const TOP = -Math.PI / 2
const TICKS = 120
const CONTOUR_POINTS = 128
const ECHOES = 3

type Mark = { kind: "kick" | "snare" | "hihat" | "tom" | "cymbal"; born: number; life: number; angle: number }

/** Small deterministic PRNG, so decoration is placed the same way every time and nothing flickers. */
function seeded(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const easeOut = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3
/** Colour as a quieter accent: a touch lighter, less chroma. */
const soften = (c: Lch, k = 0.65): Lch => ({ l: Math.min(0.92, c.l + 0.05), c: c.c * k, h: c.h })

/** A 128 px tile of seeded grain, drawn faintly over the picture for a printed finish (and no gradient banding). */
function grainTile(): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null
  const c = document.createElement("canvas")
  c.width = c.height = 128
  const g = c.getContext("2d")
  if (!g) return null
  const img = g.createImageData(128, 128)
  const rnd = seeded(7)
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.floor(rnd() * 255)
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v
    img.data[i + 3] = 255
  }
  g.putImageData(img, 0, 0)
  return c
}

export function createOrbScene(): Scene {
  const marks: Mark[] = []
  const bass = new Float32Array(256)
  const contour = Array.from({ length: ECHOES + 1 }, () => new Float32Array(CONTOUR_POINTS))
  const tile = grainTile()
  let grain: CanvasPattern | null = null
  let grainFor: CanvasRenderingContext2D | null = null
  let accent: Lch | null = null
  let tint: Lch | null = null
  let rotation = 0
  let punch = 0
  let voice = 0
  let lastBar = -2
  let barEcho = -Infinity
  let hitCount = 0
  let tomSide = 1

  const draw = (ctx: CanvasRenderingContext2D, f: Frame) => {
    const { width: w, height: h, moment: m, levels, palette: p, dt, now, pixelRatio, reducedMotion: calm, timeline: tl } = f
    const hair = (n: number) => Math.max(1 / pixelRatio, n)
    const ink = (a: number) => css(p.foreground, a)
    const S = Math.min(w, h)
    const cx = w / 2
    const cy = h / 2
    const R = Math.min(S * 0.38, Math.max(w, h) * 0.3)

    accent = mix(accent ?? p.neutral, soften(m.section ? p.sections[m.section.kind] : p.neutral, 0.8), ease(dt, 1.2))
    tint = mix(tint ?? p.stems.other, soften(chordColor(m.chord) ?? p.stems.other, 0.8), ease(dt, 0.3))
    const bassInk = soften(p.stems.bass)
    const voiceInk = soften(p.stems.vocals)

    // Drum hits become marks; placement is seeded by the hit's number, never random per frame.
    for (const hit of f.hits) {
      const rnd = seeded(++hitCount * 2654435761)
      if (hit.kind === "kick") punch = 1
      if (calm) continue
      if (hit.kind === "tom") tomSide = -tomSide
      const angle = hit.kind === "tom" ? (tomSide > 0 ? 0 : Math.PI) : rnd() * TAU
      const life = { kick: 0.85, snare: 0.5, hihat: 0.3, tom: 0.55, cymbal: 1.6 }[hit.kind]
      if (marks.length > 120) marks.shift()
      marks.push({ kind: hit.kind, born: now, life, angle })
    }
    // Reduced motion also stops marks already under way.
    if (calm) marks.length = 0
    punch *= Math.exp(-dt * 8)
    if (m.barIndex !== lastBar) {
      if (m.hasBeats && lastBar !== -2) barEcho = now
      lastBar = m.barIndex
    }

    // Ground: ink-black, one quiet wash of the section colour, a vignette.
    ctx.globalCompositeOperation = "source-over"
    ctx.fillStyle = css(p.background)
    ctx.fillRect(0, 0, w, h)
    const washA = 0.05 + 0.07 * m.energy + 0.04 * m.rising
    const wash = ctx.createRadialGradient(cx, cy, 0, cx, cy, S * 0.95)
    wash.addColorStop(0, css(accent, washA))
    wash.addColorStop(0.6, css(accent, washA * 0.3))
    wash.addColorStop(1, css(accent, 0))
    ctx.fillStyle = wash
    ctx.fillRect(0, 0, w, h)

    ctx.save()
    ctx.translate(cx, cy)
    const scale = 1 + (calm ? 0 : 0.012 * punch)
    ctx.scale(scale, scale)
    ctx.lineCap = "round"

    // Song bezel.
    const rz = R * 1.06
    const progress = tl.duration > 0 ? Math.min(1, Math.max(0, f.t / tl.duration)) : 0
    const angleAt = (time: number) => TOP + (time / Math.max(1e-3, tl.duration)) * TAU
    ctx.lineWidth = hair(0.5)
    ctx.strokeStyle = ink(0.12)
    circle(ctx, rz)
    ctx.stroke()
    if (progress > 0) {
      ctx.lineWidth = hair(1)
      ctx.strokeStyle = ink(0.32)
      ctx.beginPath()
      ctx.arc(0, 0, rz, TOP, TOP + progress * TAU)
      ctx.stroke()
    }
    if (tl.duration > 0) {
      const sectionStarts = new Set(tl.sections.map((s) => Math.round(s.start * 10)))
      // Bar ticks, batched by brightness.
      for (const past of [true, false]) {
        ctx.beginPath()
        for (const b of tl.bars) {
          if (b > tl.duration || (b <= f.t) !== past || sectionStarts.has(Math.round(b * 10))) continue
          radial(ctx, angleAt(b), rz + 2, rz + 5)
        }
        ctx.lineWidth = hair(0.5)
        ctx.strokeStyle = ink(past ? 0.3 : 0.12)
        ctx.stroke()
      }
      for (const s of tl.sections) {
        if (s.start <= 0.05) continue
        ctx.beginPath()
        radial(ctx, angleAt(s.start), rz - 4, rz + 10)
        ctx.lineWidth = hair(1)
        ctx.strokeStyle = ink(s.start <= f.t ? 0.6 : 0.3)
        ctx.stroke()
      }
      if (m.section) {
        ctx.beginPath()
        ctx.arc(0, 0, rz, angleAt(m.section.start), angleAt(m.section.end))
        ctx.lineWidth = hair(1.5)
        ctx.strokeStyle = css(accent, 0.75)
        ctx.stroke()
      }
      // The playhead notch.
      const pa = TOP + progress * TAU
      ctx.beginPath()
      radial(ctx, pa, rz - 7, rz + 13)
      ctx.lineWidth = hair(1)
      ctx.strokeStyle = ink(0.9)
      ctx.stroke()
      ctx.fillStyle = ink(0.95)
      ctx.beginPath()
      ctx.arc(Math.cos(pa) * (rz + 13), Math.sin(pa) * (rz + 13), 1.6, 0, TAU)
      ctx.fill()
    }

    // The voice: a crisp contour with three lagging echoes inside it, like lines on a relief map.
    const rv = R * 0.84
    const vs = levels.vocals.spectrum
    voice += (Math.min(1, levels.vocals.level * 2.5) - voice) * ease(dt, 0.12)
    const main = contour[0]
    for (let i = 0; i < CONTOUR_POINTS; i++) {
      const half = i < CONTOUR_POINTS / 2 ? i : CONTOUR_POINTS - 1 - i
      const bin = 14 + Math.floor((half / (CONTOUR_POINTS / 2)) * 36)
      const goal = levels.vocals.level * (0.25 + 0.95 * vs[bin])
      main[i] += (goal - main[i]) * ease(dt, 0.06)
    }
    for (let k = 1; k <= ECHOES; k++) {
      const src = contour[k - 1]
      const dst = contour[k]
      const lag = ease(dt, 0.09 + 0.05 * k)
      for (let i = 0; i < CONTOUR_POINTS; i++) dst[i] += (src[i] - dst[i]) * lag
    }
    if (voice > 0.01) {
      for (let k = ECHOES; k >= 0; k--) {
        smoothClosed(ctx, CONTOUR_POINTS, (i) => rv - k * 5 + R * 0.16 * contour[k][i])
        const a = voice * [0.9, 0.32, 0.18, 0.09][k]
        if (k === 0) glow(ctx, voiceInk, a, hair(1), 10)
        ctx.lineWidth = hair(k === 0 ? 1 : 0.5)
        ctx.strokeStyle = css(k === 0 ? voiceInk : mix(voiceInk, p.foreground, 0.3), a)
        ctx.stroke()
      }
    }

    // Spectrum track: a fixed graduated scale, with the other instruments' spectrum rising out of it.
    const r1 = R * 0.5
    const reach = R * 0.24
    rotation += ((m.barIndex >= 0 ? m.barIndex : 0) * (TAU / TICKS) - rotation) * ease(dt, 0.35)
    ctx.beginPath()
    for (let i = 0; i < TICKS; i++) radial(ctx, TOP + (i / TICKS) * TAU + rotation, r1, r1 + (i % 5 === 0 ? 6 : 3))
    ctx.lineWidth = hair(0.5)
    ctx.strokeStyle = ink(0.2)
    ctx.stroke()
    const spec = levels.other.spectrum
    ctx.lineWidth = hair(1)
    for (let i = 0; i < TICKS; i++) {
      const half = i < TICKS / 2 ? i : TICKS - 1 - i
      const v = spec[Math.min(spec.length - 1, 2 + Math.floor((half / (TICKS / 2)) * 52))]
      if (v < 0.04) continue
      const a = TOP + (i / TICKS) * TAU + rotation
      ctx.beginPath()
      radial(ctx, a, r1 + 9, r1 + 9 + reach * v ** 1.6)
      ctx.strokeStyle = css(mix(p.foreground, tint, Math.min(1, v * 1.2)), 0.12 + 0.6 * v)
      ctx.stroke()
    }

    // Bass: a live oscilloscope trace round a faint reference circle.
    const rb = R * 0.36
    const wave = levels.bass.waveform
    for (let i = 0; i < bass.length; i++) bass[i] += (wave[i] - bass[i]) * ease(dt, 0.03)
    ctx.lineWidth = hair(0.5)
    ctx.strokeStyle = ink(0.07)
    circle(ctx, rb)
    ctx.stroke()
    // Kept inside its own band, between the bar clock and the spectrum track.
    const room = R * 0.1
    smoothClosed(ctx, bass.length, (i) => rb + room * Math.tanh(bass[i] * 1.6))
    const bassA = 0.3 + 0.65 * Math.min(1, levels.bass.level * 1.8)
    glow(ctx, bassInk, bassA * 0.6, hair(1), 12)
    ctx.lineWidth = hair(1)
    ctx.strokeStyle = css(bassInk, bassA)
    ctx.stroke()

    // Bar clock: beat ticks and a sweeping hand with a fading trail.
    const rc = R * 0.2
    const beats = Math.max(1, Math.min(16, m.beatsPerBar))
    ctx.lineWidth = hair(0.5)
    ctx.strokeStyle = ink(0.12)
    circle(ctx, rc)
    ctx.stroke()
    for (let i = 0; i < beats; i++) {
      ctx.beginPath()
      radial(ctx, TOP + (i / beats) * TAU, rc - 5, rc)
      ctx.lineWidth = hair(i === 0 ? 1.5 : 1)
      ctx.strokeStyle = ink(m.beatInBar > 0 && i < m.beatInBar ? 0.85 : 0.22)
      ctx.stroke()
    }
    const hand = TOP + m.barPhase * TAU
    const trail = 14
    for (let k = 0; k < trail; k++) {
      const a0 = hand - ((k + 1) / trail) * 1.1
      const a1 = hand - (k / trail) * 1.1
      ctx.beginPath()
      ctx.arc(0, 0, rc, a0, a1)
      ctx.lineWidth = hair(1.5)
      ctx.strokeStyle = css(accent, 0.55 * (1 - k / trail) ** 2)
      ctx.stroke()
    }
    ctx.beginPath()
    radial(ctx, hand, rc * 0.42, rc + 3)
    glow(ctx, accent, 0.7, hair(1.5), 8)
    ctx.lineWidth = hair(1.5)
    ctx.strokeStyle = css(accent, 0.95)
    ctx.stroke()
    ctx.fillStyle = css(accent, 1)
    ctx.beginPath()
    ctx.arc(Math.cos(hand) * (rc + 3), Math.sin(hand) * (rc + 3), 2, 0, TAU)
    ctx.fill()

    // Core: a precise disc whose brightness, not size, follows the beat; the downbeat leaves an echo ring.
    const pulse = m.hasBeats ? Math.exp(-m.beatPhase * 6) * (m.downbeat ? 1 : 0.6) : 0.3 + 0.2 * Math.sin(now * 1.5)
    const r0 = R * 0.05 * (1 + 0.03 * pulse)
    const core = ctx.createRadialGradient(0, 0, 0, 0, 0, r0)
    core.addColorStop(0, ink(0.35 + 0.6 * pulse))
    core.addColorStop(1, css(accent, 0.25 + 0.5 * pulse))
    ctx.fillStyle = core
    ctx.beginPath()
    ctx.arc(0, 0, r0, 0, TAU)
    ctx.fill()
    ctx.lineWidth = hair(0.75)
    ctx.strokeStyle = ink(0.3)
    circle(ctx, r0 * 1.7)
    ctx.stroke()
    const echo = (now - barEcho) / 0.7
    if (!calm && echo < 1) {
      ctx.lineWidth = hair(0.75)
      ctx.strokeStyle = css(accent, (1 - echo) * 0.6)
      circle(ctx, r0 * 1.7 + 12 * easeOut(echo))
      ctx.stroke()
    }

    // Drum marks.
    for (const k of marks) {
      const age = (now - k.born) / k.life
      if (age >= 1) continue
      if (k.kind === "kick") {
        ctx.lineWidth = hair(1.5 - age)
        ctx.strokeStyle = ink((1 - age) ** 2 * 0.45)
        circle(ctx, r0 * 2 + (rz - r0 * 2) * easeOut(age))
        ctx.stroke()
      } else if (k.kind === "snare") {
        const base = rv + R * 0.18 + 10 * easeOut(age)
        ctx.beginPath()
        for (let s = 0; s < 12; s++) radial(ctx, k.angle + (s / 12) * TAU, base, base + 6 * (1 - age))
        ctx.lineWidth = hair(1)
        ctx.strokeStyle = ink((1 - age) * 0.6)
        ctx.stroke()
      } else if (k.kind === "hihat") {
        ctx.beginPath()
        for (let s = -1; s <= 1; s++) radial(ctx, k.angle + s * 0.022, rz + 15, rz + 19)
        ctx.lineWidth = hair(0.75)
        ctx.strokeStyle = ink((1 - age) * 0.75)
        ctx.stroke()
      } else if (k.kind === "tom") {
        ctx.beginPath()
        ctx.arc(0, 0, rz + 6 + 4 * easeOut(age), k.angle - 0.26, k.angle + 0.26)
        ctx.lineWidth = hair(1)
        ctx.strokeStyle = ink((1 - age) * 0.55)
        ctx.stroke()
      } else {
        const n = 180
        const rr = rz + 24
        for (let s = 0; s < n; s++) {
          const shimmer = 0.5 + 0.5 * Math.sin(s * 2.399 + now * 5 + k.angle)
          ctx.fillStyle = ink((1 - age) * 0.45 * shimmer)
          const a = (s / n) * TAU
          ctx.fillRect(Math.cos(a) * rr - 0.5, Math.sin(a) * rr - 0.5, 1, 1)
        }
      }
    }
    for (let i = marks.length - 1; i >= 0; i--) if (now - marks[i].born > marks[i].life) marks.splice(i, 1)
    ctx.restore()

    // Vignette and grain finish.
    const vig = ctx.createRadialGradient(cx, cy, S * 0.45, cx, cy, Math.hypot(w, h) * 0.6)
    vig.addColorStop(0, css(p.background, 0))
    vig.addColorStop(1, css(p.background, 0.7))
    ctx.fillStyle = vig
    ctx.fillRect(0, 0, w, h)
    if (tile) {
      if (grainFor !== ctx) {
        grain = ctx.createPattern(tile, "repeat")
        grainFor = ctx
      }
      if (grain) {
        ctx.globalAlpha = 0.035
        ctx.fillStyle = grain
        ctx.fillRect(0, 0, w, h)
        ctx.globalAlpha = 1
      }
    }
  }

  return {
    draw,
    reset() {
      marks.length = 0
      punch = 0
      voice = 0
      bass.fill(0)
      for (const c of contour) c.fill(0)
    },
  }
}

function circle(ctx: CanvasRenderingContext2D, r: number) {
  ctx.beginPath()
  ctx.arc(0, 0, Math.max(0, r), 0, TAU)
}

/** Adds a radial line segment at `angle` from radius `r0` to `r1` to the current path. */
function radial(ctx: CanvasRenderingContext2D, angle: number, r0: number, r1: number) {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  ctx.moveTo(c * r0, s * r0)
  ctx.lineTo(c * r1, s * r1)
}

/** A smooth closed curve through `n` points round the centre, starting at the top (midpoint quadratic curves). */
function smoothClosed(ctx: CanvasRenderingContext2D, n: number, radius: (i: number) => number) {
  const pt = (i: number) => {
    const j = ((i % n) + n) % n
    const a = TOP + (j / n) * TAU
    const r = radius(j)
    return [Math.cos(a) * r, Math.sin(a) * r] as const
  }
  ctx.beginPath()
  for (let i = 0; i <= n; i++) {
    const [x0, y0] = pt(i)
    const [x1, y1] = pt(i + 1)
    const mx = (x0 + x1) / 2
    const my = (y0 + y1) / 2
    if (i === 0) ctx.moveTo(mx, my)
    else ctx.quadraticCurveTo(x0, y0, mx, my)
  }
  ctx.closePath()
}

/** Strokes the current path once as a soft additive glow (the crisp line is drawn after by the caller). */
function glow(ctx: CanvasRenderingContext2D, color: Lch, alpha: number, width: number, blur: number) {
  if (alpha <= 0.01) return
  ctx.save()
  ctx.globalCompositeOperation = "lighter"
  ctx.shadowColor = css(color, Math.min(1, alpha))
  ctx.shadowBlur = blur
  ctx.lineWidth = width * 2
  ctx.strokeStyle = css(color, alpha * 0.35)
  ctx.stroke()
  ctx.restore()
}
