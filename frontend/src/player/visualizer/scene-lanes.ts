import type { StemName } from "@/lib/api"
import { lastAtOrBefore, transposeChord, type DrumKind } from "@/player/analysis"
import { STEM_LABEL } from "@/player/mixer"
import { chordColor, css, lighten, mix, type Lch } from "@/player/visualizer/palette"
import { ease, type Frame, type Scene } from "@/player/visualizer/scene"

/**
 * Lanes: the song as a river flowing right to left past a fixed "now" line. Each stem has a lane drawn from its
 * envelope, so what is coming is already visible; the drum lane shows the transcribed hits themselves. Bar lines,
 * chord names and the section band ride along, and each lane lights up at the now line with what is heard.
 */

const LANES: StemName[] = ["vocals", "other", "bass", "drums"]
/** Rows of the drum lane, top to bottom (cymbals high like on a drum chart, kick low). */
const DRUM_ROWS: DrumKind[] = ["cymbal", "hihat", "tom", "snare", "kick"]
const NOW_AT = 0.3
const STEP = 3

export function createLanesScene(): Scene {
  let wash: Lch | null = null
  const glow: Record<StemName, number> = { vocals: 0, drums: 0, bass: 0, other: 0 }

  const draw = (ctx: CanvasRenderingContext2D, f: Frame) => {
    const { width: w, height: h, moment: m, palette: p, timeline: tl, t, dt, gains, reducedMotion: calm } = f
    const portrait = h > w
    const barLen = m.beatLength * Math.max(1, m.beatsPerBar)
    const span = Math.min(20, Math.max(5, barLen * (portrait ? 2.5 : 4.5)))
    const nowX = w * NOW_AT
    const xOf = (time: number) => nowX + ((time - t) / span) * w
    const tOf = (x: number) => t + ((x - nowX) / w) * span
    const t0 = tOf(0)
    const t1 = tOf(w)

    const target = m.section ? p.sections[m.section.kind] : p.neutral
    wash = wash ? mix(wash, target, ease(dt, 1)) : target

    ctx.fillStyle = css(p.background)
    ctx.fillRect(0, 0, w, h)
    const bg = ctx.createLinearGradient(0, 0, 0, h)
    bg.addColorStop(0, css(lighten(wash, -0.2), 0.18 + 0.15 * m.energy))
    bg.addColorStop(1, css(p.background, 0))
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, w, h)

    // Layout: section band, chord row, then the four lanes. Leave room at the bottom for the overlay's transport.
    const top = Math.max(56, h * 0.09)
    const bandH = 22
    const chordH = portrait ? 36 : 44
    const lanesTop = top + bandH + chordH + 8
    const lanesBottom = h - Math.max(48, h * 0.1)
    // Never negative: a canvas too short for the lanes draws the bands above and skips them.
    const laneH = Math.max(0, (lanesBottom - lanesTop) / LANES.length)

    // Section band.
    ctx.font = "600 11px Geist Variable, system-ui, sans-serif"
    ctx.textBaseline = "middle"
    for (const s of tl.sections) {
      if (s.end < t0 || s.start > t1) continue
      const x0 = Math.max(0, xOf(s.start))
      const x1 = Math.min(w, xOf(s.end))
      const col = p.sections[s.kind]
      const on = m.section === s
      ctx.fillStyle = css(col, on ? 0.55 : 0.22)
      roundRect(ctx, x0 + 1, top, x1 - x0 - 2, bandH, 6)
      ctx.fill()
      if (x1 - x0 > 48) {
        ctx.fillStyle = css(on ? p.background : p.foreground, on ? 0.9 : 0.7)
        ctx.fillText(s.name.toUpperCase(), Math.max(x0 + 8, Math.min(nowX + 8, x1 - 60)), top + bandH / 2)
      }
    }

    // Beat and bar lines.
    const bi0 = Math.max(0, lastAtOrBefore(tl.beats, t0))
    for (let i = bi0; i < tl.beats.length && tl.beats[i] <= t1; i++) {
      const x = xOf(tl.beats[i])
      ctx.fillStyle = css(p.foreground, 0.05)
      ctx.fillRect(x, lanesTop, 1, lanesBottom - lanesTop)
    }
    const ba0 = Math.max(0, lastAtOrBefore(tl.bars, t0))
    for (let i = ba0; i < tl.bars.length && tl.bars[i] <= t1; i++) {
      const x = xOf(tl.bars[i])
      ctx.fillStyle = css(p.foreground, 0.14)
      ctx.fillRect(x, top + bandH + 4, 1, lanesBottom - top - bandH - 4)
    }

    // Chord row: names where chords start, with a coloured underline for how long each lasts.
    const chordY = top + bandH + chordH / 2 + 4
    ctx.font = `600 ${portrait ? 18 : 22}px Bricolage Grotesque Variable, Geist Variable, sans-serif`
    let lastLabelEnd = -Infinity
    for (const c of tl.chords) {
      if (c.end < t0 || c.start > t1 || c.label === "N") continue
      const label = transposeChord(c.label, f.semitones)
      const x0 = xOf(c.start)
      const x1 = xOf(c.end)
      const col = chordColor(label) ?? p.stems.other
      const on = c.start <= t && t < c.end
      ctx.fillStyle = css(col, on ? 0.9 : 0.4)
      ctx.fillRect(x0 + 2, chordY + chordH / 2 - 6, Math.max(2, x1 - x0 - 4), 3)
      if (x0 > lastLabelEnd + 6) {
        ctx.fillStyle = css(on ? lighten(col, 0.1) : p.foreground, on ? 1 : x0 < nowX ? 0.3 : 0.7)
        ctx.fillText(label, x0 + 4, chordY - 2)
        lastLabelEnd = x0 + 4 + ctx.measureText(label).width
      }
    }

    // Lanes.
    for (let li = 0; laneH >= 24 && li < LANES.length; li++) {
      const name = LANES[li]
      const y0 = lanesTop + li * laneH
      const mid = y0 + laneH / 2
      const col = p.stems[name]
      const gain = gains[name]
      const live = f.levels[name].level
      glow[name] += (live - glow[name]) * ease(dt, 0.08)

      ctx.font = "500 11px Geist Variable, system-ui, sans-serif"
      ctx.fillStyle = css(col, 0.55 * (gain > 0 ? 1 : 0.4))
      ctx.fillText(STEM_LABEL[name].toUpperCase(), 12, y0 + 12)

      if (name === "drums" && f.allHits.length > 0) {
        drawDrums(ctx, f, { y0, laneH, xOf, t0, t1, nowX, col, gain, calm })
      } else {
        // Mirrored envelope from the peaks: past dimmer, future brighter, muted stems ghosted.
        const amp = laneH * 0.42
        const dim = gain > 0 ? Math.min(1, 0.35 + gain) : 0.15
        for (const [from, to, alpha] of [[0, nowX, 0.28], [nowX, w, 0.6]] as const) {
          ctx.beginPath()
          ctx.moveTo(from, mid)
          for (let x = from; x <= to; x += STEP) ctx.lineTo(x, mid - tl.stemAt(name, tOf(x)) * amp)
          ctx.lineTo(to, mid)
          for (let x = to; x >= from; x -= STEP) ctx.lineTo(x, mid + tl.stemAt(name, tOf(x)) * amp)
          ctx.closePath()
          ctx.fillStyle = css(col, alpha * dim)
          ctx.fill()
        }
      }

      // Live light at the now line.
      const r = Math.min(laneH * 0.5, 40) * (0.25 + 0.6 * glow[name])
      const g = ctx.createRadialGradient(nowX, mid, 0, nowX, mid, r * 1.6)
      g.addColorStop(0, css(lighten(col, 0.12), 0.6 * glow[name] + 0.05))
      g.addColorStop(1, css(col, 0))
      ctx.fillStyle = g
      ctx.fillRect(nowX - r * 1.6, mid - r * 1.6, r * 3.2, r * 3.2)
    }

    // The now line, pulsing on the beat.
    const pulse = m.hasBeats ? Math.exp(-m.beatPhase * 6) * (m.downbeat ? 1 : 0.5) : 0
    ctx.fillStyle = css(lighten(target, 0.1), 0.5 + 0.45 * pulse)
    ctx.fillRect(nowX - 1 - pulse, top, 2 + pulse * 2, Math.max(0, lanesBottom - top))
  }

  return {
    draw,
    reset() {
      for (const n of LANES) glow[n] = 0
    },
  }
}

function drawDrums(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  o: { y0: number; laneH: number; xOf: (t: number) => number; t0: number; t1: number; nowX: number; col: Lch; gain: number; calm: boolean },
) {
  const { y0, laneH, xOf, t0, t1, nowX, col, gain, calm } = o
  const rowH = (laneH - 16) / DRUM_ROWS.length
  const rowY = (k: DrumKind) => y0 + 16 + rowH * (DRUM_ROWS.indexOf(k) + 0.5)
  const dim = gain > 0 ? 1 : 0.35
  const from = lastAtOrBefore(f.hitTimes, t0) + 1
  const size = Math.min(rowH * 0.42, 9)
  for (let i = from; i < f.allHits.length && f.allHits[i].time <= t1; i++) {
    const hit = f.allHits[i]
    const x = xOf(hit.time)
    const y = rowY(hit.kind)
    const since = f.t - hit.time
    const past = x < nowX
    // A hit just heard pops, then settles into the past.
    const pop = !calm && since >= 0 && since < 0.18 ? 1 + 0.9 * (1 - since / 0.18) : 1
    const s = size * pop * (hit.kind === "kick" ? 1.2 : hit.kind === "hihat" ? 0.6 : 0.9)
    const c = hit.kind === "kick" || hit.kind === "tom" ? mix(col, f.palette.stems.bass, hit.kind === "tom" ? 0.3 : 0.15) : col
    ctx.fillStyle = css(pop > 1 ? lighten(c, 0.12) : c, (pop > 1 ? 1 : past ? 0.3 : 0.85) * dim)
    ctx.strokeStyle = ctx.fillStyle
    ctx.lineWidth = 1.5
    ctx.beginPath()
    if (hit.kind === "kick") ctx.arc(x, y, s, 0, Math.PI * 2)
    else if (hit.kind === "snare") {
      ctx.moveTo(x, y - s)
      ctx.lineTo(x + s, y)
      ctx.lineTo(x, y + s)
      ctx.lineTo(x - s, y)
      ctx.closePath()
    } else if (hit.kind === "tom") {
      ctx.moveTo(x, y - s)
      ctx.lineTo(x + s, y + s * 0.8)
      ctx.lineTo(x - s, y + s * 0.8)
      ctx.closePath()
    } else if (hit.kind === "hihat") {
      ctx.moveTo(x - s, y - s)
      ctx.lineTo(x + s, y + s)
      ctx.moveTo(x + s, y - s)
      ctx.lineTo(x - s, y + s)
      ctx.stroke()
      continue
    } else {
      ctx.arc(x, y, s * 1.2, 0, Math.PI * 2)
      ctx.stroke()
      continue
    }
    ctx.fill()
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}
