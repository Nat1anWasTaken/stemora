import { create } from "zustand"
import { toast } from "sonner"
import { api, type CountIn, type PlaybackSettings, type SetlistDetail, type SettingsSource, type SongDetail, type Transition } from "@/lib/api"
import { keys } from "@/lib/queries"
import { queryClient } from "@/lib/query-client"
import { clearPending, initialSettings, loadPending, parseSettings, savePending, scopeKey, type SettingsScope } from "@/player/settings"
import {
  armHandoff,
  dropStandby,
  getPosition,
  prepareStandby,
  setSongEndedHandler,
  setStandbySettings,
  settingsOf,
  standbySettings,
  setUpNextHooks,
  standbyFailed,
  standbyKey,
  takeStandby,
  usePlayer,
  type Entrance,
  type LoadOptions,
} from "@/player/store"
import { offlineDetail, offlineSetlist } from "@/player/offline"
import { DEFAULT_GAP } from "@/player/count-in"

/**
 * Up Next (docs/playback.md): what plays on this device, the current song included. It is kept in this browser
 * (playback is per device) and can come from a setlist, whose entries then carry their settings and transitions.
 */

export type UpNextItem = {
  /** Unique in the list (a song can be in it twice). */
  key: string
  songId: string
  title: string
  /** Set for songs that came from the setlist being played. */
  entryId?: string
  /** The entry's own transition after it (null: the setlist's). */
  transition?: Transition | null
  /** Where the song starts (docs/playback.md). */
  start?: number
}
/** The setlist being played: what happens after each song and the silence between songs that play on. */
export type UpNextSetlist = { id: string; name: string; transition: Transition; gap: number }
export type UpNextList = { items: UpNextItem[]; index: number }
export type SongRef = { id: string; title: string }

let counter = 0
const newKey = () => `${Date.now().toString(36)}-${(counter++).toString(36)}`
export const itemOf = (s: SongRef): UpNextItem => ({ key: newKey(), songId: s.id, title: s.title })

// --- List logic (pure) -----------------------------------------------------------------------------------------------

/** `added` right after the current song (at the start when nothing is current). */
export function insertNext(l: UpNextList, added: UpNextItem[]): UpNextList {
  const at = l.index + 1
  return { items: [...l.items.slice(0, at), ...added, ...l.items.slice(at)], index: l.index }
}

/** Removes an item; the current one cannot be removed. */
export function removeItem(l: UpNextList, key: string): UpNextList {
  const i = l.items.findIndex((x) => x.key === key)
  if (i < 0 || i === l.index) return l
  return { items: l.items.filter((x) => x.key !== key), index: i < l.index ? l.index - 1 : l.index }
}

/** Moves an item one place up (-1) or down (+1), keeping track of the current one. */
export function moveItem(l: UpNextList, key: string, by: -1 | 1): UpNextList {
  const i = l.items.findIndex((x) => x.key === key)
  const j = i + by
  if (i < 0 || j < 0 || j >= l.items.length) return l
  const items = [...l.items]
  ;[items[i], items[j]] = [items[j], items[i]]
  const index = l.index === i ? j : l.index === j ? i : l.index
  return { items, index }
}

/** What happens after the item at `i` ends: an entry's own choice, else the setlist's; songs outside one continue. */
export function transitionAfter(items: UpNextItem[], i: number, setlist: UpNextSetlist | null): Transition {
  const it = items[i]
  if (!setlist) return "continue"
  return (it?.entryId && it.transition) || setlist.transition
}

/** Where an item comes in: a setlist entry at its start, anything else from the top. */
export function entranceOf(item: UpNextItem | undefined, setlist: UpNextSetlist | null): Entrance {
  if (!item?.entryId || !setlist) return { start: 0 }
  return { start: item.start ?? 0 }
}

/** Where the song in the player starts when it is the setlist entry being played (docs/playback.md), else null. */
export function currentEntryStart(): number | null {
  const { items, index, setlist } = useUpNext.getState()
  const it = items[index]
  return setlist && it?.entryId && it.key === usePlayer.getState().upNextKey ? (it.start ?? 0) : null
}

/** Seconds of silence after the item at `i` when the next one plays straight on; songs outside a setlist run on. */
export const gapAfter = (setlist: UpNextSetlist | null) => setlist?.gap ?? 0

/** The setlist as Up Next keeps it. */
export const upNextSetlist = (d: SetlistDetail): UpNextSetlist => ({
  id: d.setlist.id,
  name: d.setlist.name,
  transition: d.setlist.transition,
  gap: d.setlist.gap_s ?? DEFAULT_GAP,
})

/** An entry's fields Up Next carries. */
export const entryFields = (e: SetlistDetail["entries"][number]) => ({ entryId: e.id, transition: e.transition, start: e.start_s ?? 0 })

// --- State -------------------------------------------------------------------------------------------------------------

type UpNextState = UpNextList & {
  setlist: UpNextSetlist | null
  /** Where the player takes settings from. "setlist" only applies to songs from the setlist being played. */
  source: SettingsSource
}

const STORAGE = "stemora:up-next"

function restore(): UpNextState {
  const empty: UpNextState = { items: [], index: -1, setlist: null, source: "song" }
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE) ?? "null") as Partial<UpNextState> | null
    if (!raw || !Array.isArray(raw.items)) return empty
    const items = raw.items.filter((x): x is UpNextItem => !!x && typeof x.key === "string" && typeof x.songId === "string" && typeof x.title === "string")
    const index = typeof raw.index === "number" && raw.index >= -1 && raw.index < items.length ? raw.index : -1
    const source = raw.source === "listening" || raw.source === "setlist" ? raw.source : "song"
    // Kept by versions before gaps.
    const setlist = raw.setlist ? { id: raw.setlist.id, name: raw.setlist.name, transition: raw.setlist.transition, gap: raw.setlist.gap ?? DEFAULT_GAP } : null
    return { items, index, setlist, source }
  } catch {
    return empty
  }
}

export const useUpNext = create<UpNextState>(() => restore())

useUpNext.subscribe((s) => {
  try {
    localStorage.setItem(STORAGE, JSON.stringify({ items: s.items, index: s.index, setlist: s.setlist, source: s.source }))
  } catch {
    /* storage unavailable: Up Next lasts for this page */
  }
})

// --- Playing ----------------------------------------------------------------------------------------------------------

/** The song's details with presigned URLs fresh enough to load (they last an hour); the offline copy without a network. */
export async function songDetail(id: string): Promise<SongDetail> {
  try {
    return await queryClient.fetchQuery({ queryKey: keys.song(id), queryFn: () => api.song(id), staleTime: 30 * 60_000 })
  } catch (e) {
    const offline = await offlineDetail(id)
    if (offline) return offline
    throw e
  }
}

async function setlistDetail(id: string): Promise<SetlistDetail | null> {
  try {
    return await queryClient.fetchQuery({ queryKey: keys.setlist(id), queryFn: () => api.setlist(id), staleTime: 60_000 })
  } catch {
    return queryClient.getQueryData<SetlistDetail>(keys.setlist(id)) ?? (await offlineSetlist(id))
  }
}

async function listeningServer(): Promise<PlaybackSettings | null> {
  try {
    const r = await queryClient.fetchQuery({ queryKey: keys.listening, queryFn: api.listeningSettings, staleTime: Infinity })
    return r.settings
  } catch {
    return null
  }
}

/** Which source applies to an item: Setlist only for the setlist's own songs. */
export function effectiveSource(source: SettingsSource, item: UpNextItem | undefined, setlist: UpNextSetlist | null): SettingsSource {
  if (source === "setlist") return setlist && item?.entryId ? "setlist" : "song"
  return source
}

/** The settings an item plays with under the current source, where changes to them go, and the server's copy. */
async function resolveSettings(item: UpNextItem | undefined, detail: SongDetail): Promise<Required<Pick<LoadOptions, "settings" | "scope" | "server">>> {
  const { source, setlist } = useUpNext.getState()
  const song = { settings: initialSettings(detail.song.id, detail.settings), scope: { kind: "song", id: detail.song.id } as SettingsScope, server: detail.settings ?? null }
  switch (effectiveSource(source, item, setlist)) {
    case "listening": {
      const scope: SettingsScope = { kind: "listening" }
      const server = await listeningServer()
      const player = usePlayer.getState()
      // The first time, the listening set starts as what you hear.
      const settings = loadPending(scope) ?? (server ? parseSettings(server) : player.songId ? settingsOf(player) : song.settings)
      return { settings, scope, server }
    }
    case "setlist": {
      const sl = await setlistDetail(setlist!.id)
      const entry = sl?.entries.find((e) => e.id === item!.entryId)
      if (!entry) return song
      const scope: SettingsScope = { kind: "entry", setlistId: setlist!.id, entryId: entry.id }
      const server = entry.settings ?? null
      return { settings: loadPending(scope) ?? (server ? parseSettings(server) : song.settings), scope, server }
    }
    default:
      return song
  }
}

let loading = 0

/**
 * Loads the item at `index` (and plays it when `autoplay`). A newer call wins over one still fetching. The next song
 * loaded in the background is shown at once; `after` (seconds after the last song ended by itself) keeps the gap.
 */
export async function playAt(index: number, autoplay: boolean, after?: number) {
  const { items } = useUpNext.getState()
  const item = items[index]
  if (!item) return
  const token = ++loading
  // The index moves only as the next song is shown: moving it first would unschedule its start.
  const shown = await takeStandby(item.key, { autoplay, after, wanted: () => token === loading, onShown: () => useUpNext.setState({ index }) })
  if (shown || token !== loading) return
  useUpNext.setState({ index })
  try {
    const detail = await songDetail(item.songId)
    if (token !== loading) return
    if (detail.song.status !== "ready" || detail.stems.length === 0) {
      toast.error(`"${detail.song.title}" has no stems to play yet`)
      return
    }
    const opts = await resolveSettings(item, detail)
    if (token !== loading) return
    const { setlist } = useUpNext.getState()
    void usePlayer.getState().load(detail, { ...opts, autoplay, key: item.key, entrance: entranceOf(item, setlist), after })
  } catch (e) {
    if (token === loading) toast.error(e instanceof Error ? `Could not open "${item.title}": ${e.message}` : `Could not open "${item.title}"`)
  }
}

/** The player sheet opened a song (from the Library, a link or the mini player): it becomes the current song. */
export async function openSong(detail: SongDetail) {
  const s = useUpNext.getState()
  if (s.items[s.index]?.songId !== detail.song.id) {
    const l = insertNext(s, [itemOf({ id: detail.song.id, title: detail.song.title })])
    useUpNext.setState({ items: l.items, index: l.index + 1 })
  }
  const token = ++loading
  const item = useUpNext.getState().items[useUpNext.getState().index]
  const opts = await resolveSettings(item, detail)
  if (token !== loading) return
  void usePlayer.getState().load(detail, { ...opts, key: item.key })
}

const playing = () => usePlayer.getState().playing

export const upNext = {
  /** After the current song, ahead of the rest. With nothing playing, the first of them starts. */
  playNext(songs: SongRef[]) {
    const s = useUpNext.getState()
    const items = songs.map(itemOf)
    useUpNext.setState(insertNext(s, items))
    if (!usePlayer.getState().songId) void playAt(s.index + 1, false)
    toast.success(songs.length === 1 ? `"${songs[0].title}" plays next` : `${songs.length} songs play next`)
  },
  /** At the end of Up Next. */
  add(songs: SongRef[]) {
    const s = useUpNext.getState()
    useUpNext.setState({ items: [...s.items, ...songs.map(itemOf)] })
    if (!usePlayer.getState().songId) void playAt(s.index + 1, false)
    toast.success(songs.length === 1 ? `Added "${songs[0].title}" to Up Next` : `Added ${songs.length} songs to Up Next`)
  },
  /** Replaces Up Next with a setlist, from entry `start`, on the setlist's settings source. */
  playSetlist(d: SetlistDetail, start = 0, autoplay = false) {
    const items = d.entries
      .filter((e) => e.song.status === "ready")
      .map((e) => ({ key: newKey(), songId: e.song.id, title: e.song.title, ...entryFields(e) }))
    if (items.length === 0) return void toast.error("This setlist has no songs ready to play")
    const startEntry = d.entries[start]?.id
    const index = Math.max(0, items.findIndex((x) => x.entryId === startEntry))
    useUpNext.setState({ items, index, setlist: upNextSetlist(d), source: d.setlist.settings_source })
    void playAt(index, autoplay)
  },
  remove(key: string) {
    useUpNext.setState(removeItem(useUpNext.getState(), key))
  },
  move(key: string, by: -1 | 1) {
    useUpNext.setState(moveItem(useUpNext.getState(), key, by))
  },
  /** Keeps only the current song (and forgets the setlist). */
  clear() {
    const s = useUpNext.getState()
    const cur = s.items[s.index]
    useUpNext.setState({ items: cur ? [{ ...cur, entryId: undefined, transition: undefined, start: undefined }] : [], index: cur ? 0 : -1, setlist: null, source: s.source === "setlist" ? "song" : s.source })
  },
  jump(key: string) {
    const i = useUpNext.getState().items.findIndex((x) => x.key === key)
    if (i >= 0) void playAt(i, playing())
  },
  hasNext: () => useUpNext.getState().index + 1 < useUpNext.getState().items.length,
  hasPrevious: () => useUpNext.getState().index > 0,
  next() {
    if (upNext.hasNext()) void playAt(useUpNext.getState().index + 1, playing())
  },
  /** Back to the start of the song (a setlist entry's start), or the song before when already near it. */
  previous() {
    const { items, index, setlist } = useUpNext.getState()
    const start = entranceOf(items[index], setlist).start
    if (getPosition() > start + 3 || !upNext.hasPrevious()) return usePlayer.getState().seek(start)
    void playAt(useUpNext.getState().index - 1, playing())
  },
  /** Saves what is heard now as the current song's own settings, or its setlist entry's. */
  async copyTo(target: "song" | "entry") {
    const player = usePlayer.getState()
    const s = useUpNext.getState()
    const item = s.items[s.index]
    if (!player.songId) return
    const settings = settingsOf(player)
    try {
      if (target === "song") {
        const saved = (await api.setSongSettings(player.songId, settings)).settings
        clearPending({ kind: "song", id: player.songId })
        queryClient.setQueryData<SongDetail>(keys.song(player.songId), (d) => (d ? { ...d, settings: saved } : d))
        toast.success("Saved as this song's settings")
      } else if (s.setlist && item?.entryId) {
        const saved = (await api.setEntrySettings(s.setlist.id, item.entryId, settings)).settings
        clearPending({ kind: "entry", setlistId: s.setlist.id, entryId: item.entryId })
        queryClient.setQueryData<SetlistDetail>(keys.setlist(s.setlist.id), (d) =>
          d ? { ...d, entries: d.entries.map((e) => (e.id === item.entryId ? { ...e, settings: saved } : e)) } : d,
        )
        toast.success(`Saved for this song in "${s.setlist.name}"`)
      }
    } catch (e) {
      toast.error(e instanceof Error ? `Could not save: ${e.message}` : "Could not save")
    }
  },
  /** Switches the settings source; the current song switches at once (an A/B comparison). */
  async setSource(source: SettingsSource) {
    useUpNext.setState({ source })
    const player = usePlayer.getState()
    if (!player.detail) return
    const s = useUpNext.getState()
    const opts = await resolveSettings(s.items[s.index], player.detail)
    if (usePlayer.getState().songId !== player.detail.song.id) return
    usePlayer.getState().applySettings(opts.settings, opts.scope, opts.server)
    // The next song, loaded already, changes over too.
    const next = s.items[s.index + 1]
    if (next && standbyKey() === next.key) {
      const nextOpts = await resolveSettings(next, await songDetail(next.songId))
      setStandbySettings(next.key, nextOpts.settings, nextOpts.scope, nextOpts.server)
    }
  },
  /** Tries loading the next song again (after it failed). */
  retryNext() {
    attempts.clear()
    pendingKey = null
    dropStandby()
    syncNext()
  },
}

// --- Setlist entries' count-ins, changed outside the player ------------------------------------------------------------

const entryScope = (setlistId: string, entryId: string): SettingsScope => ({ kind: "entry", setlistId, entryId })
const isScope = (a: SettingsScope | null | undefined, b: SettingsScope) => !!a && scopeKey(a) === scopeKey(b)

/**
 * A setlist entry's count-in, set from the setlist page. The set being heard is changed in the player (which saves it);
 * any other is changed where it is kept: the next song loaded ahead, this browser's unsent copy and the server.
 */
export async function setEntryCountIn(d: SetlistDetail, entryId: string, countIn: CountIn) {
  const scope = entryScope(d.setlist.id, entryId)
  const player = usePlayer.getState()
  if (isScope(player.settingsScope, scope)) return player.setCountIn(countIn)
  const e = d.entries.find((x) => x.id === entryId)
  if (!e) return
  // An entry without a set of its own plays with its song's: the new set starts as a copy of it.
  const base = loadPending(scope) ?? (e.settings ? parseSettings(e.settings) : initialSettings(e.song.id, await songDetail(e.song.id).then((x) => x.settings, () => null)))
  const next = { ...base, count_in: countIn }
  savePending(scope, next)
  const sb = standbySettings()
  if (sb && isScope(sb.scope, scope)) setStandbySettings(sb.key, next, scope, sb.server)
  const put = (settings: PlaybackSettings) =>
    queryClient.setQueryData<SetlistDetail>(keys.setlist(d.setlist.id), (x) => (x ? { ...x, entries: x.entries.map((y) => (y.id === entryId ? { ...y, settings } : y)) } : x))
  put(next)
  try {
    put(parseSettings((await api.setEntrySettings(d.setlist.id, entryId, next)).settings))
    clearPending(scope)
  } catch (err) {
    // Kept in this browser: it wins over the server's copy when the song is next played.
    toast.error(err instanceof Error ? `Could not save the count-in: ${err.message}` : "Could not save the count-in")
  }
}

/**
 * Every entry of setlist `id` now counts in `bars` (the server changed them all): the player, the next song loaded
 * ahead and this browser's unsent copies follow, each keeping its clicks a bar and tempo.
 */
export function setlistCountInChanged(d: SetlistDetail, bars: number) {
  const withBars = (s: PlaybackSettings): PlaybackSettings => ({ ...s, count_in: { ...s.count_in, bars } })
  for (const e of d.entries) {
    const scope = entryScope(d.setlist.id, e.id)
    const pending = loadPending(scope)
    if (pending) savePending(scope, withBars(pending))
  }
  const player = usePlayer.getState()
  if (player.settingsScope?.kind === "entry" && player.settingsScope.setlistId === d.setlist.id) player.setCountIn({ ...player.countIn, bars })
  const sb = standbySettings()
  if (sb?.scope.kind === "entry" && sb.scope.setlistId === d.setlist.id) setStandbySettings(sb.key, withBars(sb.settings), sb.scope, sb.server)
}

// When a song ends: the next one plays, or loads and waits, as the transition after it says. One loaded in the
// background was already scheduled to start on time (armHandoff) and is only shown.
setSongEndedHandler(() => {
  const { index, items, setlist } = useUpNext.getState()
  if (index + 1 >= items.length) return false
  const go = transitionAfter(items, index, setlist) === "continue"
  void playAt(index + 1, go, go ? gapAfter(setlist) : undefined)
  return go
})

// --- The next song, loaded ahead ----------------------------------------------------------------------------------------

setUpNextHooks({
  follow() {
    const { items, index, setlist } = useUpNext.getState()
    const next = items[index + 1]
    if (!next || transitionAfter(items, index, setlist) !== "continue") return null
    return { key: next.key, gap: gapAfter(setlist) }
  },
  entrance(key) {
    const { items, setlist } = useUpNext.getState()
    return entranceOf(items.find((x) => x.key === key), setlist)
  },
})

/** The item being looked up to load ahead (so it is looked up once), and how often loading it has failed. */
let pendingKey: string | null = null
const attempts = new Map<string, number>()
/** Waits before trying a failed next song again: a moment, then longer, then only by hand (Retry). */
const RETRY_AFTER = [2_000, 8_000, 30_000]

async function prepareNext(item: UpNextItem) {
  pendingKey = item.key
  const stillNext = () => pendingKey === item.key && useUpNext.getState().items[useUpNext.getState().index + 1]?.key === item.key
  const failed = (message: string) => {
    if (!stillNext()) return
    standbyFailed(item.key, item.title, message)
    const n = attempts.get(item.key) ?? 0
    attempts.set(item.key, n + 1)
    if (n < RETRY_AFTER.length) {
      setTimeout(() => {
        if (!stillNext()) return
        pendingKey = null
        syncNext()
      }, RETRY_AFTER[n])
    }
  }
  try {
    const detail = await songDetail(item.songId)
    if (!stillNext()) return
    if (detail.song.status !== "ready" || detail.stems.length === 0) return
    const opts = await resolveSettings(item, detail)
    if (!stillNext()) return
    if (await prepareStandby(item.key, item.title, detail, opts)) attempts.delete(item.key)
    else if (standbyKey() === item.key) failed(usePlayer.getState().next?.error ?? "Could not load the next song")
  } catch (e) {
    failed(e instanceof Error ? e.message : "Could not load the next song")
  }
}

/**
 * Keeps the song after the current one loaded in the background once the current one is in (docs/playback.md,
 * Playing), and its start scheduled while the current one plays on into it. Runs on every change to Up Next or the player.
 */
function syncNext() {
  const { items, index } = useUpNext.getState()
  const p = usePlayer.getState()
  const cur = items[index]
  const next = items[index + 1]
  const key = standbyKey()
  // A next song loaded for the current item is the one being shown.
  if (key && key !== next?.key && key !== cur?.key) dropStandby()
  if (!next) {
    pendingKey = null
    if (p.next && !standbyKey()) usePlayer.setState({ next: null })
    return
  }
  if (pendingKey && pendingKey !== next.key) pendingKey = null
  if (p.next && p.next.key !== next.key && !standbyKey()) usePlayer.setState({ next: null })
  if (standbyKey() === next.key) return armHandoff()
  if (pendingKey === next.key || p.status !== "ready" || !cur || p.upNextKey !== cur.key) return
  void prepareNext(next)
}

useUpNext.subscribe(syncNext)
usePlayer.subscribe((s, prev) => {
  if (s.status !== prev.status || s.upNextKey !== prev.upNextKey || s.playing !== prev.playing) syncNext()
})
