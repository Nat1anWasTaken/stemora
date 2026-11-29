import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useLocation, useNavigate, useParams } from "react-router"
import { ChevronDown, Circle, Loader2, Maximize, Minimize, Rows3 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useCommands } from "@/hooks/use-commands"
import { useIsDesktop, useMediaQuery } from "@/hooks/use-media"
import { useThemeColor } from "@/hooks/use-theme-color"
import { useWakeLock } from "@/hooks/use-wake-lock"
import type { SongDetail } from "@/lib/api"
import { useSong } from "@/lib/queries"
import { cn } from "@/lib/utils"
import { transposeChord } from "@/player/analysis"
import { getPosition, usePlayer } from "@/player/store"
import { heardSemitones } from "@/player/transpose"
import { useSections } from "@/player/ui/beats"
import { usePlayerEnvironment } from "@/player/ui/player"
import { SeekBar, Transport } from "@/player/ui/transport"
import { usePlayheadTempo, formatBpm } from "@/player/ui/use-playhead-tempo"
import { useSheetDrag } from "@/player/ui/use-sheet-drag"
import { openSong } from "@/player/up-next"
import { VisualizerCanvas } from "@/player/visualizer/canvas"
import { mergeHits } from "@/player/visualizer/drum-events"
import { SCENE_LABEL, SCENES, type SceneId } from "@/player/visualizer/scene"
import { buildTimeline, type Timeline } from "@/player/visualizer/timeline"

const SCENE_KEY = "stemora:viz-scene"
const HIDE_AFTER = 3000

function useScene(): [SceneId, (s: SceneId) => void] {
  const [scene, setScene] = useState<SceneId>(() => {
    try {
      const v = localStorage.getItem(SCENE_KEY)
      return (SCENES as readonly string[]).includes(v ?? "") ? (v as SceneId) : "orb"
    } catch {
      return "orb"
    }
  })
  return [scene, (s) => {
    setScene(s)
    try {
      localStorage.setItem(SCENE_KEY, s)
    } catch {
      /* this visit only */
    }
  }]
}

/** The overlay shows on any pointer movement, tap or focus, hides after a few idle seconds, and stays while paused. */
function useAutoHide(pinned: boolean) {
  const [idle, setIdle] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pinnedRef = useRef(pinned)
  const arm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = pinnedRef.current ? null : setTimeout(() => setIdle(true), HIDE_AFTER)
  }, [])
  const poke = useCallback(() => {
    setIdle(false)
    arm()
  }, [arm])
  useEffect(() => {
    pinnedRef.current = pinned
    arm()
  }, [pinned, arm])
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const shown = pinned || !idle
  const toggle = useCallback(() => {
    if (shown && !pinnedRef.current) {
      if (timer.current) clearTimeout(timer.current)
      setIdle(true)
    } else poke()
  }, [shown, poke])
  return { shown, poke, toggle }
}

function useFullscreen() {
  const supported = typeof document !== "undefined" && !!document.documentElement.requestFullscreen
  const [on, setOn] = useState(() => typeof document !== "undefined" && !!document.fullscreenElement)
  useEffect(() => {
    const sync = () => setOn(!!document.fullscreenElement)
    document.addEventListener("fullscreenchange", sync)
    return () => {
      document.removeEventListener("fullscreenchange", sync)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])
  const toggle = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void document.documentElement.requestFullscreen?.().catch(() => {})
  }, [])
  return { supported, on, toggle }
}

/** The song's beats, chords, sections and envelope as the scenes read them, rebuilt when the tempo map changes. */
function useTimeline(): Timeline {
  const grid = usePlayer((s) => s.grid)
  const chords = usePlayer((s) => s.analysis?.chords)
  const peaks = usePlayer((s) => s.peaks)
  const duration = usePlayer((s) => s.duration)
  const sections = useSections()
  return useMemo(() => buildTimeline({ grid, chords: chords ?? [], sections, peaks, duration }), [grid, chords, sections, peaks, duration])
}

type HudInfo = { chord: string | null; next: string | null; section: string | null; kind: string | null; bar: string | null }

/**
 * The words that go with the Orb: the chord heard now and the next one, the part of the song and the bar in it. On
 * portrait screens it moves up while the controls show, so it never sits under the seek bar.
 */
function OrbHud({ timeline, raised }: { timeline: Timeline; raised: boolean }) {
  const [info, setInfo] = useState<HudInfo>({ chord: null, next: null, section: null, kind: null, bar: null })
  const key = usePlayer((s) => s.analysis?.key ?? null)
  const semitones = usePlayer((s) => heardSemitones(s.semitones, s.keyEnabled))
  const speed = usePlayer((s) => s.speed)
  const tempo = usePlayheadTempo()
  useEffect(() => {
    let raf = 0
    let last = ""
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const st = usePlayer.getState()
      const m = timeline.at(getPosition() + 0.03, heardSemitones(st.semitones, st.keyEnabled))
      const next: HudInfo = {
        chord: m.chord,
        next: m.nextChord,
        section: m.section?.name ?? null,
        kind: m.section?.kind ?? null,
        bar: m.barsInSection > 0 && m.barInSection > 0 ? `${m.barInSection}/${m.barsInSection}` : null,
      }
      const k = JSON.stringify(next)
      if (k !== last) {
        last = k
        setInfo(next)
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [timeline])
  const heardKey = key ? transposeChord(key, semitones) : null
  const facts = [heardKey && `Key ${heardKey}`, tempo.bpm !== null && `${formatBpm(Math.round(tempo.bpm * speed))} BPM`].filter(Boolean).join(" · ")

  return (
    <div aria-live="off" className={cn("pointer-events-none absolute inset-x-0 flex flex-col items-center gap-1 px-6 text-center landscape:inset-x-auto landscape:top-1/2 landscape:bottom-auto landscape:left-8 landscape:-translate-y-1/2 landscape:items-start landscape:text-left", raised ? "bottom-1/4" : "bottom-1/6")}>
      {info.section && (
        <p data-section={info.kind ?? undefined} className="flex items-center gap-2 text-sm font-medium tracking-widest text-muted-foreground uppercase">
          <span aria-hidden className="size-2 rounded-full bg-section" />
          {info.section}
          {info.bar && <span className="tabular-nums">· bar {info.bar}</span>}
        </p>
      )}
      <p key={info.chord ?? "none"} className="animate-in font-heading text-7xl leading-none font-semibold duration-300 fade-in zoom-in-95 md:text-8xl">
        {info.chord ?? <span className="text-muted-foreground">·</span>}
      </p>
      <p className="h-7 text-xl text-muted-foreground">{info.next && <>then <span className="font-semibold text-foreground">{info.next}</span></>}</p>
      {facts && <p className="text-sm text-muted-foreground tabular-nums">{facts}</p>}
    </div>
  )
}

export function VisualizerPage() {
  const { id = "" } = useParams()
  const { data, error, isLoading } = useSong(id)
  useThemeColor("--visualizer-bg")
  if (isLoading) return <div className="grid min-h-app place-items-center bg-visualizer"><Loader2 className="animate-spin text-muted-foreground" /></div>
  if (error || !data || data.song.status !== "ready" || data.stems.length === 0) {
    return (
      <div className="mx-auto flex min-h-app max-w-sm flex-col items-center justify-center gap-4 px-4 text-center">
        <h1 className="text-2xl font-semibold">Nothing to show yet</h1>
        <p className="text-muted-foreground">{error?.message ?? "This song has no stems to visualize."}</p>
        <Button render={<Link to={data ? `/songs/${id}` : "/"} />}>{data ? "Back to the song" : "Back to library"}</Button>
      </div>
    )
  }
  return <Visualizer key={id} detail={data} />
}

/**
 * Visualizer (lean-back view): the song drawn from what Stemora knows about it, its separated stems live, the beat
 * grid, chords, sections and transcribed drum hits. Opened from the player's header; playback carries on across the
 * switch, and leaving goes back to the player. Two scenes, Orb and Lanes (V switches). Controls fade away while it plays.
 */
function Visualizer({ detail }: { detail: SongDetail }) {
  const { song } = detail
  const nav = useNavigate()
  const location = useLocation()
  const desktop = useIsDesktop()
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)")
  const playing = usePlayer((s) => s.playing)
  const status = usePlayer((s) => s.status)
  const drums = usePlayer((s) => s.analysis?.drums ?? null)
  const sectionName = useCurrentSection()
  const [scene, setScene] = useScene()
  const timeline = useTimeline()
  const hits = useMemo(() => mergeHits(drums), [drums])
  const { shown, poke, toggle } = useAutoHide(!playing)
  const fullscreen = useFullscreen()
  const sheet = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  usePlayerEnvironment()
  useWakeLock()

  const close = useCallback(() => {
    if (location.key !== "default") nav(-1)
    else nav(`/songs/${song.id}`, { replace: true })
  }, [location.key, nav, song.id])
  useSheetDrag(sheet, stage, close, !desktop)

  // Opened from a link: load the song unless it is the one playing. Up Next moving on follows into the next song.
  useEffect(() => {
    if (usePlayer.getState().songId !== song.id) void openSong(detail)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id])
  useEffect(
    () =>
      usePlayer.subscribe((s, prev) => {
        if (s.songId && s.songId !== prev.songId && s.songId !== song.id) nav(`/songs/${s.songId}/visualizer`, { replace: true })
      }),
    [song.id, nav],
  )

  const ready = () => usePlayer.getState().status === "ready"
  const player = () => usePlayer.getState()
  const nextScene = SCENES[(SCENES.indexOf(scene) + 1) % SCENES.length]
  useCommands(() => [
    { id: "player.toggle-play", title: "Play / pause", group: "Playback", keywords: ["start", "stop"], shortcut: "Space", enabled: ready, run: () => player().toggle() },
    { id: "player.back-10", title: "Skip back 10 s", group: "Playback", keywords: ["rewind"], shortcut: "ArrowLeft", repeat: true, enabled: ready, run: () => player().skip(-10) },
    { id: "player.forward-10", title: "Skip forward 10 s", group: "Playback", keywords: ["fast forward"], shortcut: "ArrowRight", repeat: true, enabled: ready, run: () => player().skip(10) },
    { id: "player.back-30", title: "Skip back 30 s", group: "Playback", keywords: ["rewind"], shortcut: "Shift+ArrowLeft", repeat: true, enabled: ready, run: () => player().skip(-30) },
    { id: "player.forward-30", title: "Skip forward 30 s", group: "Playback", keywords: ["fast forward"], shortcut: "Shift+ArrowRight", repeat: true, enabled: ready, run: () => player().skip(30) },
    { id: "player.restart", title: "Back to the start", group: "Playback", keywords: ["restart", "beginning"], shortcut: "Home", enabled: ready, run: () => player().seek(0) },
    { id: "player.cycle-loop", title: "Loop: set A, set B, clear", group: "Playback", keywords: ["repeat", "a-b"], shortcut: "L", enabled: ready, run: () => player().cycleLoop() },
    { id: "visualizer.scene", title: `Switch to ${SCENE_LABEL[nextScene]}`, group: "Visualizer", keywords: ["scene", "orb", "lanes", "view"], shortcut: "V", run: () => setScene(nextScene) },
    ...(fullscreen.supported ? [{ id: "visualizer.fullscreen", title: fullscreen.on ? "Exit full screen" : "Full screen", group: "Visualizer", keywords: ["fullscreen", "maximize"], shortcut: "F", run: fullscreen.toggle }] : []),
    { id: "visualizer.close", title: "Close visualizer", group: "Visualizer", keywords: ["exit", "back", "player"], shortcut: "Escape", run: close },
  ], "page")

  const fade = cn("transition-opacity duration-500", shown ? "opacity-100" : "pointer-events-none opacity-0")

  return (
    <div
      ref={sheet}
      className={cn("sheet-drag animate-sheet-in fixed inset-0 z-40 h-app overflow-hidden bg-visualizer", !shown && "cursor-none")}
      onPointerMove={(e) => e.pointerType === "mouse" && poke()}
      onFocusCapture={poke}
    >
      <div ref={stage} className="no-gestures absolute inset-0" onClick={toggle}>
        <VisualizerCanvas scene={scene} timeline={timeline} hits={hits} reducedMotion={reducedMotion} />
      </div>
      {scene === "orb" && <OrbHud timeline={timeline} raised={shown} />}

      <header className={cn("absolute inset-x-0 top-0 viz-fade-top pt-safe pr-safe pl-safe", fade)}>
        <div className="flex items-center gap-2 px-3 pt-2 pb-6 md:px-6">
          <Button variant="secondary" size="icon-lg" aria-label="Back to the player" onClick={close}><ChevronDown /></Button>
          <div className="flex min-w-0 flex-1 flex-col px-1">
            <h1 className="truncate text-lg leading-tight font-semibold">{song.title}</h1>
            <p className="truncate text-sm text-muted-foreground">{status === "loading" ? "Loading stems…" : sectionName ?? "Visualizer"}</p>
          </div>
          <Tabs value={scene} onValueChange={(v) => setScene(v as SceneId)}>
            <TabsList variant="pill" aria-label="Scene">
              <TabsTrigger value="orb" title="Orb (V)"><Circle />{desktop && SCENE_LABEL.orb}</TabsTrigger>
              <TabsTrigger value="lanes" title="Lanes (V)"><Rows3 />{desktop && SCENE_LABEL.lanes}</TabsTrigger>
            </TabsList>
          </Tabs>
          {fullscreen.supported && desktop && (
            <Button variant="secondary" size="icon-lg" aria-label={fullscreen.on ? "Exit full screen" : "Full screen"} title="Full screen (F)" onClick={fullscreen.toggle}>
              {fullscreen.on ? <Minimize /> : <Maximize />}
            </Button>
          )}
        </div>
      </header>

      <footer className={cn("absolute inset-x-0 bottom-0 viz-fade-bottom pr-safe pb-safe pl-safe", fade)}>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pt-10 pb-4 md:px-6">
          <SeekBar />
          <Transport />
        </div>
      </footer>
    </div>
  )
}

/** Name of the part under the playhead ("Chorus 2"), re-rendering only when it changes. */
function useCurrentSection(): string | null {
  const sections = useSections()
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const t = getPosition()
      const s = sections.find((x) => x.start <= t + 0.02 && t < x.end)
      setName(s?.name ?? null)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [sections])
  return name
}
