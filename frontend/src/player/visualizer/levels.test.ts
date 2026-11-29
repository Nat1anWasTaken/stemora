import { describe, expect, it } from "vitest"
import { downsampleWave, logBins, triggerIndex } from "@/player/visualizer/levels"

describe("downsampleWave", () => {
  it("averages slices and closes the trace end to start", () => {
    const src = Array.from({ length: 64 }, (_, i) => (i < 32 ? 1 : -1))
    const out = downsampleWave(src, new Float32Array(16))
    expect(out[0]).toBe(1)
    expect(out[8]).toBe(-1)
    expect(out[15]).toBeCloseTo(out[0])
    expect(Array.from(downsampleWave([], new Float32Array(4)))).toEqual([0, 0, 0, 0])
  })
})

describe("triggerIndex", () => {
  it("finds the first rising zero crossing in the first half", () => {
    expect(triggerIndex([0.5, -0.2, -0.1, 0.3, 0.4, -0.5, 0.2, 0.1])).toBe(3)
    expect(triggerIndex([1, 1, 1, 1])).toBe(0)
  })
})

describe("logBins", () => {
  it("covers the spectrum in increasing, valid FFT ranges", () => {
    const bins = logBins(2048, 44100)
    expect(bins).toHaveLength(64)
    for (const [a, b] of bins) expect(b).toBeGreaterThanOrEqual(a)
    expect(bins[0][0]).toBeGreaterThanOrEqual(1)
    expect(bins[63][1]).toBeLessThanOrEqual(1023)
  })
})
