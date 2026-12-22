import { describe, expect, it } from "vitest"
import type { Analysis } from "@/player/analysis"
import { defaultSettings } from "@/player/settings"
import { constantSpeed, describeSection, planFor, secondsBetween, sectionAt, targetPlan, tempoSections } from "@/player/speed-plan"
import { buildGrid, defaultMarkers, type TempoMarker } from "@/player/tempo-map"

/** Detected beats in 4/4: `bars` bars at each tempo in turn, each beat up to `jitter` seconds off. */
function detected(parts: { bpm: number; bars: number }[], jitter = 0) {
  const beats: number[] = []
  let t = 0
  for (const p of parts) for (let i = 0; i < p.bars * 4; i++, t += 60 / p.bpm) beats.push(t + jitter * Math.sin(beats.length * 2.4))
  const analysis: Analysis = { bpm: null, key: null, beatsPerBar: 4, beats, downbeats: beats.filter((_, i) => i % 4 === 0), chords: [], drums: null, sections: [] }
  return { analysis, duration: t }
}
const sectionsOf = (parts: { bpm: number; bars: number }[], jitter?: number, markers: TempoMarker[] = defaultMarkers()) => {
  const { analysis, duration } = detected(parts, jitter)
  return tempoSections(markers, buildGrid(markers, analysis, duration))
}
const speeds = (bpms: number[], target: number, halfDouble = true) => targetPlan(bpms.map((bpm, i) => ({ start: i * 10, bpm })), target, halfDouble).map((s) => s.speed)

describe("tempo sections", () => {
  it("keeps a steady song whole despite the detector's wobble", () => {
    const s = sectionsOf([{ bpm: 120, bars: 40 }], 0.012)
    expect(s).toHaveLength(1)
    expect(s[0].bpm).toBeCloseTo(120, 0)
  })
  it("cuts where the detected tempo changes for good, at the bar line", () => {
    const s = sectionsOf([{ bpm: 120, bars: 8 }, { bpm: 90, bars: 8 }, { bpm: 120, bars: 8 }])
    expect(s.map((x) => Math.round(x.bpm!))).toEqual([120, 90, 120])
    expect(s[1].start).toBeCloseTo(16)
    expect(s[2].start).toBeCloseTo(16 + (32 * 60) / 90)
  })
  it("ignores a passing change and the detector switching to double time", () => {
    expect(sectionsOf([{ bpm: 120, bars: 8 }, { bpm: 100, bars: 2 }, { bpm: 120, bars: 8 }])).toHaveLength(1)
    expect(sectionsOf([{ bpm: 80, bars: 12 }, { bpm: 160, bars: 6 }])).toHaveLength(1)
  })
  it("takes manual markers at their word", () => {
    const markers: TempoMarker[] = [{ time: 0, kind: "auto" }, { time: 4, kind: "manual", bpm: 120.5, num: 4, den: 4 }, { time: 20, kind: "manual", bpm: 90, num: 4, den: 4 }]
    expect(sectionsOf([{ bpm: 120, bars: 20 }], 0, markers).slice(1)).toEqual([{ start: 4, bpm: 120.5 }, { start: 20, bpm: 90 }])
  })
  it("has one section without a tempo when nothing was detected", () => {
    expect(tempoSections(defaultMarkers(), { beats: [], bars: [] })).toEqual([{ start: 0, bpm: null }])
  })
})

describe("fixed BPM", () => {
  it("brings each section to the target", () => {
    expect(speeds([120, 150], 160)).toEqual([160 / 120, 160 / 150])
    expect(speeds([160.3], 160)).toEqual([1])
  })
  it("aims for half or double time out of range, or stops at the limit", () => {
    expect(speeds([100], 160)).toEqual([0.8])
    expect(speeds([80], 160)).toEqual([1])
    expect(speeds([200], 60)).toEqual([0.6])
    expect(speeds([100], 160, false)).toEqual([1.5])
    expect(speeds([200], 60, false)).toEqual([0.5])
  })
  it("decides each section by itself, so those that can reach the target do", () => {
    expect(speeds([120, 90], 160)).toEqual([160 / 120, 80 / 90])
    expect(speeds([120, 90], 160, false)).toEqual([160 / 120, 1.5])
    expect(speeds([60, 200], 120)).toEqual([1, 0.6])
  })
  it("always stays within the speed range", () => {
    for (let bpm = 20; bpm <= 400; bpm += 7) for (let t = 40; t <= 240; t += 9) {
      const [s] = speeds([bpm], t)
      expect(s).toBeGreaterThanOrEqual(0.5)
      expect(s).toBeLessThanOrEqual(1.5)
    }
  })
  it("carries the speed over stretches without a tempo, and leaves a song without any alone", () => {
    const plan = targetPlan([{ start: 0, bpm: null }, { start: 5, bpm: 100 }, { start: 9, bpm: null }], 120, true)
    expect(plan.map((s) => s.speed)).toEqual([1.2, 1.2, 1.2])
    expect(targetPlan([{ start: 0, bpm: null }], 120, true)[0].speed).toBe(1)
  })
  it("plays at the set's speed without a target", () => {
    expect(planFor({ ...defaultSettings(), speed: 0.8 }, defaultMarkers(), { beats: [], bars: [] })).toEqual(constantSpeed(0.8))
  })
  it("finds the section at a time and adds up how long the song takes", () => {
    const plan = targetPlan([{ start: 0, bpm: 120 }, { start: 10, bpm: 80 }], 100, true)
    expect(sectionAt(plan, 9.99).bpm).toBe(120)
    expect(sectionAt(plan, 10).bpm).toBe(80)
    expect(secondsBetween(plan, 5, 20)).toBeCloseTo(5 / (100 / 120) + 10 / 1.25)
  })
  it("says why the target is not what is heard", () => {
    const say = (bpm: number | null, half = true) => describeSection(targetPlan([{ start: 0, bpm }], 160, half), 0, 160)
    expect(say(128)).toBeNull()
    expect(say(100)).toBe("Playing at 80 BPM (half of 160)")
    expect(say(100, false)).toBe("Playing at 150 BPM (1.5× limit)")
    expect(say(null)).toContain("No tempo found")
  })
})
