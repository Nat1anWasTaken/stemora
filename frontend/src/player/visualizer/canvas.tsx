import { useEffect, useMemo, useRef } from "react"
import type { StemName } from "@/lib/api"
import { effectiveGain, STEM_NAMES } from "@/player/mixer"
import { getAnalysers, getPosition, usePlayer } from "@/player/store"
import { heardSemitones } from "@/player/transpose"
import { DrumCursor, OnsetDetector, type DrumHit } from "@/player/visualizer/drum-events"
import { LevelMeter } from "@/player/visualizer/levels"
import { readPalette } from "@/player/visualizer/palette"
import { flashLimiter, type Frame, type Scene, type SceneId } from "@/player/visualizer/scene"
import { createLanesScene } from "@/player/visualizer/scene-lanes"
import { createOrbScene } from "@/player/visualizer/scene-orb"
import type { Timeline } from "@/player/visualizer/timeline"

const MAX_DPR = 2
const SCENE_FACTORY: Record<SceneId, () => Scene> = { orb: createOrbScene, lanes: createLanesScene }

/**
 * The visualizer's canvas and its one animation loop: each frame reads the playhead, the moment in the song, the
 * stems' levels and the drum hits crossed since the last frame, and hands them to the current scene. Stops with the
 * page (requestAnimationFrame does not run in hidden tabs) and draws at most at device pixel ratio 2.
 */
export function VisualizerCanvas({ scene, timeline, hits, reducedMotion }: { scene: SceneId; timeline: Timeline; hits: DrumHit[]; reducedMotion: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const scenes = useRef<Partial<Record<SceneId, Scene>>>({})
  const hitTimes = useMemo(() => hits.map((h) => h.time), [hits])
  // Latest props for the loop, without restarting it.
  const props = useRef({ scene, timeline, hits, hitTimes, reducedMotion })
  useEffect(() => {
    props.current = { scene, timeline, hits, hitTimes, reducedMotion }
  })

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx) return
    let width = 0
    let height = 0
    let dpr = 1
    const resize = () => {
      const box = canvas.getBoundingClientRect()
      dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1)
      width = box.width
      height = box.height
      canvas.width = Math.max(1, Math.round(width * dpr))
      canvas.height = Math.max(1, Math.round(height * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    const palette = readPalette()
    const meter = new LevelMeter()
    const onsets = new OnsetDetector()
    const flash = flashLimiter(3)
    let cursor = new DrumCursor(props.current.hits)
    let cursorHits = props.current.hits
    let lastScene: SceneId | null = null
    let lastNow = performance.now() / 1000
    let lastT = getPosition()
    let raf = 0

    const tick = (ms: number) => {
      raf = requestAnimationFrame(tick)
      if (width === 0 || height === 0) return
      const { scene: id, timeline: tl, hits: all, hitTimes: times, reducedMotion: calm } = props.current
      const now = ms / 1000
      const dt = Math.min(0.1, Math.max(0, now - lastNow))
      lastNow = now
      if (all !== cursorHits) {
        cursor = new DrumCursor(all)
        cursorHits = all
      }
      const scene = (scenes.current[id] ??= SCENE_FACTORY[id]())
      const st = usePlayer.getState()
      const t = getPosition()
      // A jump (seek, loop wrap, new song) clears the scene's leftovers.
      if (id !== lastScene || t < lastT - 0.05 || t > lastT + 0.5) {
        scene.reset()
        lastScene = id
      }
      lastT = t
      const semitones = heardSemitones(st.semitones, st.keyEnabled)
      const gains = Object.fromEntries(STEM_NAMES.map((n) => [n, effectiveGain(n, st.mixer)])) as Record<StemName, number>
      meter.update(getAnalysers(), (n) => (st.playing ? tl.stemAt(n, t) * gains[n] : 0))
      // The cursor always advances (so unmuting fires nothing stale), but hits only show while the drums are heard.
      let frameHits: DrumHit[] = cursor.advance(t)
      if (!st.playing || gains.drums === 0) frameHits = []
      else if (cursor.empty) frameHits = onsets.detect(meter.levels.drums, now).map((kind) => ({ time: t, kind }))
      const frame: Frame = {
        t,
        now,
        dt,
        width,
        height,
        pixelRatio: dpr,
        playing: st.playing,
        moment: tl.at(t, semitones),
        levels: meter.levels,
        hits: frameHits,
        allHits: all,
        hitTimes: times,
        gains,
        semitones,
        timeline: tl,
        palette,
        reducedMotion: calm,
        allowFlash: () => flash(now),
      }
      scene.draw(ctx, frame)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  return <canvas ref={ref} aria-hidden className="absolute inset-0 size-full" />
}
