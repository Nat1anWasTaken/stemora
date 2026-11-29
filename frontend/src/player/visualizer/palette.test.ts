import { describe, expect, it } from "vitest"
import { chordColor, fifthsIndex, mix, parseLch } from "@/player/visualizer/palette"

describe("fifthsIndex", () => {
  it("places roots round the circle of fifths, either spelling", () => {
    expect(fifthsIndex("C")).toBe(0)
    expect(fifthsIndex("G7")).toBe(1)
    expect(fifthsIndex("F")).toBe(11)
    expect(fifthsIndex("F#m")).toBe(fifthsIndex("Gbm"))
    expect(fifthsIndex("N")).toBe(-1)
    expect(fifthsIndex(null)).toBe(-1)
  })
})

describe("chordColor", () => {
  it("gives neighbouring keys neighbouring hues, minors darker, diminished greyer", () => {
    const c = chordColor("C")!
    const g = chordColor("G")!
    expect(Math.abs(g.h - c.h)).toBe(30)
    expect(chordColor("Cm")!.l).toBeLessThan(c.l)
    expect(chordColor("Cmaj7")!.l).toBe(c.l)
    expect(chordColor("Cdim")!.c).toBeLessThan(c.c)
    expect(chordColor("N")).toBeNull()
  })
})

describe("parseLch / mix", () => {
  it("reads theme tokens and mixes hues the short way round", () => {
    expect(parseLch("oklch(0.78 0.15 12)")).toEqual({ l: 0.78, c: 0.15, h: 12 })
    expect(parseLch("oklch(78% 0.15 12)")?.l).toBeCloseTo(0.78)
    expect(parseLch("#fff")).toBeNull()
    expect(mix({ l: 0.5, c: 0.1, h: 350 }, { l: 0.5, c: 0.1, h: 10 }, 0.5).h).toBeCloseTo(0)
  })
})
