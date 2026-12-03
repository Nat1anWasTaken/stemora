import { describe, expect, it } from "vitest"
import { DrumCursor, hitsBetween, mergeHits, OnsetDetector } from "@/player/visualizer/drum-events"

const drums = { kick: [1, 2], snare: [1.5], hihat: [1, 1.25, 1.5, 1.75], tom: [], cymbal: [1] }

describe("mergeHits", () => {
  it("lists every hit in time order, kinds struck together in a fixed order", () => {
    const hits = mergeHits(drums)
    expect(hits).toHaveLength(8)
    expect(hits.slice(0, 3).map((h) => h.kind)).toEqual(["cymbal", "hihat", "kick"])
    expect(hits.at(-1)).toEqual({ time: 2, kind: "kick" })
    expect(mergeHits(null)).toEqual([])
  })
})

describe("DrumCursor", () => {
  it("fires each hit once as the playhead crosses it", () => {
    const c = new DrumCursor(mergeHits(drums))
    expect(c.advance(0.9, 0)).toEqual([])
    expect(c.advance(1.0, 0).map((h) => h.kind)).toEqual(["cymbal", "hihat", "kick"])
    expect(c.advance(1.1, 0)).toEqual([])
    expect(c.advance(1.3, 0).map((h) => h.time)).toEqual([1.25])
  })

  it("fires only what is right at the new position after a seek either way, then carries on", () => {
    const c = new DrumCursor(mergeHits(drums))
    c.advance(0.9, 0)
    expect(c.advance(1.9, 0)).toEqual([]) // forward jump past 1, 1.25, 1.5 and 1.75
    expect(c.advance(2.0, 0).map((h) => h.kind)).toEqual(["kick"])
    expect(c.advance(1.0, 0).map((h) => h.kind)).toEqual(["cymbal", "hihat", "kick"]) // loop back onto a downbeat
    expect(c.advance(1.2, 0)).toEqual([])
    expect(c.advance(1.26, 0).map((h) => h.time)).toEqual([1.25])
  })

  it("fires early by the lead", () => {
    const c = new DrumCursor(mergeHits(drums))
    c.advance(1.4)
    expect(c.advance(1.49).map((h) => h.kind)).toEqual(["hihat", "snare"])
  })
})

describe("hitsBetween", () => {
  it("returns the hits in a window", () => {
    const hits = mergeHits(drums)
    const times = hits.map((h) => h.time)
    expect(hitsBetween(hits, times, 1.2, 1.6).map((h) => h.time)).toEqual([1.25, 1.5, 1.5])
  })
})

describe("OnsetDetector", () => {
  it("fires on a sudden rise, not on a steady level, and waits before firing again", () => {
    const d = new OnsetDetector()
    expect(d.detect({ low: 0.05, mid: 0.05, high: 0.05 }, 0)).toEqual([])
    expect(d.detect({ low: 0.6, mid: 0.05, high: 0.05 }, 0.016)).toEqual(["kick"])
    expect(d.detect({ low: 0.6, mid: 0.05, high: 0.05 }, 0.032)).toEqual([])
    expect(d.detect({ low: 0.1, mid: 0.05, high: 0.05 }, 0.05)).toEqual([])
    expect(d.detect({ low: 0.9, mid: 0.05, high: 0.05 }, 0.07)).toEqual([])
  })
})
