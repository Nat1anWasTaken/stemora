import { NumberStepper } from "@/components/app/number-stepper"
import { PanelSetting } from "@/components/app/panel-parts"
import { Button } from "@/components/ui/button"
import type { CountIn } from "@/lib/api"
import { COUNT_IN_BPM, countInPlan, describeCountIn, formatSeconds, MAX_COUNT_IN_BARS, MAX_COUNT_IN_BEATS } from "@/player/count-in"
import type { BeatGrid } from "@/player/tempo-map"

/**
 * A count-in's bars, clicks a bar and tempo (docs/playback.md, Count-in and start). Clicks a bar and tempo left unset
 * are the song's where it starts (`pos` on `grid`, heard at `speed`), shown in a quieter colour with what they come to,
 * so what the count-in will be is shown exactly. Used by the metronome's Count-in tab and a setlist song's dialog.
 */
export function CountInFields({ value, onChange, grid, pos, speed }: {
  value: CountIn
  onChange: (c: CountIn) => void
  grid: BeatGrid
  pos: number
  speed: number
}) {
  // What the song itself gives where it starts (one bar asked for, to read its meter and tempo).
  const fromSong = countInPlan(grid, pos, speed, { bars: 1, beats: null, bpm: null })
  const plan = value.bars > 0 ? countInPlan(grid, pos, speed, value) : null
  const set = (p: Partial<CountIn>) => onChange({ ...value, ...p })
  const bars = value.bars
  const songs = (p: Partial<CountIn>) => <Button variant="link" size="inline" onClick={() => set(p)}>Use the song's</Button>
  return (
    <div className="flex flex-col gap-3">
      <PanelSetting label="Bars">
        <NumberStepper label="Count-in bars" value={bars} min={0} max={MAX_COUNT_IN_BARS} step={1} zero="Off" unit={bars === 1 ? "bar" : "bars"} onChange={(v) => set({ bars: v })} />
      </PanelSetting>
      {bars > 0 && (
        <>
          <PanelSetting label="Clicks a bar">
            <div className="flex flex-col items-end gap-1">
              <NumberStepper label="Clicks a bar" value={value.beats ?? fromSong?.beats ?? 4} min={1} max={MAX_COUNT_IN_BEATS} step={1} derived={value.beats === null} onChange={(v) => set({ beats: v })} />
              {value.beats === null ? <span className="text-xs text-muted-foreground">{fromSong ? "The song's meter" : "No meter in the song here"}</span> : songs({ beats: null })}
            </div>
          </PanelSetting>
          <PanelSetting label="Tempo">
            <div className="flex flex-col items-end gap-1">
              <NumberStepper label="Count-in tempo" value={value.bpm ?? Math.round(fromSong?.bpm ?? 120)} min={COUNT_IN_BPM.min} max={COUNT_IN_BPM.max} step={1} unit="BPM" derived={value.bpm === null} onChange={(v) => set({ bpm: v })} />
              {value.bpm === null
                ? <span className="text-xs text-muted-foreground">{fromSong ? `The song's${speed !== 1 ? `, at ${Math.round(speed * 100)}% speed` : ""}` : "No tempo in the song here"}</span>
                : songs({ bpm: null })}
            </div>
          </PanelSetting>
        </>
      )}
      <p className="text-sm" aria-live="polite">
        {bars === 0
          ? <span className="text-muted-foreground">No count-in: the song starts at once.</span>
          : plan
            ? <><span className="font-semibold">{describeCountIn(plan)}</span> <span className="text-muted-foreground">· {formatSeconds(plan.seconds)} before the song</span></>
            : <span className="text-muted-foreground">The song has no beat grid here: set the clicks a bar and the tempo.</span>}
      </p>
    </div>
  )
}
