// Types and client for the Stemora HTTP API (see docs/contract.md).

export type StemName = "vocals" | "drums" | "bass" | "other"
export type Role = "admin" | "user"
export type User = { id: string; email: string; role: Role }
/** `pending`: waiting in the user's queue (server side) until one of their slots frees up. */
export type SongStatus = "pending" | "importing" | "uploading" | "queued" | "processing" | "ready" | "failed"
/** Models a new job can use. */
export type Model = "htdemucs" | "scnet_xl_ihf"
/** What the "High quality" option runs. */
export const HQ_MODEL: Model = "scnet_xl_ihf"
/** htdemucs_ft is retired (it was the high quality model before SCNet) but older songs still carry it. */
export type SongModel = Model | "htdemucs_ft"
export const isHighQuality = (m: SongModel) => m !== "htdemucs"
/** The model to retry a song with: retired models map to what replaced them. */
export const retryModel = (m: SongModel): Model => (m === "htdemucs_ft" ? HQ_MODEL : m)
export type Song = {
  id: string
  title: string
  status: SongStatus
  duration_s: number | null
  size_bytes: number
  model: SongModel
  progress: number
  stage: string | null
  error: string | null
  /** Link the song was imported from (yt-dlp on the server). */
  source_url: string | null
  created_at: string
  /** Live download state while a link import is downloading. */
  download: Download | null
  /** 1-based place in the user's queue while `pending`. */
  queue_position: number | null
}
export type Download = {
  downloaded_bytes: number
  /** Exact, or estimated for streamed (HLS/DASH) sources. */
  total_bytes: number | null
  speed_bps: number | null
  eta_s: number | null
}
/** What a link points to, looked up before importing it. */
export type LinkPreview = {
  title: string | null
  duration_s: number | null
  uploader: string | null
  site: string | null
  filesize: number | null
  /** Why importing it would fail, if it would. */
  problem: string | null
}
/** One song a link holds (see `ResolvedLink`). */
export type LinkEntry = {
  /** The link to import it with (a Spotify track link is matched to YouTube when imported). */
  url: string
  title: string | null
  /** Artists, or the uploader on video sites. */
  artists: string[]
  duration_s: number | null
  /** Why importing it would fail, if it would. */
  problem: string | null
}
/** A YouTube upload that may be a catalog (Spotify) song. */
export type LinkMatch = {
  url: string
  title: string
  channel: string | null
  duration_s: number | null
  /** From YouTube Music's song catalog. */
  music: boolean
  /** How likely it is the song, 0..1. */
  score: number
}
/** What a link holds, looked up to choose what to import from it. */
export type ResolvedLink = {
  kind: "song" | "collection"
  title: string | null
  /** Artist, playlist owner or uploader. */
  subtitle: string | null
  site: string | null
  entries: LinkEntry[]
  /** For a Spotify song: YouTube uploads that may be it, best first. `null` when the link itself can be imported. */
  matches: LinkMatch[] | null
}
export type BatchImportResult = { songs: Song[]; failed: { url: string; error: string; code: string }[] }
/** Library sort orders understood by `GET /api/songs`. */
export type SongSort = "newest" | "oldest" | "title" | "title_desc" | "longest" | "shortest"
export type SongQuery = { q?: string; sort?: SongSort; status?: SongStatus[]; cursor?: string | null; limit?: number }
/** One page of the library. */
export type SongPage = { songs: Song[]; next_cursor: string | null; total: number }
export type Stem = { name: StemName; url: string; size_bytes: number }
export type SongDetail = {
  song: Song
  stems: Stem[]
  peaks_url: string | null
  analysis_url: string | null
  /** Older line breaks as bar indices (sorted); only read to convert them to `drum_break_times`. */
  drum_breaks?: number[]
  /** Starts (seconds) of the bars that begin a new row in the drum notation, sorted. Missing from older backends. */
  drum_break_times?: number[]
  /** The song's tempo map, sorted, the first at 0 (see docs/contract.md). Missing from older backends. */
  tempo_markers?: TempoMarkerJson[]
  /** The song's playback settings; null until first saved, missing from older backends (see docs/playback.md). */
  settings?: PlaybackSettings | null
}
/** A playback settings set (docs/contract.md): what the player's mixer, speed, key and click controls are set to. */
export type PlaybackSettings = {
  mixer: { volumes: Record<StemName, number>; muted: StemName[]; soloed: StemName[] }
  speed: number
  /** Fixed BPM: every tempo section is brought to this tempo and `speed` is 1; null = play at `speed`. */
  target_bpm: number | null
  /** With a target out of the speed range, aim for half or double of it instead of stopping at the limit. */
  half_double_time: boolean
  semitones: number
  key_enabled: boolean
  transposed: StemName[]
  metronome: boolean
  click_sound: string
}
/** A tempo marker as stored: `auto` hands the beats to the detected ones; `manual` lays a grid (BPM of `den` notes). */
export type TempoMarkerJson = { time: number; kind: "auto" } | { time: number; kind: "manual"; bpm: number; num: number; den: number; clicks?: ("accent" | "normal" | "soft" | "muted")[][] }
export type Usage = { used_bytes: number; quota_bytes: number }
/** Where the player takes its settings from (docs/playback.md). */
export type SettingsSource = "song" | "setlist" | "listening"
/** After a song: play the next one, or load it and wait. */
export type Transition = "continue" | "stop"
export type Setlist = {
  id: string
  name: string
  settings_source: SettingsSource
  transition: Transition
  /** Seconds of silence between a song's end and the next one's count-in (or first note) when it plays on. */
  gap_s: number
  /** Bars of count-in before each song; 0 = none. */
  count_in_bars: number
  entry_count: number
  duration_s: number | null
  created_at: string
  updated_at: string
}
/**
 * A setlist entry's count-in (docs/contract.md): bars (null = the setlist's), clicks a bar (null = the song's meter where it
 * starts) and tempo as heard (null = the song's tempo where it starts, at the entry's speed).
 */
export type CountIn = { bars: number | null; beats: number | null; bpm: number | null }
export type SetlistEntry = {
  id: string
  song: Song
  settings: PlaybackSettings | null
  transition: Transition | null
  notes: string
  count_in: CountIn
  /** Where the song starts, in song seconds (a tempo marker); 0 = the beginning. */
  start_s: number
}
export type SetlistDetail = { setlist: Setlist; entries: SetlistEntry[] }
export type EntryEdit = { id: string; transition: Transition | null; notes: string; count_in: CountIn; start_s: number }
export type SetlistPatch = { name?: string; settings_source?: SettingsSource; transition?: Transition; gap_s?: number; count_in_bars?: number }
export type Upload =
  | { mode: "single"; url: string; headers: Record<string, string> }
  | { mode: "multipart"; upload_id: string; part_size: number; part_count: number }
/** Returned once, at creation: the token is stored hashed and can't be listed later. */
export type Invite = { token: string; url: string; expires_at: string }
export type InviteSummary = {
  id: string
  created_at: string
  expires_at: string
  used_at: string | null
  used_by_email: string | null
  status: "pending" | "used" | "expired"
}

export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let data: unknown = undefined
  try {
    data = text ? JSON.parse(text) : undefined
  } catch {
    /* non-JSON error page from a proxy */
  }
  if (!res.ok) {
    const e = (data ?? {}) as { error?: string; code?: string }
    throw new ApiError(res.status, e.code ?? "http_error", e.error ?? `Request failed (${res.status})`)
  }
  return data as T
}

/** Query string for `GET /api/songs`, leaving out defaults. */
export function songsQuery({ q, sort, status, cursor, limit }: SongQuery): string {
  const params = new URLSearchParams()
  if (q?.trim()) params.set("q", q.trim())
  if (sort && sort !== "newest") params.set("sort", sort)
  if (status?.length) params.set("status", status.join(","))
  if (limit) params.set("limit", String(limit))
  if (cursor) params.set("cursor", cursor)
  const s = params.toString()
  return s ? `?${s}` : ""
}

export const api = {
  authStatus: () => request<{ needs_bootstrap: boolean }>("/auth/status"),
  bootstrap: (email: string, password: string) => request<User>("/auth/bootstrap", { method: "POST", body: { email, password } }),
  login: (email: string, password: string) => request<User>("/auth/login", { method: "POST", body: { email, password } }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  me: async (): Promise<User | null> => {
    try {
      return await request<User>("/auth/me")
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return null
      throw e
    }
  },
  updateMe: (b: { current_password: string; email?: string; new_password?: string }) =>
    request<User>("/auth/me", { method: "PATCH", body: b }),
  inviteValid: (token: string) => request<{ valid: boolean }>(`/invites/${encodeURIComponent(token)}`),
  acceptInvite: (token: string, email: string, password: string) =>
    request<User>("/auth/accept-invite", { method: "POST", body: { token, email, password } }),
  createInvite: () => request<Invite>("/admin/invites", { method: "POST" }),
  listInvites: () => request<InviteSummary[]>("/admin/invites"),

  songs: (p: SongQuery = {}) => request<SongPage>(`/songs${songsQuery(p)}`),
  song: (id: string) => request<SongDetail>(`/songs/${id}`),
  createSong: (b: { title: string; filename: string; content_type: string; size: number; model: Model }) =>
    request<{ song: Song; upload: Upload }>("/songs", { method: "POST", body: b }),
  importSong: (b: { url: string; title?: string; model: Model }) => request<Song>("/songs/import", { method: "POST", body: b }),
  previewLink: (url: string) => request<LinkPreview>("/songs/import/preview", { method: "POST", body: { url } }),
  resolveLink: (url: string) => request<ResolvedLink>("/songs/import/resolve", { method: "POST", body: { url } }),
  /** Queue several links in order (songs picked from a playlist); refused ones come back in `failed`. */
  importBatch: (items: { url: string; title?: string }[], model: Model) =>
    request<BatchImportResult>("/songs/import/batch", { method: "POST", body: { items, model } }),
  /** Take a pending song out of the queue, or stop an import that is still downloading. */
  cancel: (id: string) => request<Song>(`/songs/${id}/cancel`, { method: "POST" }),
  partUrls: (id: string, part_numbers: number[]) =>
    request<{ urls: { part_number: number; url: string }[] }>(`/songs/${id}/upload/parts`, { method: "POST", body: { part_numbers } }),
  complete: (id: string, parts?: { part_number: number; etag: string }[]) =>
    request<Song>(`/songs/${id}/complete`, { method: "POST", body: parts ? { parts } : {} }),
  rename: (id: string, title: string) => request<Song>(`/songs/${id}`, { method: "PATCH", body: { title } }),
  remove: (id: string) => request<void>(`/songs/${id}`, { method: "DELETE" }),
  setDrumBreaks: (id: string, times: number[]) => request<{ times: number[] }>(`/songs/${id}/drum-breaks`, { method: "PUT", body: { times } }),
  setTempoMarkers: (id: string, markers: TempoMarkerJson[]) =>
    request<{ markers: TempoMarkerJson[] }>(`/songs/${id}/tempo-markers`, { method: "PUT", body: { markers } }),
  setSongSettings: (id: string, settings: PlaybackSettings) =>
    request<{ settings: PlaybackSettings }>(`/songs/${id}/settings`, { method: "PUT", body: { settings } }),
  listeningSettings: () => request<{ settings: PlaybackSettings | null }>("/me/listening-settings"),
  setListeningSettings: (settings: PlaybackSettings) =>
    request<{ settings: PlaybackSettings }>("/me/listening-settings", { method: "PUT", body: { settings } }),
  setlists: () => request<{ setlists: Setlist[] }>("/setlists"),
  setlist: (id: string) => request<SetlistDetail>(`/setlists/${id}`),
  createSetlist: (body: { name: string; settings_source?: SettingsSource; transition?: Transition; song_ids?: string[] }) =>
    request<SetlistDetail>("/setlists", { method: "POST", body }),
  updateSetlist: (id: string, body: SetlistPatch) =>
    request<SetlistDetail>(`/setlists/${id}`, { method: "PATCH", body }),
  removeSetlist: (id: string) => request<void>(`/setlists/${id}`, { method: "DELETE" }),
  addToSetlist: (id: string, songIds: string[]) => request<SetlistDetail>(`/setlists/${id}/entries`, { method: "POST", body: { song_ids: songIds } }),
  replaceEntries: (id: string, entries: EntryEdit[]) => request<SetlistDetail>(`/setlists/${id}/entries`, { method: "PUT", body: { entries } }),
  setEntrySettings: (id: string, entryId: string, settings: PlaybackSettings) =>
    request<{ settings: PlaybackSettings }>(`/setlists/${id}/entries/${entryId}/settings`, { method: "PUT", body: { settings } }),
  reprocess: (id: string, model: Model) => request<Song>(`/songs/${id}/reprocess`, { method: "POST", body: { model } }),
  usage: () => request<Usage>("/me/usage"),
}

export const stemDownloadUrl = (songId: string, name: StemName, format: "m4a" | "flac") =>
  `/api/songs/${songId}/stems/${name}/download?format=${format}`

export const isActive = (s: Pick<Song, "status">) =>
  s.status === "pending" || s.status === "queued" || s.status === "processing" || s.status === "uploading" || s.status === "importing"

/** Waiting in the queue or still downloading: `api.cancel` can stop it. */
export const isCancellable = (s: Pick<Song, "status">) => s.status === "pending" || s.status === "importing"

/** A link that has not been downloaded yet (no original stored). */
export const isLinkImport = (s: Pick<Song, "source_url" | "size_bytes">) => s.source_url !== null && s.size_bytes === 0

/** Determinate progress (0-100) when known, else null for an indeterminate bar. */
export const progressValue = (s: Pick<Song, "status" | "stage" | "progress" | "download">): number | null => {
  if (s.status === "processing") return s.progress
  if (s.status === "importing" && (s.stage === "storing" || s.download?.total_bytes)) return s.progress
  return null
}

/** A failed link import never stored an original, so it can only be imported again. */
export const isFailedImport = (s: Pick<Song, "status" | "source_url" | "size_bytes">) =>
  s.status === "failed" && isLinkImport(s)
