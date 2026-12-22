import { beforeEach, describe, expect, it, vi } from "vitest"
import type { PlaybackSettings, SongDetail } from "@/lib/api"
import { defaultSettings, type SettingsScope } from "@/player/settings"

/** Stands in for the audio engine: remembers what it was told. */
class FakeEngine {
  duration = 100
  buffers = []
  isPlaying = false
  currentSpeed = 1
  scheduledEnd = null
  pitch = 0
  mixer: unknown = null
  clickSound = ""
  onEndChange?: (end: number | null) => void
  loadShifter = async () => true
  load = async () => {}
  stretchReady = async () => {}
  setPitch = (n: number) => void (this.pitch = n)
  setMixer = (m: unknown) => void (this.mixer = m)
  setClickSound = (id: string) => void (this.clickSound = id)
  setSpeeds = (plan: { speed: number }[]) => void (this.currentSpeed = plan[0].speed)
  play = vi.fn(async () => void (this.isPlaying = true))
  pause = vi.fn(() => void (this.isPlaying = false))
  setMetronome() {}
  setOutputOffset() {}
  setClicks() {}
  setLoop() {}
  prepareSound() {}
  seek() {}
  dispose() {}
  constructor() {
    engines.push(this)
  }
}
const engines: FakeEngine[] = []

vi.mock("@/player/engine", () => ({ StemEngine: FakeEngine, runningAudioContext: () => null }))
vi.mock("@/player/keepAlive", () => ({ startKeepAlive: () => {}, stopKeepAlive: () => {} }))
vi.mock("@/player/offline", () => ({ localSources: async () => ({ stems: [], peaks: null, analysis: null, release: () => {} }) }))

const { prepareStandby, setUpNextHooks, settingsOf, takeStandby, usePlayer } = await import("@/player/store")

const detail = (id: string) => ({ song: { id, title: id, duration_s: 100 }, stems: [], settings: null, tempo_markers: null }) as unknown as SongDetail
const listening: SettingsScope = { kind: "listening" }
const song = (id: string): SettingsScope => ({ kind: "song", id })
const set = (p: Partial<PlaybackSettings> = {}): PlaybackSettings => ({ ...defaultSettings(), ...p })

/** Song a playing on `scope`, song b loaded behind it on `nextScope`. */
async function playing(scope: SettingsScope, nextScope: SettingsScope) {
  await usePlayer.getState().load(detail("a"), { settings: set(), scope, server: null, key: "a" })
  expect(await prepareStandby("b", "b", detail("b"), { settings: set(), scope: nextScope, server: null })).toBe(true)
  return engines.at(-1)!
}
const showNext = () => takeStandby("b", { autoplay: false, wanted: () => true, onShown: () => {} })

describe("settings of the song loaded ahead", () => {
  beforeEach(() => {
    usePlayer.getState().unload()
    engines.length = 0
    setUpNextHooks({ follow: () => null, entrance: () => ({ start: 0, countIn: null }) })
  })

  it("follow changes to a set both songs share", async () => {
    const next = await playing(listening, listening)
    usePlayer.getState().setSemitones(2)
    usePlayer.getState().setSpeed(0.8)
    usePlayer.getState().setVolume("drums", 0.3)
    expect(next.pitch).toBe(2)
    expect(next.currentSpeed).toBe(0.8)
    const heard = settingsOf(usePlayer.getState())
    expect(next.mixer).toEqual(heard.mixer)
    expect(await showNext()).toBe(true)
    expect(usePlayer.getState().songId).toBe("b")
    expect(settingsOf(usePlayer.getState())).toEqual(heard)
  })

  it("follow changes made while it is still loading", async () => {
    await usePlayer.getState().load(detail("a"), { settings: set(), scope: listening, server: null, key: "a" })
    const ready = prepareStandby("b", "b", detail("b"), { settings: set(), scope: listening, server: null })
    usePlayer.getState().setSemitones(-3)
    await ready
    expect(engines.at(-1)!.pitch).toBe(-3)
  })

  it("stay as they are when it has a set of its own", async () => {
    const next = await playing(song("a"), song("b"))
    usePlayer.getState().setSemitones(2)
    expect(next.pitch).toBe(0)
    await showNext()
    expect(usePlayer.getState().semitones).toBe(0)
  })

  it("change key and volume without unscheduling its start", async () => {
    setUpNextHooks({ follow: () => ({ key: "b", gap: 0 }), entrance: () => ({ start: 0, countIn: null }) })
    const next = await playing(listening, listening)
    engines[0].isPlaying = true
    engines[0].onEndChange?.(50)
    expect(next.play).toHaveBeenCalledTimes(1)
    usePlayer.getState().setSemitones(2)
    usePlayer.getState().setVolume("drums", 0.3)
    expect(next.pitch).toBe(2)
    expect(next.pause).not.toHaveBeenCalled()
    expect(next.play).toHaveBeenCalledTimes(1)
  })
})
