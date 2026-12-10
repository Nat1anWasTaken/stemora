import { Flag } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { formatClock } from "@/lib/format"
import { useSetlist, useSetlistActions } from "@/lib/queries"
import { usePlayer } from "@/player/store"
import { useUpNext } from "@/player/up-next"

/**
 * The song in the player as a setlist entry (docs/playback.md, Count-in and start): where it starts, and a way to start
 * it somewhere else. Null when the song is not the setlist song being played.
 */
function useEntryStart() {
  const item = useUpNext((s) => s.items[s.index])
  const setlist = useUpNext((s) => s.setlist)
  const upNextKey = usePlayer((s) => s.upNextKey)
  const { data: d } = useSetlist(setlist?.id ?? "")
  const { entries } = useSetlistActions()
  const entry = d?.entries.find((e) => e.id === item?.entryId)
  if (!setlist || !d || !entry || item?.key !== upNextKey) return null
  return {
    start: entry.start_s ?? 0,
    setlist: setlist.name,
    set(time: number) {
      entries.mutate({ id: d.setlist.id, entries: d.entries.map((e) => ({ id: e.id, transition: e.transition, notes: e.notes, start_s: e.id === entry.id ? time : e.start_s })) })
      toast.success(time > 0 ? `"${entry.song.title}" starts at ${formatClock(time)} in "${setlist.name}"` : `"${entry.song.title}" starts from the beginning in "${setlist.name}"`)
    },
  }
}

/**
 * Makes the tempo marker at `time` where this song starts in the setlist being played: the song is shown there, Previous
 * returns there and the count-in takes that bar's meter and tempo. Pressed when it already starts there; pressing it
 * then goes back to the beginning. Nothing when the song is not a setlist song, or for the beginning while it starts there.
 */
export function StartHereButton({ time, large }: { time: number; large?: boolean }) {
  const e = useEntryStart()
  if (!e) return null
  const here = Math.abs(e.start - time) < 0.005
  // The beginning needs no button while the song starts there.
  if (here && time === 0) return null
  const label = here ? `Starts here in "${e.setlist}": start from the beginning instead` : time > 0 ? `Start this song here in "${e.setlist}"` : `Start this song from the beginning in "${e.setlist}"`
  return (
    <Button
      variant="toggle"
      size={large ? "default" : "sm"}
      aria-pressed={here}
      aria-label={label}
      title={label}
      onClick={() => e.set(here ? 0 : time)}
    >
      <Flag />
      {here ? "Starts here" : "Start here"}
    </Button>
  )
}
