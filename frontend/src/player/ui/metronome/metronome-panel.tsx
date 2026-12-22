import { useState, type ReactElement } from "react"
import { PanelSetting } from "@/components/app/panel-parts"
import { ResponsivePanel } from "@/components/app/responsive-panel"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { describeSection, TARGET_BPM } from "@/player/speed-plan"
import { getPosition, usePlayer } from "@/player/store"
import { speedFor, tempoMarking, tempoRange, tempoUnit, tempoValue } from "@/player/tempo"
import { AutoClickNote, ClickPatternGrid } from "@/player/ui/metronome/click-pattern"
import { MarkerNavigator } from "@/player/ui/metronome/marker-navigator"
import { ClickSoundPicker } from "@/player/ui/metronome/sound-picker"
import { usePlayheadMarker } from "@/player/ui/metronome/use-playhead-marker"
import { ShiftUnavailable } from "@/player/ui/practice-sheets"
import { TickDial } from "@/player/ui/tick-dial"
import { usePlayheadTempo } from "@/player/ui/use-playhead-tempo"

type Tab = "click" | "speed"

/** Where Fixed BPM starts in a song without a tempo of its own. */
const DEFAULT_TARGET = 120

/** The click pattern of the marker under the playhead (or the note for an auto marker), and the sound. */
function ClickTab({ index }: { index: number }) {
  const marker = usePlayer((s) => s.markers[index])
  return (
    <>
      {marker?.kind === "manual" ? <ClickPatternGrid marker={marker} index={index} /> : <AutoClickNote index={index} />}
      <ClickSoundPicker />
    </>
  )
}

/**
 * The speed dial. A song normally has one speed, a single multiplier for every section, and the dial reads in BPM of
 * the section under the playhead (the navigator's marker). With Fixed BPM on it sets the tempo every section is brought
 * to instead (docs/playback.md). Switching either way keeps the speed heard here.
 */
function SpeedTab() {
  const speed = usePlayer((s) => s.speed)
  const target = usePlayer((s) => s.targetBpm)
  const halfDouble = usePlayer((s) => s.halfDoubleTime)
  const speeds = usePlayer((s) => s.speeds)
  const playhead = usePlayheadTempo().bpm
  const { setSpeed, setTargetBpm, setHalfDoubleTime } = usePlayer.getState()
  const fixed = target !== null
  const baseBpm = playhead ? Math.round(playhead) : null
  const heard = tempoValue(speed, baseBpm)
  const note = fixed ? describeSection(speeds, getPosition(), target) : null
  const value = fixed ? Math.round(target) : heard
  const inBpm = fixed || baseBpm !== null
  const { min, max } = fixed ? TARGET_BPM : tempoRange(baseBpm)
  return (
    <>
      <p className="text-center text-sm text-muted-foreground">{inBpm ? tempoMarking(value) : "Speed"}</p>
      <TickDial
        key={fixed ? "fixed" : "speed"}
        label={inBpm ? "Tempo" : "Speed"}
        min={min}
        max={max}
        value={value}
        original={Math.round(tempoUnit(baseBpm))}
        onReset={fixed ? () => setSpeed(1) : undefined}
        onChange={(v) => (fixed ? setTargetBpm(v) : setSpeed(speedFor(v, baseBpm)))}
        display={inBpm ? value : `${value}%`}
        valueText={inBpm ? `${value} BPM` : `${value} percent`}
      />
      <PanelSetting label="Fixed BPM">
        <Switch aria-label="Fixed BPM" checked={fixed} onCheckedChange={(on) => setTargetBpm(on ? (baseBpm ? heard : DEFAULT_TARGET) : null)} />
      </PanelSetting>
      {fixed && (
        <>
          <PanelSetting label="Allow half / double time">
            <Switch aria-label="Allow half / double time" checked={halfDouble} onCheckedChange={setHalfDoubleTime} />
          </PanelSetting>
          {note && <p className="text-center text-sm text-muted-foreground" aria-live="polite">{note}</p>}
        </>
      )}
      <ShiftUnavailable />
    </>
  )
}

/**
 * Metronome: on/off in the header, then the tempo marker under the playhead (‹ › seek between markers) with its
 * click pattern and sound, or the speed dial.
 */
export function MetronomePanel({ trigger }: { trigger: ReactElement }) {
  const enabled = usePlayer((s) => s.metronome)
  const { setMetronome } = usePlayer.getState()
  const [tab, setTab] = useState<Tab>("click")
  const index = usePlayheadMarker()
  return (
    <ResponsivePanel title="Metronome" size="wide" trigger={trigger} action={<Switch aria-label="Metronome click" checked={enabled} onCheckedChange={setMetronome} />}>
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="items-center">
        <TabsList variant="segmented" aria-label="Metronome view">
          <TabsTrigger value="click">Click</TabsTrigger>
          <TabsTrigger value="speed">Speed</TabsTrigger>
        </TabsList>
      </Tabs>
      <MarkerNavigator index={index} />
      {tab === "click" ? <ClickTab index={index} /> : <SpeedTab />}
    </ResponsivePanel>
  )
}
