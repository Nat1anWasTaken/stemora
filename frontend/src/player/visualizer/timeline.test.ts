import { describe, expect, it } from "vitest"
import type { Section } from "@/player/analysis"
import { buildGrid, type ManualMarker } from "@/player/tempo-map"
import { buildTimeline, mixEnvelope } from "@/player/visualizer/timeline"

const manual = (time: number, bpm: number, num = 4): ManualMarker => ({ time, kind: "manual", bpm, num, den: 4 })
const sections: Section[] = [
  { start: 0, end: 4, kind: "intro", name: "Intro" },
  { start: 4, end: 12, kind: "chorus", name: "Chorus" },
]
const chords = [
  { start: 0, end: 2, label: "C" },
  { start: 2, end: 4, label: "N" },
  { start: 4, end: 8, label: "Am7" },
]

describe("buildTimeline", () => {
  // 120 BPM in 4/4: a beat every 0.5 s, a bar every 2 s.
  const grid = buildGrid([manual(0, 120)], null, 12)
  const tl = buildTimeline({ grid, chords, sections, peaks: null, duration: 12 })

  it("places the playhead in the beat and bar", () => {
    const m = tl.at(4.75, 0)
    expect(m.hasBeats).toBe(true)
    expect(m.beatInBar).toBe(2)
    expect(m.beatPhase).toBeCloseTo(0.5)
    expect(m.barPhase).toBeCloseTo(0.375)
    expect(m.beatLength).toBeCloseTo(0.5)
    expect(m.downbeat).toBe(false)
    expect(tl.at(6, 0).downbeat).toBe(true)
  })

  it("names the chord heard, transposed, and skips no-chord for the next one", () => {
    const m = tl.at(1, 2)
    expect(m.chord).toBe("D")
    expect(m.nextChord).toBe("Bm7")
    expect(tl.at(3, 0).chord).toBeNull()
  })

  it("counts bars within the section", () => {
    const m = tl.at(6.5, 0)
    expect(m.section?.name).toBe("Chorus")
    expect(m.barInSection).toBe(2)
    expect(m.barsInSection).toBe(4)
    expect(m.nextSection).toBeNull()
    expect(tl.at(1, 0).nextSection?.kind).toBe("chorus")
  })

  it("keeps a calm pulse without a beat grid", () => {
    const bare = buildTimeline({ grid: { beats: [], bars: [] }, chords: [], sections: [], peaks: null, duration: 10 })
    const m = bare.at(1.25, 0)
    expect(m.hasBeats).toBe(false)
    expect(m.beatPhase).toBeCloseTo(0.5)
    expect(m.chord).toBeNull()
    expect(m.section).toBeNull()
    expect(m.energy).toBe(0)
  })

  it("sees a louder part coming", () => {
    // Quiet for 8 s, then loud; it looks 8 beats (4 s) ahead.
    const quiet = new Array(160).fill(0.1)
    const loud = new Array(80).fill(0.9)
    const peaks = { samplesPerSecond: 20, stems: { vocals: [...quiet, ...loud] } }
    const t = buildTimeline({ grid, chords, sections, peaks, duration: 12 })
    expect(t.at(1, 0).rising).toBe(0)
    expect(t.at(6.5, 0).rising).toBeGreaterThan(0.5)
    expect(t.at(10, 0).energy).toBeCloseTo(1)
    expect(t.at(10, 0).rising).toBe(0)
  })
})

describe("mixEnvelope", () => {
  it("sums the stems and scales the loudest moment to 1", () => {
    const env = mixEnvelope({ samplesPerSecond: 4, stems: { vocals: [0.2, 0.2, 0.2, 0.2], drums: [0.2, 0.2, 0.2, 0.2] } })
    expect(env.rate).toBe(4)
    expect(Array.from(env.values)).toEqual([1, 1, 1, 1])
    expect(mixEnvelope(null).values.length).toBe(0)
  })
})
