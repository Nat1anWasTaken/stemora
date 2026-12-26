import { FastForward, Hash, Loader2, Metronome, Pause, Play, Rewind } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Slider } from "@/components/ui/slider"
import { formatClock, formatRemaining } from "@/lib/format"
import { usePlayer } from "@/player/store"
import { heardSemitones } from "@/player/transpose"
import { MetronomePanel } from "@/player/ui/metronome/metronome-panel"
import { KeyPanel } from "@/player/ui/practice-sheets"
import { usePosition } from "@/player/ui/use-position"
import { useState, type KeyboardEvent } from "react"

export function SeekBar() {
  const duration = usePlayer((s) => s.duration)
  const ready = usePlayer((s) => s.status === "ready")
  const { seek, skip } = usePlayer.getState()
  const [drag, setDrag] = useState<number | null>(null)
  const pos = usePosition()
  const shown = drag ?? pos
  // The slider's 0.01 s step suits the mouse only: its keys move as far as the player's own arrow shortcuts.
  const onKeyDownCapture = (e: KeyboardEvent) => {
    if (!ready || e.ctrlKey || e.metaKey || e.altKey) return
    const forward = ["ArrowRight", "ArrowUp", "PageUp"].includes(e.key)
    if (!forward && !["ArrowLeft", "ArrowDown", "PageDown"].includes(e.key)) return
    e.preventDefault()
    skip((forward ? 1 : -1) * (e.shiftKey || e.key.startsWith("Page") ? 30 : 10))
  }
  return (
    <div className="flex flex-col gap-0.5" onKeyDownCapture={onKeyDownCapture}>
      <Slider
        aria-label="Seek"
        min={0}
        max={Math.max(duration, 0.01)}
        step={0.01}
        disabled={!ready}
        formatHint={formatClock}
        value={Math.min(shown, duration)}
        onValueChange={(v) => setDrag(Array.isArray(v) ? v[0] : v)}
        onValueCommitted={(v) => {
          seek(Array.isArray(v) ? v[0] : v)
          // `pos` catches up with the seek on the next frame; hold the dropped value until then, or the thumb flashes back.
          requestAnimationFrame(() => setDrag(null))
        }}
      />
      <div className="flex justify-between px-0.5 text-sm text-muted-foreground tabular-nums">
        <time>{formatClock(shown)}</time>
        <time>{formatRemaining(shown, duration)}</time>
      </div>
    </div>
  )
}

export function Transport() {
  const playing = usePlayer((s) => s.playing)
  const status = usePlayer((s) => s.status)
  const metronome = usePlayer((s) => s.metronome)
  const tempoChanged = usePlayer((s) => s.speed !== 1 || s.targetBpm !== null)
  const keyOn = usePlayer((s) => heardSemitones(s.semitones, s.keyEnabled) !== 0)
  const { toggle, skip } = usePlayer.getState()
  const ready = status === "ready"
  return (
    <div className="flex items-center justify-between gap-1">
      <MetronomePanel trigger={<Button variant="toggle" size="icon-lg" aria-label="Metronome and tempo" aria-pressed={metronome || tempoChanged}><Metronome /></Button>} />
      <Button variant="ghost" size="icon-lg" aria-label="Back 10 seconds" disabled={!ready} onClick={() => skip(-10)}><Rewind /></Button>
      <Button variant="play" size="icon-xl" aria-label={playing ? "Pause" : "Play"} disabled={!ready} onClick={toggle}>
        {status === "loading" ? <Loader2 className="animate-spin" /> : playing ? <Pause key="pause" className="animate-in fill-current duration-200 zoom-in-50 fade-in" /> : <Play key="play" className="animate-in fill-current duration-200 zoom-in-50 fade-in" />}
      </Button>
      <Button variant="ghost" size="icon-lg" aria-label="Forward 10 seconds" disabled={!ready} onClick={() => skip(10)}><FastForward /></Button>
      <KeyPanel trigger={<Button variant="toggle" size="icon-lg" aria-label="Key" aria-pressed={keyOn}><Hash /></Button>} />
    </div>
  )
}
