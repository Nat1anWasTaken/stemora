import { create } from "zustand"
import type { PlaybackSettings, SongDetail, StemName } from "@/lib/api"
import { runningAudioContext, StemEngine } from "@/player/engine"
import { startKeepAlive, stopKeepAlive } from "@/player/keepAlive"
import { applyPreset, clampLoop, defaultMixer, toggleIn, type LoopRegion, type MixerState, type Preset } from "@/player/mixer"
import { initialSettings, sameSettings, scopeKey, type SettingsScope } from "@/player/settings"
import { localSources } from "@/player/offline"
import type { CountInClick } from "@/player/engine"
import { countInClicks, type CountInSpec } from "@/player/count-in"
import { fetchAnalysis, type Analysis } from "@/player/analysis"
import { computePeaks, fetchPeaks, type Peaks } from "@/player/peaks"
import { clampTarget, constantSpeed, planFor, sectionAt, type SpeedPlan } from "@/player/speed-plan"
import { MAX_SEMITONES, MAX_SPEED, MIN_SPEED } from "@/player/tempo"
import { loadClickSound, saveClickSound } from "@/player/click-sounds"
import { clampOffset, loadOutputOffset, saveOutputOffset } from "@/player/output-latency"
import { heardSemitones, loadTransposed, saveTransposed, toggleTransposed as toggleStem } from "@/player/transpose"
import { buildGrid, defaultMarkers, markerClicks, normalizeMarkers, type BeatGrid, type TempoMarker } from "@/player/tempo-map"

let engine: StemEngine | null = null
let abort: AbortController | null = null
/** Up Next's say when a song ends: returns true when it goes on to play another, so background playback is kept up. */
let songEnded: () => boolean = () => false
export function setSongEndedHandler(fn: () => boolean) {
  songEnded = fn
}

/** How a song comes in: where it starts and its count-in (a setlist entry's, docs/playback.md). */
export type Entrance = { start: number; countIn: CountInSpec | null }
/** The Up Next item the current song plays straight on into, and the seconds of silence between them. */
export type Follow = { key: string; gap: number }
type UpNextHooks = { follow: () => Follow | null; entrance: (key: string) => Entrance }
let hooks: UpNextHooks = { follow: () => null, entrance: () => ({ start: 0, countIn: null }) }
/** Up Next's say on what follows the current song and how a song comes in, for starting the next one on time. */
export function setUpNextHooks(h: UpNextHooks) {
  hooks = h
}

/**
 * How a song is loaded: which settings set it opens with and where they are saved, whether it starts by itself and
 * how it comes in, the Up Next item it is, and (`after`) the seconds after the previous song ended by itself at which
 * it may start, so a song that took long to load still keeps the gap when it can.
 */
export type LoadOptions = {
  settings?: PlaybackSettings
  scope?: SettingsScope
  server?: PlaybackSettings | null
  autoplay?: boolean
  entrance?: Entrance
  key?: string
  after?: number
}

/** The next song of Up Next as it loads in the background (docs/playback.md, Playing). */
export type NextSong = { key: string; title: string; status: "loading" | "ready" | "error"; progress: number; error: string | null }

/** Context time at which the loaded song leaves the audio clock, while it will end by itself. */
let endAt: number | null = null
/** Context time at which the last song ended by itself. */
let endedAt: number | null = null

/** Current playhead in seconds; read in rAF loops (not reactive). */
export const getPosition = () => engine?.position ?? 0
/** Decoded stems, for drawing the real waveform (empty until loaded). */
export const getBuffers = () => engine?.buffers ?? []
/** Per-stem analysers after the mixer, for the visualizer (empty until loaded). */
export const getAnalysers = () => engine?.analysers ?? []
/** While the song waits to start (the gap after the last one, a count-in): seconds until it and each click is heard. */
export const getLeadIn = () => engine?.leadIn ?? null
/** Seconds until the loaded song ends by itself (as heard), or null when it will not (paused, looping). */
export const getTimeToEnd = () => (endAt !== null && engine ? Math.max(0, endAt + engine.outputDelay - audioClock()) : null)
const audioClock = () => runningAudioContext()?.currentTime ?? 0

/** Undo and redo stacks of the tempo map (committed states only). */
let past: TempoMarker[][] = []
let future: TempoMarker[][] = []
const HISTORY = 200

type PlayerState = {
  songId: string | null
  /** The Up Next item the loaded song is (null when loaded some other way). */
  upNextKey: string | null
  /** The next song of Up Next, loading or loaded in the background so it starts at once (null when none is). */
  next: NextSong | null
  /** The loaded song as it was when loaded (its presigned URLs, tempo map and settings then); null when nothing is. */
  detail: SongDetail | null
  /** Where the settings being heard come from and go to (docs/playback.md), and that place's copy on the server. */
  settingsScope: SettingsScope | null
  settingsServer: PlaybackSettings | null
  status: "idle" | "loading" | "ready" | "error"
  loadProgress: number
  error: string | null
  playing: boolean
  duration: number
  mixer: MixerState
  loop: LoopRegion | null
  pendingA: number | null
  /** Metronome click on/off; it clicks on the beat grid. */
  metronome: boolean
  /** Metronome sound (an id from CLICK_SOUNDS); this browser's last choice is the default for songs never set up. */
  clickSound: string
  /** This browser's correction to the reported output latency, in ms (see output-latency.ts); not a song setting. */
  outputOffset: number
  /** Playback speed heard now, 1 = original tempo. With a target tempo it follows the section under the playhead. */
  speed: number
  /** Fixed BPM: the tempo every section is brought to, or null to play at one speed. */
  targetBpm: number | null
  /** Whether a target out of reach is aimed at in half or double time. */
  halfDoubleTime: boolean
  /** The speeds along the song that come of these (see speed-plan.ts). */
  speeds: SpeedPlan
  /** Key change in semitones, as set on the dial (kept while the key switch is off). */
  semitones: number
  /** The key switch: whether `semitones` is heard. Off plays the original key, for comparing against the transposed one. */
  keyEnabled: boolean
  /** Stems that follow the key change (the rest keep their original key). Drums are left out by default. */
  transposed: StemName[]
  /** Whether the Signalsmith Stretch worklet can run (null while loading); without it speed changes also shift the pitch and the key cannot change. */
  canShift: boolean | null
  peaks: Peaks | null
  analysis: Analysis | null
  /** The song's tempo map and the beats it puts on the song (see tempo-map.ts). */
  markers: TempoMarker[]
  grid: BeatGrid
  canUndo: boolean
  canRedo: boolean

  load: (detail: SongDetail, opts?: LoadOptions) => Promise<void>
  /** Switches the settings being heard (and where changes go) at once, mid-song too. */
  applySettings: (settings: PlaybackSettings, scope: SettingsScope, server: PlaybackSettings | null) => void
  /** Stops and forgets the song (and the next one loaded for it). */
  unload: (opts?: { keepAlive?: boolean; keepNext?: boolean }) => void
  play: (countIn?: CountInClick[]) => void
  pause: () => void
  toggle: () => void
  seek: (t: number) => void
  skip: (delta: number) => void
  setVolume: (name: StemName, v: number) => void
  resetVolume: (name: StemName) => void
  toggleMute: (name: StemName) => void
  toggleSolo: (name: StemName) => void
  preset: (p: Preset) => void
  cycleLoop: () => void
  setLoop: (a: number, b: number) => void
  clearLoop: () => void
  setMetronome: (enabled: boolean) => void
  setClickSound: (id: string) => void
  setOutputOffset: (ms: number) => void
  /** One speed for the whole song (ends a fixed BPM). */
  setSpeed: (speed: number) => void
  /** Fixes the tempo; null goes back to one speed, the one heard now. */
  setTargetBpm: (bpm: number | null) => void
  setHalfDoubleTime: (enabled: boolean) => void
  /** Sets the dial; also turns the key switch on, so a turn of the dial is always heard. */
  setSemitones: (n: number) => void
  setKeyEnabled: (enabled: boolean) => void
  toggleTransposed: (name: StemName) => void
  /** Whether `markers` is a preview (mid-drag) rather than a state to keep. */
  markersDraft: boolean
  /** Counts the user's committed tempo map changes (edits, undo, redo), not loading or previews. */
  markerEdits: number
  /**
   * Shows a new tempo map. `from` (the state before the edit, e.g. before a drag began) goes on the undo stack;
   * `draft` marks a preview that is neither saved nor put in the history.
   */
  setMarkers: (markers: TempoMarker[], opts?: { from?: TempoMarker[]; draft?: boolean }) => void
  undo: () => void
  redo: () => void
}

/** The playback settings set the player is on now (what docs/playback.md calls a settings set). */
export const settingsOf = (s: Pick<PlayerState, "mixer" | "speed" | "targetBpm" | "halfDoubleTime" | "semitones" | "keyEnabled" | "transposed" | "metronome" | "clickSound">): PlaybackSettings => ({
  mixer: s.mixer,
  // Worked out per section when there is a target, so not a setting then.
  speed: s.targetBpm === null ? s.speed : 1,
  target_bpm: s.targetBpm,
  half_double_time: s.halfDoubleTime,
  semitones: s.semitones,
  key_enabled: s.keyEnabled,
  transposed: s.transposed,
  metronome: s.metronome,
  click_sound: s.clickSound,
})

export const usePlayer = create<PlayerState>((set, get) => {
  const updateMixer = (fn: (m: MixerState) => MixerState) => {
    const mixer = fn(get().mixer)
    set({ mixer })
    engine?.setMixer(mixer)
  }
  const applyKey = () => {
    const { semitones, keyEnabled, transposed } = get()
    engine?.setPitch(heardSemitones(semitones, keyEnabled), transposed)
  }
  /** Works out the speeds again: the settings or, with a target tempo, the tempo map changed. */
  const applySpeed = () => {
    const st = get()
    const speeds = planFor(settingsOf(st), st.markers, st.grid)
    engine?.setSpeeds(speeds)
    set({ speeds, speed: engine?.currentSpeed ?? speeds[0].speed })
  }
  const applyLoop = (loop: LoopRegion | null) => {
    set({ loop })
    engine?.setLoop(loop)
  }
  // The click and every chart follow the beat grid, rebuilt whenever the markers, the analysis or the length change.
  const applyGrid = () => {
    const { markers, analysis, duration } = get()
    const grid = buildGrid(markers, analysis, duration)
    set({ grid })
    engine?.setClicks(markerClicks(grid, markers, duration))
    if (get().targetBpm !== null) applySpeed()
  }
  /** A new tempo map and its grid in one update, so subscribers never see one without the other. */
  const showMarkers = (markers: TempoMarker[], draft: boolean) => {
    const { analysis, duration, markerEdits } = get()
    const grid = buildGrid(markers, analysis, duration)
    set({ markers, grid, markersDraft: draft, markerEdits: draft ? markerEdits : markerEdits + 1, canUndo: past.length > 0, canRedo: future.length > 0 })
    engine?.setClicks(markerClicks(grid, markers, duration))
    if (!draft && get().targetBpm !== null) applySpeed()
  }

  return {
    songId: null,
    upNextKey: null,
    next: null,
    detail: null,
    settingsScope: null,
    settingsServer: null,
    status: "idle",
    loadProgress: 0,
    error: null,
    playing: false,
    duration: 0,
    mixer: defaultMixer(),
    loop: null,
    pendingA: null,
    metronome: false,
    clickSound: loadClickSound(),
    outputOffset: loadOutputOffset(),
    speed: 1,
    targetBpm: null,
    halfDoubleTime: true,
    speeds: constantSpeed(1),
    semitones: 0,
    keyEnabled: true,
    transposed: loadTransposed(),
    canShift: null,
    peaks: null,
    analysis: null,
    markers: defaultMarkers(),
    grid: { beats: [], bars: [] },
    canUndo: false,
    canRedo: false,
    markersDraft: false,
    markerEdits: 0,

    async load(detail, opts = {}) {
      const notBefore = opts.after !== undefined && endedAt !== null ? endedAt + opts.after : 0
      // Keep the page's background-playback element going from one song to the next.
      get().unload({ keepAlive: get().playing || !!opts.autoplay, keepNext: true })
      const e = new StemEngine()
      engine = e
      abort = new AbortController()
      const s = opts.settings ?? initialSettings(detail.song.id, detail.settings)
      const scope: SettingsScope = opts.scope ?? { kind: "song", id: detail.song.id }
      const server = opts.server !== undefined ? opts.server : (detail.settings ?? null)
      const mixer = s.mixer
      past = []
      future = []
      // The song record's length lets the charts and tempo map show before the stems are decoded.
      set({ songId: detail.song.id, upNextKey: opts.key ?? null, detail, settingsScope: scope, settingsServer: server, status: "loading", loadProgress: 0, error: null, mixer, duration: detail.song.duration_s ?? 0, loop: null, pendingA: null, playing: false, peaks: null, analysis: null, speed: s.speed, targetBpm: s.target_bpm, halfDoubleTime: s.half_double_time, semitones: s.semitones, keyEnabled: s.key_enabled, transposed: s.transposed, metronome: s.metronome, clickSound: s.click_sound, canShift: null, markers: normalizeMarkers(detail.tempo_markers ?? defaultMarkers()), canUndo: false, canRedo: false })
      applySpeed()
      e.setMetronome(get().metronome)
      e.setClickSound(get().clickSound)
      e.setOutputOffset(get().outputOffset)
      applyKey()
      applyGrid()
      void e.loadShifter().then((ok) => engine === e && set({ canShift: ok }))
      wire(e)
      // A song kept offline plays from its cached files.
      const src = await localSources(detail)
      if (engine !== e) return src.release()
      try {
        // Beat/chord analysis is optional and never blocks playback.
        const analysisPromise = src.analysis ? fetchAnalysis(src.analysis) : Promise.resolve(null)
        void analysisPromise.then((analysis) => {
          if (engine !== e || !analysis) return
          set({ analysis })
          applyGrid()
        })
        const peaksPromise = src.peaks ? fetchPeaks(src.peaks) : Promise.resolve(null)
        void Promise.allSettled([analysisPromise, peaksPromise]).then(() => setTimeout(src.release, 60_000))
        await e.load(src.stems, (p) => engine === e && set({ loadProgress: p }), abort.signal)
        if (engine !== e) return
        e.setMixer(mixer)
        let peaks = await peaksPromise
        if (!peaks) peaks = peaksOf(e)
        if (engine !== e) return
        set({ status: "ready", duration: e.duration, peaks, loadProgress: 1, markers: normalizeMarkers(get().markers, e.duration) })
        applyGrid()
        if (opts.entrance) e.seek(opts.entrance.start)
        if (!opts.autoplay) return
        // A count-in from the song's own meter and a fixed BPM need its detected beats when the tempo map leaves them to
        // the analysis.
        if ((opts.entrance?.countIn || get().targetBpm !== null) && !get().analysis) await Promise.race([analysisPromise, new Promise((r) => setTimeout(r, 3000))])
        if (engine !== e) return
        enter(e, opts.entrance, notBefore)
      } catch (err) {
        if (engine !== e || (err instanceof DOMException && err.name === "AbortError")) return
        set({ status: "error", error: err instanceof Error ? err.message : "Could not load the stems" })
      }
    },
    unload(opts) {
      abort?.abort()
      abort = null
      engine?.dispose()
      engine = null
      endAt = null
      if (opts?.keepNext) cancelHandoff()
      else dropStandby()
      // iOS lets the silent element start only inside a tap, so the next song keeps it running rather than restarting it.
      if (!opts?.keepAlive) stopKeepAlive()
      past = []
      future = []
      set({ songId: null, upNextKey: null, detail: null, settingsScope: null, settingsServer: null, status: "idle", playing: false, duration: 0, loop: null, pendingA: null, peaks: null, analysis: null, speed: 1, targetBpm: null, speeds: constantSpeed(1), semitones: 0, keyEnabled: true, markers: defaultMarkers(), grid: { beats: [], bars: [] }, canUndo: false, canRedo: false })
    },
    play(countIn) {
      if (!engine || get().status !== "ready") return
      startKeepAlive() // inside the user gesture
      set({ playing: true })
      const e = engine
      e.play(countIn).catch(() => engine === e && set({ playing: false }))
    },
    applySettings(st, scope, server) {
      set({ mixer: st.mixer, speed: st.speed, targetBpm: st.target_bpm, halfDoubleTime: st.half_double_time, semitones: st.semitones, keyEnabled: st.key_enabled, transposed: st.transposed, metronome: st.metronome, clickSound: st.click_sound, settingsScope: scope, settingsServer: server })
      engine?.setMixer(st.mixer)
      applySpeed()
      engine?.setMetronome(st.metronome)
      engine?.setClickSound(st.click_sound)
      applyKey()
    },
    pause() {
      engine?.pause()
      stopKeepAlive()
      set({ playing: false })
    },
    toggle() {
      if (get().playing) get().pause()
      else get().play()
    },
    seek(t) {
      engine?.seek(t)
    },
    skip(delta) {
      if (engine) engine.seek(engine.position + delta)
    },
    setVolume: (name, v) => updateMixer((m) => ({ ...m, volumes: { ...m.volumes, [name]: Math.min(1, Math.max(0, v)) } })),
    resetVolume: (name) => updateMixer((m) => ({ ...m, volumes: { ...m.volumes, [name]: 1 } })),
    toggleMute: (name) => updateMixer((m) => ({ ...m, muted: toggleIn(m.muted, name) })),
    toggleSolo: (name) => updateMixer((m) => ({ ...m, soloed: toggleIn(m.soloed, name) })),
    preset: (p) => updateMixer((m) => applyPreset(m, p)),
    cycleLoop() {
      const { loop, pendingA, duration } = get()
      const pos = getPosition()
      if (loop) return get().clearLoop()
      if (pendingA === null) return set({ pendingA: pos })
      const { a, b } = clampLoop(pendingA, pos, duration)
      set({ pendingA: null })
      applyLoop({ a, b, enabled: true })
    },
    setLoop(a, b) {
      const c = clampLoop(a, b, get().duration)
      set({ pendingA: null })
      applyLoop({ ...c, enabled: true })
    },
    clearLoop() {
      set({ pendingA: null })
      applyLoop(null)
    },
    setMetronome(enabled) {
      set({ metronome: enabled })
      engine?.setMetronome(enabled)
    },
    setClickSound(id) {
      set({ clickSound: id })
      saveClickSound(id)
      engine?.setClickSound(id)
    },
    setOutputOffset(ms) {
      const outputOffset = clampOffset(ms)
      set({ outputOffset })
      saveOutputOffset(outputOffset)
      engine?.setOutputOffset(outputOffset)
      standby?.engine.setOutputOffset(outputOffset)
    },
    setSpeed(speed) {
      set({ speed: Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed)), targetBpm: null })
      applySpeed()
    },
    setTargetBpm(bpm) {
      set({ targetBpm: bpm === null ? null : clampTarget(bpm) })
      applySpeed()
    },
    setHalfDoubleTime(enabled) {
      set({ halfDoubleTime: enabled })
      applySpeed()
    },
    setSemitones(n) {
      const st = Math.min(MAX_SEMITONES, Math.max(-MAX_SEMITONES, Math.round(n)))
      set({ semitones: st, keyEnabled: true })
      applyKey()
    },
    setKeyEnabled(enabled) {
      set({ keyEnabled: enabled })
      applyKey()
    },
    toggleTransposed(name) {
      const transposed = toggleStem(get().transposed, name)
      set({ transposed })
      saveTransposed(transposed)
      applyKey()
    },
    setMarkers(markers, opts = {}) {
      // A drag that ends where it began (a locked marker snapping back) is no edit: just end the preview.
      if (opts.from && !opts.draft && JSON.stringify(markers) === JSON.stringify(opts.from)) {
        const grid = buildGrid(opts.from, get().analysis, get().duration)
        set({ markers: opts.from, grid, markersDraft: false })
        engine?.setClicks(markerClicks(grid, opts.from, get().duration))
        return
      }
      if (opts.from && !opts.draft) {
        past = [...past, opts.from].slice(-HISTORY)
        future = []
      }
      showMarkers(markers, !!opts.draft)
    },
    undo() {
      const prev = past.pop()
      if (!prev) return
      future.push(get().markers)
      showMarkers(prev, false)
    },
    redo() {
      const next = future.pop()
      if (!next) return
      past.push(get().markers)
      showMarkers(next, false)
    },
  }
})

// --- Starting songs ---------------------------------------------------------------------------------------------------

/** Hands the loaded engine's events to the store. */
function wire(e: StemEngine) {
  e.onShiftUnavailable = () => engine === e && usePlayer.setState({ canShift: false })
  e.onEnded = () => {
    if (engine !== e) return
    endedAt = endAt
    endAt = null
    usePlayer.setState({ playing: false })
    if (!songEnded()) stopKeepAlive()
  }
  e.onSpeedChange = (speed) => engine === e && usePlayer.setState({ speed })
  e.onEndChange = (end) => {
    if (engine !== e) return
    endAt = end
    armHandoff()
  }
}

/**
 * Plays the loaded song as `entrance` says (count-in first), as soon as it can or with its count-in starting no earlier
 * than context time `notBefore`. Outside a tap, so it relies on the context and keep-alive element still running.
 */
function enter(e: StemEngine, entrance: Entrance | undefined, notBefore = 0) {
  const { grid } = usePlayer.getState()
  const clicks = entrance?.countIn ? countInClicks(grid, e.position, e.currentSpeed, entrance.countIn) : []
  const lead = Math.max(0, ...clicks.map((c) => c.before))
  startKeepAlive()
  usePlayer.setState({ playing: true })
  e.play(clicks, notBefore ? notBefore + lead : 0).catch(() => engine === e && usePlayer.setState({ playing: false }))
}

// --- The next song, loaded in the background ----------------------------------------------------------------------------

type Standby = {
  key: string
  engine: StemEngine
  detail: SongDetail
  settings: PlaybackSettings
  scope: SettingsScope
  server: PlaybackSettings | null
  abort: AbortController
  /** Resolves true once loaded, false if it failed or was dropped. */
  ready: Promise<boolean>
  loaded: boolean
  analysis: Analysis | null
  peaks: Peaks | null
  markers: TempoMarker[]
  grid: BeatGrid
  speeds: SpeedPlan
  canShift: boolean | null
}
let standby: Standby | null = null
/** What the standby engine is scheduled to (its start, entrance and speeds), null when it is not. */
let handoffSig: string | null = null

export const standbyKey = () => standby?.key ?? null

const setNext = (sb: Standby, p: Partial<NextSong>) => {
  if (standby === sb) usePlayer.setState((st) => ({ next: st.next ? { ...st.next, ...p } : st.next }))
}

/** Gives the next song's engine its settings set; a fixed BPM waits for its beat grid. */
function configure(sb: Standby) {
  const { engine: e, settings: s } = sb
  sb.speeds = planFor(s, sb.markers, sb.grid)
  e.setSpeeds(sb.speeds)
  e.setMetronome(s.metronome)
  e.setClickSound(s.click_sound)
  e.setOutputOffset(usePlayer.getState().outputOffset)
  e.setPitch(heardSemitones(s.semitones, s.key_enabled), s.transposed)
  e.setMixer(s.mixer)
}

/**
 * Loads the Up Next item `key` in an engine of its own while the current song plays: stems downloaded and decoded,
 * the stretchers its speed and key need built, its beat grid worked out. Once in, it is scheduled to start on the audio
 * clock where the current song ends plus the gap (see armHandoff), or waits to be shown when the current song stops.
 * Resolves true once ready.
 */
export function prepareStandby(key: string, title: string, detail: SongDetail, opts: Pick<LoadOptions, "settings" | "scope" | "server">): Promise<boolean> {
  dropStandby()
  const settings = opts.settings ?? initialSettings(detail.song.id, detail.settings)
  const e = new StemEngine()
  const sb: Standby = {
    key,
    engine: e,
    detail,
    settings,
    scope: opts.scope ?? { kind: "song", id: detail.song.id },
    server: opts.server !== undefined ? opts.server : (detail.settings ?? null),
    abort: new AbortController(),
    ready: Promise.resolve(false),
    loaded: false,
    analysis: null,
    peaks: null,
    markers: [],
    grid: { beats: [], bars: [] },
    speeds: constantSpeed(1),
    canShift: null,
  }
  configure(sb)
  standby = sb
  usePlayer.setState({ next: { key, title, status: "loading", progress: 0, error: null } })
  sb.ready = (async () => {
    try {
      const shift = e.loadShifter()
      const src = await localSources(detail)
      if (standby !== sb) {
        src.release()
        return false
      }
      try {
        const analysisPromise = src.analysis ? fetchAnalysis(src.analysis) : Promise.resolve(null)
        const peaksPromise = src.peaks ? fetchPeaks(src.peaks) : Promise.resolve(null)
        await e.load(src.stems, (p) => setNext(sb, { progress: Math.min(0.99, p) }), sb.abort.signal)
        const [analysis, peaks, canShift] = await Promise.all([analysisPromise, peaksPromise, shift])
        const markers = normalizeMarkers(detail.tempo_markers ?? defaultMarkers(), e.duration)
        const grid = buildGrid(markers, analysis, e.duration)
        Object.assign(sb, { markers, grid })
        configure(sb)
        e.setClicks(markerClicks(grid, markers, e.duration))
        e.prepareSound()
        await e.stretchReady()
        if (standby !== sb) return false
        Object.assign(sb, { loaded: true, analysis, peaks: peaks ?? peaksOf(e), canShift })
        setNext(sb, { status: "ready", progress: 1 })
        armHandoff()
        return true
      } finally {
        setTimeout(src.release, 60_000)
      }
    } catch (err) {
      if (standby !== sb || sb.abort.signal.aborted) return false
      setNext(sb, { status: "error", error: err instanceof Error ? err.message : "Could not load the next song" })
      return false
    }
  })()
  return sb.ready
}

/** Shows that the next song could not even be looked up (no network), for the stage to say so. */
export function standbyFailed(key: string, title: string, error: string) {
  dropStandby()
  usePlayer.setState({ next: { key, title, status: "error", progress: 0, error } })
}

/** Forgets the next song (Up Next changed, or playback stopped). */
export function dropStandby() {
  const sb = standby
  standby = null
  handoffSig = null
  if (sb) {
    sb.abort.abort()
    sb.engine.dispose()
  }
  if (usePlayer.getState().next) usePlayer.setState({ next: null })
}

/** A different settings set for the next song (the settings source changed). */
export function setStandbySettings(key: string, settings: PlaybackSettings, scope: SettingsScope, server: PlaybackSettings | null) {
  const sb = standby
  if (!sb || sb.key !== key) return
  cancelHandoff()
  Object.assign(sb, { settings, scope, server })
  configure(sb)
  void sb.engine.stretchReady().then(() => standby === sb && armHandoff())
}

/**
 * Keeps the next song on the set it shares with the current one (listening settings, or the same song twice) as that
 * set is edited. Left as it was loaded, it would bring the old values back, and save them, when it is shown.
 */
function followSharedSettings(st: PlayerState) {
  const sb = standby
  if (!sb || !st.settingsScope || scopeKey(st.settingsScope) !== scopeKey(sb.scope)) return
  const settings = settingsOf(st)
  if (sameSettings(settings, sb.settings)) return
  // The engine changes key, speed and mixer in place, keeping a scheduled start; count-in clicks keep their old sound.
  if (settings.click_sound !== sb.settings.click_sound) cancelHandoff()
  sb.settings = settings
  configure(sb)
  // Schedules it again if its speeds changed (its count-in follows them).
  armHandoff()
}
usePlayer.subscribe(followSharedSettings)

function cancelHandoff() {
  if (standby?.engine.isPlaying) standby.engine.pause()
  handoffSig = null
}

/**
 * Keeps the next song scheduled to start where the current one ends plus the gap (its count-in first) while the
 * current one plays straight on into it, and unscheduled otherwise. Called whenever any of that may have changed.
 */
export function armHandoff() {
  const sb = standby
  if (!sb?.loaded) return
  const follow = hooks.follow()
  const at = follow && follow.key === sb.key && endAt !== null && engine?.isPlaying ? endAt + follow.gap : null
  const entrance = hooks.entrance(sb.key)
  const sig = at === null ? null : JSON.stringify([at, entrance, sb.speeds])
  if (sig === handoffSig) return
  if (sb.engine.isPlaying) sb.engine.pause()
  handoffSig = sig
  sb.engine.seek(entrance.start)
  if (at === null) return
  const clicks = entrance.countIn ? countInClicks(sb.grid, entrance.start, sectionAt(sb.speeds, entrance.start).speed, entrance.countIn) : []
  const lead = Math.max(0, ...clicks.map((c) => c.before))
  void sb.engine.play(clicks, at + lead)
}

/**
 * Shows the next song loaded in the background as the current one, if it is the Up Next item `key` (waiting for it to
 * finish loading). One already scheduled by armHandoff keeps its start when the last song ended by itself (`after` set);
 * otherwise it starts now when `autoplay`, its count-in no earlier than `after` seconds after that end. `wanted` is
 * asked again after waiting, and `onShown` runs as it is shown. False when there is none for `key` or it failed.
 */
export async function takeStandby(key: string, opts: { autoplay: boolean; after?: number; wanted: () => boolean; onShown: () => void }): Promise<boolean> {
  const sb = standby
  if (!sb || sb.key !== key) return false
  if (!sb.loaded && !(await sb.ready)) {
    if (standby === sb) dropStandby()
    return false
  }
  if (standby !== sb || !opts.wanted()) return false
  const natural = opts.after !== undefined
  const notBefore = natural && endedAt !== null ? endedAt + opts.after! : 0
  if (!natural) cancelHandoff()
  const scheduled = sb.engine.isPlaying
  standby = null
  handoffSig = null
  abort?.abort()
  abort = null
  engine?.dispose()
  engine = sb.engine
  endAt = null
  past = []
  future = []
  wire(sb.engine)
  const s = sb.settings
  usePlayer.setState({
    songId: sb.detail.song.id, upNextKey: sb.key, next: null, detail: sb.detail, settingsScope: sb.scope, settingsServer: sb.server, status: "ready",
    loadProgress: 1, error: null, playing: scheduled, duration: sb.engine.duration, mixer: s.mixer, loop: null, pendingA: null, peaks: sb.peaks,
    analysis: sb.analysis, speed: sb.engine.currentSpeed, targetBpm: s.target_bpm, halfDoubleTime: s.half_double_time, speeds: sb.speeds, semitones: s.semitones, keyEnabled: s.key_enabled, transposed: s.transposed, metronome: s.metronome,
    clickSound: s.click_sound, canShift: sb.canShift, markers: sb.markers, grid: sb.grid, canUndo: false, canRedo: false,
  })
  // A scheduled engine reported its end before it was wired.
  endAt = sb.engine.scheduledEnd
  opts.onShown()
  if (!scheduled) {
    const entrance = hooks.entrance(key)
    sb.engine.seek(entrance.start)
    if (opts.autoplay) enter(sb.engine, entrance, notBefore)
    else stopKeepAlive()
  }
  return true
}

function peaksOf(e: StemEngine): Peaks {
  return { samplesPerSecond: 20, stems: Object.fromEntries(e.buffers.map((b) => [b.name, computePeaks(Array.from({ length: b.buffer.numberOfChannels }, (_, c) => b.buffer.getChannelData(c)), b.buffer.sampleRate, 20)])) }
}
