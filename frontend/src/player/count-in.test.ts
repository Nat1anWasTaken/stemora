import { describe, expect, it } from "vitest"
import { countInClicks, countInPlan, parseCountIn, activeCountIn, describeCountIn, formatSeconds, startOptions } from "@/player/count-in"

const grid = { beats: [], bars: [{ bar: 1, start: 0, end: 2, first: 0, count: 4, den: 4, auto: false }, { bar: 2, start: 2, end: 3.5, first: 4, count: 3, den: 4, auto: false }] }
const none = { beats: [], bars: [] }

describe("countInClicks", () => {
  it("clicks one bar of the bar being started, accenting beat 1", () => {
    const c = countInClicks(grid, 0, 1)
    expect(c.map((x) => x.before)).toEqual([2, 1.5, 1, 0.5])
    expect(c.map((x) => x.level)).toEqual(["accent", "normal", "normal", "normal"])
    expect(countInClicks(grid, 2.5, 1)).toHaveLength(3)
  })
  it("follows the speed and needs a grid unless given a tempo", () => {
    expect(countInClicks(grid, 0, 0.5)[3].before).toBe(1)
    expect(countInClicks(none, 0, 1)).toEqual([])
    expect(countInClicks(none, 0, 1, { bars: 1, beats: null, bpm: 60 })).toHaveLength(4)
  })
  it("plays the bars, clicks a bar and tempo it is given, accenting every bar", () => {
    const c = countInClicks(grid, 0, 1, { bars: 2, beats: 3, bpm: 60 })
    expect(c.map((x) => x.before)).toEqual([6, 5, 4, 3, 2, 1])
    expect(c.map((x) => x.level)).toEqual(["accent", "normal", "normal", "accent", "normal", "normal"])
  })
})

describe("countInPlan", () => {
  it("says how long it lasts and where the meter and tempo come from", () => {
    const p = countInPlan(grid, 0, 0.9, { bars: 2, beats: null, bpm: null })!
    expect(p.beats).toBe(4)
    expect(p.bpm).toBeCloseTo(108)
    expect(p.seconds).toBeCloseTo((8 * 60) / 108)
    expect(p.beatsFromSong && p.bpmFromSong).toBe(true)
    expect(describeCountIn(p)).toBe("2 bars of 4 at 108 BPM")
    // A set tempo is what is heard: the entry's speed does not change it.
    expect(countInPlan(grid, 0, 0.5, { bars: 1, beats: null, bpm: 100 })!.bpm).toBe(100)
  })
})

describe("parseCountIn", () => {
  it("fills, clamps and drops out-of-range values like the server", () => {
    expect(parseCountIn(undefined)).toEqual({ bars: 0, beats: null, bpm: null })
    expect(parseCountIn({ bars: 12, beats: 0, bpm: 900 })).toEqual({ bars: 8, beats: null, bpm: null })
    expect(parseCountIn({ bars: 2, beats: 3, bpm: 96.504 })).toEqual({ bars: 2, beats: 3, bpm: 96.5 })
  })
  it("is active only with bars", () => {
    expect(activeCountIn({ bars: 0, beats: 3, bpm: null })).toBeNull()
    expect(activeCountIn({ bars: 1, beats: null, bpm: 90 })).toEqual({ bars: 1, beats: null, bpm: 90 })
  })
})

it("formats seconds to a tenth", () => {
  expect(formatSeconds(2)).toBe("2.0 s")
  expect(formatSeconds(3.456)).toBe("3.5 s")
})

describe("startOptions", () => {
  it("lists the beginning and every marker with its bar, tempo and section", () => {
    const markers = [{ time: 0, kind: "auto" as const }, { time: 2, kind: "manual" as const, bpm: 120, num: 3, den: 4 }]
    const o = startOptions(markers, grid, [{ start: 1.9, end: 9, name: "Chorus" }], (s) => `${s}s`)
    expect(o.map((x) => x.time)).toEqual([0, 2])
    expect(o[1]).toEqual({ time: 2, label: "Marker 1 · bar 2", detail: "2s · 120 BPM 3/4 · Chorus" })
  })
})
