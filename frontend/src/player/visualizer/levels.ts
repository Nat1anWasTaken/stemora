import type { StemName } from "@/lib/api"
import { STEM_NAMES } from "@/player/mixer"

export const SPECTRUM_BINS = 64
/** Points of the per-stem waveform kept for drawing (a closed trace round a circle). */
export const WAVE_POINTS = 256

/** One stem's sound this frame, every value 0..1 and smoothed (fast attack, slower release). */
export type StemLevel = {
  /** Overall loudness. */
  level: number
  low: number
  mid: number
  high: number
  /** Log-spaced magnitude bins from ~30 Hz to ~16 kHz. */
  spectrum: Float32Array
  /** The last few tens of milliseconds of the waveform (-1..1), box-filtered to WAVE_POINTS and closed end to start. */
  waveform: Float32Array
}
export type Levels = Record<StemName, StemLevel>

const MIN_HZ = 30
const MAX_HZ = 16000
const DB_FLOOR = -95
const DB_CEIL = -25

const emptyLevel = (): StemLevel => ({ level: 0, low: 0, mid: 0, high: 0, spectrum: new Float32Array(SPECTRUM_BINS), waveform: new Float32Array(WAVE_POINTS) })
export const emptyLevels = (): Levels => Object.fromEntries(STEM_NAMES.map((n) => [n, emptyLevel()])) as Levels

/** FFT bin ranges of each log-spaced display bin, for one analyser size and sample rate. */
export function logBins(fftSize: number, sampleRate: number, bins = SPECTRUM_BINS): [number, number][] {
  const hzPerBin = sampleRate / fftSize
  const top = fftSize / 2 - 1
  const out: [number, number][] = []
  for (let b = 0; b < bins; b++) {
    const lo = MIN_HZ * (MAX_HZ / MIN_HZ) ** (b / bins)
    const hi = MIN_HZ * (MAX_HZ / MIN_HZ) ** ((b + 1) / bins)
    const from = Math.min(top, Math.max(1, Math.floor(lo / hzPerBin)))
    out.push([from, Math.min(top, Math.max(from, Math.ceil(hi / hzPerBin) - 1))])
  }
  return out
}

/**
 * Reduces `src` to `out.length` points by averaging each slice (a box filter, so the trace stays smooth), then blends
 * the last eighth into the first value so the trace closes without a step when drawn round a circle.
 */
export function downsampleWave(src: ArrayLike<number>, out: Float32Array): Float32Array {
  const n = out.length
  if (n === 0) return out
  if (src.length === 0) return out.fill(0)
  const per = src.length / n
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * per)
    const b = Math.max(a + 1, Math.floor((i + 1) * per))
    let s = 0
    for (let j = a; j < b && j < src.length; j++) s += src[j]
    out[i] = s / (Math.min(b, src.length) - a)
  }
  const tail = Math.max(1, Math.floor(n / 8))
  for (let k = 0; k < tail; k++) {
    const i = n - tail + k
    const f = (k + 1) / tail
    out[i] = out[i] * (1 - f) + out[0] * f
  }
  return out
}

/**
 * Where an oscilloscope would start drawing: the first rising zero crossing in the first half of the buffer (0 when
 * there is none), so a steady tone draws the same shape every frame instead of sliding.
 */
export function triggerIndex(wave: ArrayLike<number>): number {
  const half = wave.length >> 1
  for (let i = 1; i < half; i++) if (wave[i - 1] < 0 && wave[i] >= 0) return i
  return 0
}

const toUnit = (db: number) => (db <= DB_FLOOR ? 0 : db >= DB_CEIL ? 1 : (db - DB_FLOOR) / (DB_CEIL - DB_FLOOR))
const follow = (prev: number, next: number, attack: number, release: number) => prev + (next - prev) * (next > prev ? attack : release)

/**
 * Reads the stems' analysers every frame into smoothed levels. Falls back to the peaks envelope (no spectrum detail)
 * when there are no analysers yet, so a scene still breathes while the stems load.
 */
export class LevelMeter {
  readonly levels: Levels = emptyLevels()
  private freq: Float32Array<ArrayBuffer> | null = null
  private wave: Float32Array<ArrayBuffer> | null = null
  private bins: [number, number][] = []
  private binsFor = ""
  private raw = new Float32Array(SPECTRUM_BINS)

  update(analysers: { name: StemName; node: AnalyserNode }[], fallback: (name: StemName) => number) {
    if (analysers.length === 0) {
      for (const n of STEM_NAMES) {
        const l = this.levels[n]
        const v = fallback(n)
        l.level = follow(l.level, v * 0.8, 0.5, 0.1)
        l.low = l.mid = l.high = l.level
        for (let b = 0; b < SPECTRUM_BINS; b++) l.spectrum[b] = follow(l.spectrum[b], v * (0.6 + 0.4 * Math.sin(b * 0.35)) * (1 - b / SPECTRUM_BINS / 2), 0.4, 0.08)
        for (let i = 0; i < WAVE_POINTS; i++) l.waveform[i] = v * 0.5 * Math.sin((i / WAVE_POINTS) * Math.PI * 6)
      }
      return
    }
    for (const { name, node } of analysers) {
      const key = `${node.fftSize}/${node.context.sampleRate}`
      if (key !== this.binsFor) {
        this.bins = logBins(node.fftSize, node.context.sampleRate)
        this.binsFor = key
      }
      if (this.freq?.length !== node.frequencyBinCount) this.freq = new Float32Array(node.frequencyBinCount)
      if (this.wave?.length !== node.fftSize) this.wave = new Float32Array(node.fftSize)
      node.getFloatFrequencyData(this.freq)
      node.getFloatTimeDomainData(this.wave)
      let sq = 0
      for (let i = 0; i < this.wave.length; i++) sq += this.wave[i] * this.wave[i]
      const rms = Math.sqrt(sq / this.wave.length)
      for (let b = 0; b < SPECTRUM_BINS; b++) {
        const [from, to] = this.bins[b]
        let m = DB_FLOOR
        for (let i = from; i <= to; i++) if (this.freq[i] > m) m = this.freq[i]
        this.raw[b] = toUnit(m)
      }
      const l = this.levels[name]
      // Bands: below ~150 Hz, ~150 Hz to 2 kHz, above ~5 kHz (bins are log spaced, see MIN_HZ / MAX_HZ).
      const band = (a: number, z: number) => {
        let s = 0
        for (let b = a; b < z; b++) s += this.raw[b]
        return s / (z - a)
      }
      l.low = follow(l.low, band(0, 15), 0.6, 0.12)
      l.mid = follow(l.mid, band(15, 41), 0.6, 0.12)
      l.high = follow(l.high, band(48, 64), 0.7, 0.18)
      l.level = follow(l.level, Math.min(1, rms * 3.2), 0.5, 0.08)
      for (let b = 0; b < SPECTRUM_BINS; b++) l.spectrum[b] = follow(l.spectrum[b], this.raw[b], 0.55, 0.1)
      const from = triggerIndex(this.wave)
      downsampleWave(this.wave.subarray(from, from + (this.wave.length >> 1)), l.waveform)
    }
  }

  reset() {
    for (const n of STEM_NAMES) {
      const l = this.levels[n]
      l.level = l.low = l.mid = l.high = 0
      l.spectrum.fill(0)
      l.waveform.fill(0)
    }
  }
}
