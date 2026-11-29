import type { DrumKind } from "@/player/analysis"
import { SPECTRUM_BINS } from "@/player/visualizer/levels"
import { chordColor, css, lighten, mix, type Lch } from "@/player/visualizer/palette"
import { ease, type Frame, type Scene } from "@/player/visualizer/scene"

/**
 * The Orb: one centred body that the whole band plays. From the middle out: the beat core and its bar clock, the bass
 * ring, the radial spectrum of the other instruments tinted by the chord, and the vocal contour. Drum hits (exact,
 * from the transcription) set off shapes: kick a shockwave, snare a burst, hi-hat sparks, toms side arcs, cymbals a
 * shimmering halo. The section colours the light around it, and the light swells ahead of a louder part.
 */

type Effect = { kind: DrumKind; born: number; life: number; angle: number; spread: number; x: number; y: number; vx: number; vy: number; size: number }
type Mote = { a: number; r: number; speed: number; size: number }

const MAX_EFFECTS = 320
const BLOB_POINTS = 96
const TAU = Math.PI * 2

export function createOrbScene(): Scene {
  const effects: Effect[] = []
  const motes: Mote[] = Array.from({ length: 70 }, () => ({ a: Math.random() * TAU, r: Math.random(), speed: 0.02 + Math.random() * 0.05, size: 0.5 + Math.random() * 1.4 }))
  let wash: Lch | null = null
  let tint: Lch | null = null
  let spin = 0
  let punch = 0
  let flash = 0
  let tomSide = 1
  const blob = new Float32Array(BLOB_POINTS)

  const spawn = (e: Omit<Effect, "x" | "y" | "vx" | "vy" | "size" | "angle" | "spread"> & Partial<Effect>) => {
    if (effects.length >= MAX_EFFECTS) effects.shift()
    effects.push({ x: 0, y: 0, vx: 0, vy: 0, size: 1, angle: 0, spread: 0, ...e })
  }

  const draw = (ctx: CanvasRenderingContext2D, f: Frame) => {
    const { width: w, height: h, moment: m, levels, palette: p, dt, now, reducedMotion: calm } = f
    const S = Math.min(w, h)
    const cx = w / 2
    const cy = h * (w > h ? 0.47 : 0.37)
    const R = S * (w > h ? 0.25 : 0.27)

    // Colours follow the section and chord, gliding rather than cutting.
    const target = m.section ? p.sections[m.section.kind] : p.neutral
    wash = wash ? mix(wash, target, ease(dt, 1.2)) : target
    const chordTarget = chordColor(m.chord) ?? lighten(p.stems.other, 0, -0.04)
    tint = tint ? mix(tint, chordTarget, ease(dt, 0.25)) : chordTarget

    const vocals = levels.vocals
    const bass = levels.bass
    const other = levels.other
    const drums = levels.drums

    // Drum hits this frame.
    for (const hit of f.hits) {
      if (hit.kind === "kick") {
        punch = Math.min(1, punch + 0.8)
        if (!calm) spawn({ kind: "kick", born: now, life: 0.9 })
      } else if (hit.kind === "snare") {
        if (!calm) {
          spawn({ kind: "snare", born: now, life: 0.45, angle: Math.random() * TAU })
          if (f.allowFlash()) flash = 1
        }
      } else if (hit.kind === "hihat") {
        if (!calm) {
          const n = 3 + Math.floor(Math.random() * 3)
          for (let i = 0; i < n; i++) {
            const a = Math.random() * TAU
            const v = S * (0.08 + Math.random() * 0.12)
            spawn({ kind: "hihat", born: now, life: 0.35 + Math.random() * 0.25, x: cx + Math.cos(a) * R * 1.12, y: cy + Math.sin(a) * R * 1.12, vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: 0.8 + Math.random() * 1.4 })
          }
        }
      } else if (hit.kind === "tom") {
        tomSide = -tomSide
        if (!calm) spawn({ kind: "tom", born: now, life: 0.6, angle: tomSide > 0 ? 0 : Math.PI, spread: 0.6 })
      } else if (!calm) spawn({ kind: "cymbal", born: now, life: 1.8 })
    }
    punch *= Math.exp(-dt * 7)
    flash *= Math.exp(-dt * 10)
    const breathe = calm ? 0 : punch * 0.05

    // Background: night sky, then the section's light, brighter with the music and ahead of a build.
    ctx.fillStyle = css(p.background)
    ctx.fillRect(0, 0, w, h)
    const glow = 0.1 + 0.32 * m.energy + 0.18 * m.rising + 0.1 * punch
    const bg = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, Math.hypot(w, h) * 0.62)
    bg.addColorStop(0, css(lighten(wash, -0.05), glow))
    bg.addColorStop(0.45, css(lighten(wash, -0.25, -0.03), glow * 0.45))
    bg.addColorStop(1, css(p.background, 0))
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, w, h)
    // A second, chord-coloured light circling once per bar.
    const tintAngle = m.barPhase * TAU - Math.PI / 2
    const tx = cx + Math.cos(tintAngle) * R * 0.9
    const ty = cy + Math.sin(tintAngle) * R * 0.9
    const tg = ctx.createRadialGradient(tx, ty, 0, tx, ty, R * 2.2)
    tg.addColorStop(0, css(tint, 0.1 + 0.12 * other.level))
    tg.addColorStop(1, css(tint, 0))
    ctx.fillStyle = tg
    ctx.fillRect(0, 0, w, h)
    if (flash > 0.01) {
      ctx.fillStyle = css(p.foreground, flash * 0.05)
      ctx.fillRect(0, 0, w, h)
    }

    // Drifting motes for depth; they stream outward faster when the music is loud.
    const drift = calm ? 0.2 : 0.4 + 2.2 * m.energy
    ctx.fillStyle = css(p.foreground, 0.35)
    for (const mo of motes) {
      mo.r += mo.speed * drift * dt
      if (mo.r > 1) {
        mo.r = 0.05
        mo.a = Math.random() * TAU
      }
      const rr = R * 1.2 + mo.r * S * 0.8
      const alpha = Math.min(1, mo.r * 3) * (1 - mo.r)
      ctx.globalAlpha = alpha * (0.3 + 0.7 * m.energy)
      ctx.beginPath()
      ctx.arc(cx + Math.cos(mo.a) * rr, cy + Math.sin(mo.a) * rr, mo.size, 0, TAU)
      ctx.fill()
    }
    ctx.globalAlpha = 1

    // The build: a faint ring pulling inward as a louder part approaches.
    if (m.rising > 0.05) {
      ctx.strokeStyle = css(lighten(target, 0.05), m.rising * 0.35)
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(cx, cy, R * (1.9 - 0.4 * m.beatPhase), 0, TAU)
      ctx.stroke()
    }

    ctx.save()
    ctx.translate(cx, cy)
    ctx.scale(1 + breathe, 1 + breathe)

    // Kick shockwaves, behind everything else.
    for (const e of effects) {
      if (e.kind !== "kick") continue
      const age = (now - e.born) / e.life
      const r = R * 0.3 + (S * 0.75) * easeOut(age)
      ctx.strokeStyle = css(lighten(p.stems.drums, 0.05), (1 - age) * 0.45)
      ctx.lineWidth = Math.max(1, S * 0.025 * (1 - age))
      ctx.beginPath()
      ctx.arc(0, 0, r, 0, TAU)
      ctx.stroke()
    }

    // Bass: a thick ring that swells with the low end, with a slow three-lobed wobble.
    spin += dt * (0.05 + 0.25 * other.level)
    const bassR = R * (0.38 + 0.1 * bass.low)
    const bassW = S * (0.005 + 0.02 * bass.level)
    ringPath(ctx, bassR, (a) => 1 + 0.04 * bass.low * Math.sin(a * 3 + spin * 2))
    ctx.strokeStyle = css(p.stems.bass, 0.08 + 0.18 * bass.level)
    ctx.lineWidth = bassW * 3
    ctx.stroke()
    ctx.strokeStyle = css(lighten(p.stems.bass, 0.06), 0.35 + 0.6 * bass.level)
    ctx.lineWidth = bassW
    ctx.stroke()

    // Other instruments: a radial spectrum, mirrored left/right, in the chord's colour, turning slowly.
    const specIn = bassR + bassW * 1.5 + R * 0.05
    const specLen = R * 0.45
    const bars = SPECTRUM_BINS * 2
    ctx.lineCap = "round"
    ctx.lineWidth = Math.max(1.5, ((TAU * specIn) / bars) * 0.45)
    const spec = other.spectrum
    const hue = mix(p.stems.other, tint, 0.7)
    for (let i = 0; i < bars; i++) {
      const bin = i < SPECTRUM_BINS ? i : bars - 1 - i
      const v = spec[Math.min(SPECTRUM_BINS - 1, Math.floor(bin * 0.85) + 2)]
      if (v < 0.02) continue
      const a = (i / bars) * TAU + spin - Math.PI / 2
      const len = specLen * v * v
      ctx.strokeStyle = css(lighten(hue, v * 0.1), 0.25 + 0.7 * v)
      ctx.beginPath()
      ctx.moveTo(Math.cos(a) * specIn, Math.sin(a) * specIn)
      ctx.lineTo(Math.cos(a) * (specIn + len), Math.sin(a) * (specIn + len))
      ctx.stroke()
    }

    // Vocals: a soft closed contour that the voice pushes outward; almost gone when no one sings.
    const vocalR = specIn + specLen * 0.55 + R * 0.1
    const vs = vocals.spectrum
    for (let i = 0; i < BLOB_POINTS; i++) {
      const half = i < BLOB_POINTS / 2 ? i : BLOB_POINTS - 1 - i
      const bin = 16 + Math.floor((half / (BLOB_POINTS / 2)) * 34)
      const wave = calm ? 0 : 0.25 * Math.sin(i * 0.5 + now * 1.7) * Math.sin(i * 0.23 - now * 1.1)
      const goal = vocals.level * (0.4 + vs[bin] * 0.9 + wave * vocals.level)
      blob[i] += (goal - blob[i]) * ease(dt, 0.07)
    }
    if (vocals.level > 0.01 || blob.some((v) => v > 0.01)) {
      ctx.beginPath()
      for (let i = 0; i <= BLOB_POINTS; i++) {
        const j = i % BLOB_POINTS
        const k = (i + 1) % BLOB_POINTS
        const a0 = (j / BLOB_POINTS) * TAU - Math.PI / 2
        const a1 = (k / BLOB_POINTS) * TAU - Math.PI / 2
        const r0 = vocalR + R * 0.22 * blob[j]
        const r1 = vocalR + R * 0.22 * blob[k]
        const x0 = Math.cos(a0) * r0
        const y0 = Math.sin(a0) * r0
        const mx = (x0 + Math.cos(a1) * r1) / 2
        const my = (y0 + Math.sin(a1) * r1) / 2
        if (i === 0) ctx.moveTo(mx, my)
        else ctx.quadraticCurveTo(x0, y0, mx, my)
      }
      ctx.closePath()
      const strength = Math.min(1, vocals.level * 2.2)
      ctx.fillStyle = css(p.stems.vocals, 0.02 + 0.05 * strength)
      ctx.fill()
      ctx.strokeStyle = css(lighten(p.stems.vocals, 0.06), 0.15 + 0.75 * strength)
      ctx.lineWidth = 1.5 + 2.5 * strength
      ctx.stroke()
      // A faint echo just outside, so the voice reads as a glow rather than a line.
      ctx.strokeStyle = css(p.stems.vocals, 0.08 * strength)
      ctx.lineWidth = 10 + 14 * strength
      ctx.stroke()
    }

    // Drum shapes in front.
    const rim = vocalR + R * 0.1
    for (const e of effects) {
      const age = (now - e.born) / e.life
      if (age >= 1) continue
      if (e.kind === "snare") {
        const r = rim * (0.85 + 0.45 * easeOut(age))
        ctx.strokeStyle = css(lighten(p.stems.drums, 0.1), (1 - age) * 0.8)
        ctx.lineWidth = 2 + 4 * (1 - age)
        ctx.beginPath()
        ctx.arc(0, 0, r, 0, TAU)
        ctx.stroke()
        ctx.lineWidth = 2
        for (let s = 0; s < 10; s++) {
          const a = e.angle + (s / 10) * TAU
          const r0 = r + S * 0.01
          const r1 = r0 + S * 0.05 * (1 - age)
          ctx.beginPath()
          ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0)
          ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1)
          ctx.stroke()
        }
      } else if (e.kind === "tom") {
        const r = rim * (1 + 0.35 * easeOut(age))
        ctx.strokeStyle = css(mix(p.stems.drums, p.stems.bass, 0.35), (1 - age) * 0.85)
        ctx.lineWidth = S * 0.012 * (1 - age) + 1.5
        ctx.beginPath()
        ctx.arc(0, 0, r, e.angle - e.spread, e.angle + e.spread)
        ctx.stroke()
      } else if (e.kind === "cymbal") {
        const r = rim * (1.2 + 0.3 * age)
        const n = 64
        ctx.fillStyle = css(lighten(p.stems.drums, 0.12, -0.05), (1 - age) * 0.7)
        for (let s = 0; s < n; s++) {
          const a = (s / n) * TAU + age * 0.6
          const flick = 0.5 + 0.5 * Math.sin(s * 12.9898 + now * 30)
          ctx.globalAlpha = flick
          ctx.beginPath()
          ctx.arc(Math.cos(a) * r, Math.sin(a) * r, 0.8 + flick, 0, TAU)
          ctx.fill()
        }
        ctx.globalAlpha = 1
      }
    }

    // Beat core and the bar clock.
    const pulse = m.hasBeats ? Math.exp(-m.beatPhase * 5) * (m.downbeat ? 1 : 0.55) : 0.3 + 0.3 * Math.sin(now * 2)
    const coreR = R * (0.09 + (calm ? 0.01 : 0.04) * pulse + 0.03 * drums.level)
    const core = ctx.createRadialGradient(0, 0, 0, 0, 0, coreR * 2.2)
    core.addColorStop(0, css(lighten(target, 0.15), 0.95))
    core.addColorStop(0.45, css(target, 0.5 + 0.4 * pulse))
    core.addColorStop(1, css(target, 0))
    ctx.fillStyle = core
    ctx.beginPath()
    ctx.arc(0, 0, coreR * 2.2, 0, TAU)
    ctx.fill()
    const count = Math.max(1, Math.min(16, m.beatsPerBar))
    const clockR = R * 0.24
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU - Math.PI / 2
      const lit = m.beatInBar > 0 && i < m.beatInBar
      const current = i === m.beatInBar - 1
      ctx.fillStyle = css(current ? lighten(target, 0.15) : p.foreground, current ? 0.95 : lit ? 0.55 : 0.18)
      ctx.beginPath()
      ctx.arc(Math.cos(a) * clockR, Math.sin(a) * clockR, R * (current ? 0.022 + 0.012 * pulse : 0.016), 0, TAU)
      ctx.fill()
    }
    ctx.restore()

    // Hi-hat sparks fly in screen space.
    for (const e of effects) {
      if (e.kind !== "hihat") continue
      const age = (now - e.born) / e.life
      if (age >= 1) continue
      e.x += e.vx * dt
      e.y += e.vy * dt
      ctx.fillStyle = css(lighten(mix(p.stems.drums, p.foreground, 0.5), 0.05), (1 - age) * 0.9)
      ctx.beginPath()
      ctx.arc(e.x, e.y, e.size * (1 - age * 0.5), 0, TAU)
      ctx.fill()
    }

    for (let i = effects.length - 1; i >= 0; i--) if (now - effects[i].born > effects[i].life) effects.splice(i, 1)
  }

  return {
    draw,
    reset() {
      effects.length = 0
      blob.fill(0)
      punch = 0
      flash = 0
    },
  }
}

const easeOut = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3

/** A closed ring of radius `r` scaled per angle by `shape`. */
function ringPath(ctx: CanvasRenderingContext2D, r: number, shape: (a: number) => number) {
  ctx.beginPath()
  const n = 72
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * TAU
    const rr = r * shape(a)
    if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr)
    else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr)
  }
  ctx.closePath()
}
