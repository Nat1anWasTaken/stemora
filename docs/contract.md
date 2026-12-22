# Stemora interface contract

Shared by `/worker` (Modal, Python), `/backend` (Rust) and `/frontend` (React). Follow this exactly; if something must change, change this file too and say so in your report.

## R2 object keys (bucket is private)
```
users/{user_id}/songs/{song_id}/original.{ext}     # ext from the upload, or from yt-dlp for link imports (webm, m4a, opus, mp4, ...)
users/{user_id}/songs/{song_id}/stems/{name}.m4a     # AAC 192k stereo 44.1kHz, playback (universal decodeAudioData support, Safari included)
users/{user_id}/songs/{song_id}/stems/{name}.flac    # lossless, download
users/{user_id}/songs/{song_id}/peaks.json           # {"version":1,"samples_per_second":20,"stems":{"vocals":[0..1 floats,...],...}} (normalised 0..1 max-abs per bucket)
users/{user_id}/songs/{song_id}/analysis.json        # optional: beat / bar / chord analysis of the full mix
```
`analysis.json`: `{"version":1,"duration_s":123.4,"bpm":120.0|null,"key":"Dm"|null,"beats_per_bar":4,"beats":[sec,...],"downbeats":[sec,...],"chords":[{"start":sec,"end":sec,"label":"Abmaj7"|"N"}]}`. `downbeats` is a subset of `beats`; chord segments are contiguous and aligned to beats; `N` = no chord. `key` is the estimated song key (root in the same flat spelling, `m` suffix for minor) from the chords; it is absent in files written before it was added. Labels are root (flats: `Db Eb Gb Ab Bb`) + suffix (`m`, `7`, `maj7`, `m7`, `dim`, `aug`, `6`, `m6`, `sus2`, `sus4`, `m7b5`, `dim7`, `mMaj7`). Optional `"drums":{"kick":[sec,...],"snare":[...],"hihat":[...],"tom":[...],"cymbal":[...]}`: drum onsets transcribed from the drums stem, in seconds (ms precision), sorted, no duplicates, inside the song; `cymbal` includes ride, splash and china, `hihat` open/closed/pedal, `tom` all toms (the model's 5 classes). The player quantises them to `beats` at the precision the viewer picks. Omitted when transcription failed or no drums were detected (fewer than 8 hits). Files written by the first drum release hold `[[beat index, slot 0..11 in twelfths of that beat], ...]` per kind instead; readers convert them with `beats[b] + slot/12 * (beats[b+1] - beats[b])` (last beat: previous interval). Optional `"sections":[{"start":sec,"end":sec,"label":"chorus"},...]`: song structure from the full mix, contiguous from 0 to `duration_s`, boundaries on `downbeats` where one is within half a bar, nothing shorter than a bar, no two neighbours with the same label. Labels are exactly `intro`, `verse`, `prechorus`, `chorus`, `bridge`, `inst` (instrumental), `outro`, `silence`; repeats are not numbered (the player numbers them). Omitted when detection failed. Produced best-effort by the worker (Beat This! + lv-chordia chords + ADTOF drums + SongFormer sections); songs processed before this feature, or where analysis failed, have no file (or no `key` / `drums` / `sections`).
Stem names are exactly: `vocals`, `drums`, `bass`, `other`. UUIDs are lowercase hyphenated.
WAV is not produced (FLAC is the lossless download).

## Modal worker API
Modal app `stemora`, a web endpoint (`@modal.fastapi_endpoint(method="POST")`) named `spawn`.
Request: `POST {MODAL_ENDPOINT_URL}` with `Authorization: Bearer {MODAL_SHARED_SECRET}` and JSON:
```json
{"job_id":"uuid","attempt":1,"user_id":"uuid","song_id":"uuid","original_key":"users/.../original.mp3",
 "model":"htdemucs"|"scnet_xl_ihf","callback_url":"https://host/api/webhooks/jobs/{job_id}",
 "callback_token":"hex","max_duration_s":900}
```
Response (immediately, 200): `{"call_id":"fc-..."}`. 401 on bad secret. The endpoint does `fn.spawn(...)` for the GPU function and returns.
A second web endpoint named `cancel` (same app, same bearer auth, URL = the `spawn` URL with `-spawn.modal.run` replaced by `-cancel.modal.run`): `POST {"call_id":"fc-..."}` -> 200 `{"ok":true}` (also when the call already finished), 401 bad secret, 422 malformed id. Cancels the call whether it is still queued or running.
Modal secrets: `stemora-r2` (`R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`), `stemora-auth` (`MODAL_SHARED_SECRET`).
GPU function: GPU types `L4`, `A10G`, `T4` in order of preference (Modal uses the first with free capacity), `retries=0`, scale-to-zero (no min_containers), timeout 20 min, weights for every model baked into the image.

## Webhook (worker -> backend)
`POST {callback_url}` with `Authorization: Bearer {callback_token}`, JSON:
```json
{"status":"running"|"done"|"failed","stage":"downloading|validating|separating|encoding|uploading|done",
 "progress":0-100,
 "error":"human readable (failed only)","retryable":true|false,
 "duration_s":123.4,
 "stems":[{"name":"vocals","m4a_key":"...","flac_key":"...","m4a_size":123,"flac_size":456}],
 "peaks_key":"...","analysis_key":"..."}
```
`duration_s`, `stems`, `peaks_key`, `analysis_key` only on `done` (`analysis_key` omitted if analysis failed). `stage` may also be `analyzing`. `error`/`retryable` only on `failed`. Worker retries each webhook POST up to 3 times with backoff. Running updates double as heartbeats (send at least every ~20s while separating). Validation failures (not audio, too long, no audio stream) are `retryable:false`; infra/transient failures are `retryable:true`.
Cancellation: the backend answers `410 {"code":"job_gone"}` when the job no longer exists (its song was deleted), and `200 {"ok":true,"ignored":"stale_attempt"|"terminal","cancel":true}` when the attempt was superseded or the job already finished. On either the worker stops at its next check (per model chunk or batch, between stages, before each R2 upload), sends no `failed` update and does not retry the POST. On `410` it also deletes every R2 object it uploaded in this run (only its own keys, never the whole prefix); on `cancel:true` it leaves them, since a newer attempt writes the same keys.
`callback_token` = hex(HMAC-SHA256(WEBHOOK_SIGNING_KEY, "{job_id}:{attempt}")). The backend recomputes and compares in constant time; the worker never sees the signing key.

## Backend HTTP API (all JSON under `/api`, session cookie `stemora_session`, HttpOnly, SameSite=Lax, Secure when `PUBLIC_BASE_URL` is https)
Errors: `{"error":"message","code":"snake_case"}` with proper HTTP status.

Types:
```ts
type User = { id: string; email: string; role: "admin" | "user" }
type SongStatus = "pending" | "importing" | "uploading" | "queued" | "processing" | "ready" | "failed"
type Song = { id: string; title: string; status: SongStatus; duration_s: number | null; size_bytes: number;
              model: "htdemucs" | "scnet_xl_ihf" | "htdemucs_ft" /* retired: older songs only */; progress: number; stage: string | null; error: string | null;
              source_url: string | null /* link the song was imported from */; created_at: string;
              download: Download | null /* link imports while downloading */;
              queue_position: number | null /* 1-based place in the user's queue while pending */ }
type Download = { downloaded_bytes: number; total_bytes: number | null /* exact, or estimated for HLS/DASH */;
                  speed_bps: number | null; eta_s: number | null }
type LinkPreview = { title: string | null; duration_s: number | null; uploader: string | null; site: string | null;
                     filesize: number | null; problem: string | null /* why importing it would fail */ }
type ResolvedLink = { kind: "song" | "collection"; title: string | null; subtitle: string | null /* artist, owner or uploader */; site: string | null;
                      entries: LinkEntry[] /* the song, or the playlist's / album's songs in order (at most 200) */;
                      matches: LinkMatch[] | null /* Spotify song: YouTube uploads that may be it, best first (at most 5); null when the link itself can be imported */ }
type LinkEntry = { url: string /* link to import it with */; title: string | null; artists: string[]; duration_s: number | null;
                   problem: string | null /* why importing it would fail */ }
type LinkMatch = { url: string; title: string; channel: string | null; duration_s: number | null; music: boolean /* from YouTube Music's song catalog */; score: number /* 0..1 */ }
type StemName = "vocals"|"drums"|"bass"|"other"
type Stem = { name: StemName; url: string /* presigned GET m4a */; size_bytes: number }
type SongDetail = { song: Song; stems: Stem[]; peaks_url: string | null; analysis_url: string | null /* presigned; the object may be missing (404) */;
                    drum_breaks: number[] /* legacy bar indices */; drum_break_times: number[]; tempo_markers: TempoMarker[];
                    settings: PlaybackSettings | null /* null until first saved */ }
type PlaybackSettings = { mixer: { volumes: Record<StemName, number> /* 0..1 */; muted: StemName[]; soloed: StemName[] };
                          speed: number /* multiplier 0.5..1.5; 1 when target_bpm is set */;
                          target_bpm: number | null /* fixed BPM, 40..240: each tempo section of the song is brought to it; null = play at speed */;
                          half_double_time: boolean /* default true; a target out of the speed range aims for half or double of it, false: stops at the limit */;
                          semitones: number /* integer -12..12, relative to the original */;
                          key_enabled: boolean /* false: play the original key, keeping semitones */;
                          transposed: StemName[] /* stems that follow the key; default vocals, bass, other */;
                          metronome: boolean; click_sound: string /* id, [a-z0-9_-]{1,64}, default "classic" */ }
type TempoMarker = { time: number /* seconds */; kind: "auto" }
                 | { time: number; kind: "manual"; bpm: number /* 20..400, 0.01 steps, in `den` notes: 6/8 at 120 = 120 eighths a minute */;
                     num: number /* 1..32 */; den: 2 | 4 | 8 | 16;
                     clicks?: ("accent"|"normal"|"soft"|"muted")[][] /* metronome pattern: per beat of the bar (1..32), its 1..8 evenly spaced clicks, the beat first; absent = beat 1 accented, one click a beat */ }
type Usage = { used_bytes: number; quota_bytes: number }
type Setlist = { id: string; name: string; settings_source: "song" | "setlist" | "listening" /* where the player takes settings from when it is played */;
                 transition: "continue" | "stop" /* after a song: play the next one, or load it and wait */;
                 gap_s: number /* 0..60, seconds of silence between a song's end and the next song's count-in (or first note) when it plays on */;
                 count_in_bars: number /* 0..8 bars of count-in before each song; 0 = none */;
                 entry_count: number; duration_s: number | null /* sum of the songs' lengths */; created_at: string; updated_at: string }
type SetlistEntry = { id: string; song: Song; settings: PlaybackSettings | null /* copy of the song's when added, then edited here; null when the song had none */;
                      transition: "continue" | "stop" | null /* null = the setlist's */; notes: string;
                      count_in: CountIn; start_s: number /* where the song starts, in song seconds (a tempo marker picked in the app); 0 = the beginning */ }
type CountIn = { bars: number | null /* 0..8, null = the setlist's count_in_bars */;
                 beats: number | null /* clicks a bar, 1..32; null = the song's meter in the bar it starts in */;
                 bpm: number | null /* 20..400, as heard; null = the song's tempo in the bar it starts in, at the entry's speed */ }
type SetlistDetail = { setlist: Setlist; entries: SetlistEntry[] /* in order */ }
```
Auth:
- `GET /api/auth/status` -> `{needs_bootstrap: boolean}` (public)
- `POST /api/auth/bootstrap` `{email,password}` -> User (only while zero users exist, else 403; creates admin + session)
- `POST /api/auth/login` `{email,password}` -> User; `POST /api/auth/logout` -> 204; `GET /api/auth/me` -> User | 401
- `PATCH /api/auth/me` `{current_password, email?, new_password?}` -> User (401 wrong password, 409 email taken; a password change signs out other sessions)
- `GET /api/invites/{token}` -> `{valid:boolean}` (public); `POST /api/auth/accept-invite` `{token,email,password}` -> User
- `POST /api/admin/invites` (admin) -> `{token, url, expires_at}` (url = PUBLIC_BASE_URL + "/invite/" + token); `GET /api/admin/invites` (admin) -> list
Songs (auth required, scoped to the session user; other users' ids return 404):
- Queue: each user has at most `MAX_CONCURRENT_JOBS` songs `importing`, `queued` or `processing` at once. Work beyond that is accepted as `pending` and waits in the user's queue (FIFO by when it entered the queue); the backend starts the oldest pending songs whenever a slot frees up (a job finishes or fails, an import fails or is cancelled, a song is deleted; the reaper also re-checks every tick). A started link becomes `importing`, anything with an original becomes `queued`. The queue lives in the database, so it is the same on every device and survives restarts. `create`, `import` and `reprocess` reject with 429 `queue_full` while the user already has `MAX_QUEUED_PER_USER` songs `pending`.
- `GET /api/songs?q=&sort=&status=&limit=&cursor=` -> `{songs: Song[], next_cursor: string | null, total: number}`. One page of the library.
  `q`: case-insensitive substring of the title (trimmed; `%`, `_`, `\` match literally). `sort`: `newest` (default), `oldest`, `title` (A-Z), `title_desc`, `longest`, `shortest` (songs without a duration sort as shortest); ties break on id. `status`: comma-separated statuses to include (e.g. `pending,importing,queued,processing` for the queue), all when absent. `limit`: default 30, clamped to 1..100.
  `next_cursor` is opaque; pass it back with the same `q`/`sort`/`status` for the next page, `null` on the last page (keyset pagination, so songs added or deleted meanwhile never repeat or skip others). `total` counts every song matching `q` and `status`. Rejects: unknown `sort` (400 `invalid_sort`), unknown status (400 `invalid_status`), a malformed `cursor` or one from another sort (400 `invalid_cursor`).
- `POST /api/songs` `{title, filename, content_type, size, model}` -> `{song: Song, upload: Upload}`
  where `Upload = {mode:"single", url:string, headers:Record<string,string>} | {mode:"multipart", upload_id:string, part_size:number, part_count:number}`.
  Single PUT when size <= 50 MiB, else multipart with 16 MiB parts. Rejects: size > MAX_UPLOAD_MB (413), non-audio content type/extension (415), quota exceeded (403 `quota_exceeded`), rate limit (429), full queue (429 `queue_full`).
- `POST /api/songs/import/preview` `{url}` -> LinkPreview. Runs only yt-dlp's metadata lookup; nothing is stored. A link that cannot be imported because of what it is (playlist, live, too long, too large) still returns 200 with `problem` set; a link yt-dlp cannot read at all returns 422 `link_unavailable` with the human-readable reason. Same URL checks as `import` (400 `invalid_url`); own per-user rate limit (429 `rate_limited`).
- `POST /api/songs/import/resolve` `{url}` -> ResolvedLink. Looks up what a link holds so the client can choose what to import; nothing is stored. Spotify (`open.spotify.com/[intl-xx/]{track|album|playlist}/{id}`, `spotify:{kind}:{id}` URIs, and `spotify.link` short links, which are followed) is read from its public embed page (no API key); Spotify audio cannot be downloaded, so a track's `matches` come from searching YouTube Music's songs and YouTube (yt-dlp) for its artists and title, ranked by title, artist and length (YouTube Music songs and ` - Topic` channels first, live/cover/remix/... versions the title does not name last). An album or playlist lists its tracks as `https://open.spotify.com/track/{id}` entries (as many as the embed page lists; very long playlists may be cut short). Other links go through yt-dlp without downloading: a playlist, album or set lists its entries (`kind: "collection"`, private/deleted videos and ones over `MAX_DURATION_S` carry a `problem`), anything else is one `song` with `matches: null`. 422 `link_unavailable` with the reason when the link cannot be read; same URL checks (400 `invalid_url`) and rate limit (429 `rate_limited`) as `preview`.
  URL checks (`preview`, `resolve`, `import`, `batch`): http(s) links without credentials to public hosts, plus `spotify:{track|album|playlist}:{id}` URIs; Spotify links are stored as `https://open.spotify.com/{kind}/{id}`. Accepting a link is not the same as importing it: `resolve` takes Spotify tracks, albums and playlists; `import` and `batch` download Spotify tracks only (albums/playlists fail on import).
- `POST /api/songs/import` `{url, title?, model}` -> Song (status `importing`, or `pending` when the user has no free slot; title is the link until the lookup reports one, unless `title` is given).
  A Spotify track link is imported from the YouTube upload that matches it best (stage `matching`): the best-ranked results (see `resolve`) that name the track's title are probed in turn (up to 3) and the first whose length is known and within 15 s of the track's, and that passes the usual checks (length, size), is downloaded; the song keeps the Spotify link as `source_url` and takes Spotify's title unless the request gave a `title`. A `spotify.link` short link is followed first. When none matches, the song fails with a message asking for a YouTube link. Spotify album/playlist links are refused (resolve them and import their tracks). Spotify links are stored canonically (`https://open.spotify.com/{kind}/{id}`, no query).
  While `importing`, `stage` is `waiting` (for a free download slot, see MAX_CONCURRENT_IMPORTS) -> `matching` (Spotify tracks only) -> `probing` (reading the link's details; the fetched title and `duration_s` are stored as soon as known) -> `downloading` (`download` set, `progress` = downloaded percent when the size is known, else 0) -> `storing` (uploading to R2, `progress` 100).
  The backend downloads the audio with yt-dlp on its own host (audio-only format when offered, no transcoding), uploads it to R2 as `original.{ext}`, then continues exactly like `complete`. Failures (unsupported/private link, live stream, playlist, longer than MAX_DURATION_S, larger than MAX_UPLOAD_MB, quota, site refusal) set the song `failed` with a human-readable `error`; failed imports have no original, so `reprocess` returns 409 `original_missing`.
  Rejects: links that are neither http(s) nor a supported `spotify:` URI, credentials in the link, or hosts that are/resolve to private, loopback or link-local addresses (400 `invalid_url`), quota already used up (403 `quota_exceeded`), rate limit (429), full queue (429 `queue_full`). Songs still `importing` count against `MAX_CONCURRENT_JOBS`.
- `POST /api/songs/import/batch` `{items:[{url, title?}], model}` -> `{songs: Song[], failed: {url, error, code}[]}`. Queues 1..200 link imports in order (the songs picked from a playlist), each exactly like `import`; one request against the rate limit. Items that `import` would refuse (`invalid_url`, `quota_exceeded`, `queue_full`, ...) are listed in `failed` instead of failing the batch. 400 `invalid_batch` for an empty or oversized list.
- `POST /api/songs/{id}/cancel` -> Song. Takes a `pending` song out of the queue, or stops an import that is still `importing` (kills the download), and sets the song `failed` with error "The import was cancelled." (links that never downloaded) or "Cancelled before processing started." (anything else; it can be `reprocess`ed later). 409 `not_cancellable` otherwise. Deleting an importing song stops its download too.
- `POST /api/songs/{id}/upload/parts` `{part_numbers:number[]}` -> `{urls:{part_number:number,url:string}[]}` (multipart only)
- `POST /api/songs/{id}/complete` `{parts?:{part_number:number,etag:string}[]}` -> Song. Completes multipart if needed, HEADs the object (size must match and be within cap), then moves the song to `pending` and starts it at once if the user has a free slot (job created, Modal spawned; status `queued`). Idempotent.
- `GET /api/songs/{id}` -> SongDetail (stems/peaks_url only when ready; presigned URLs valid 1h)
- `PUT /api/songs/{id}/drum-breaks` `{times:number[]}` -> `{times:number[]}`. Replaces the song's drum-notation line breaks: the start times (seconds) of the bars that begin a new row, so they stay with the music when the tempo map changes the bars. The server keeps times in 0 < t <= 86400, rounded to microseconds, sorted, one per millisecond; more than 2000 -> 400 `too_many_breaks`. Saving times clears the legacy bar indices. SongDetail carries them as `drum_break_times`, and the legacy `drum_breaks` (bar indices, still accepted as `{bars:number[]}` -> `{bars}` from older clients) for clients to convert: the bars of the default tempo map at the time they were set.
- `PUT /api/songs/{id}/tempo-markers` `{markers:TempoMarker[]}` -> `{markers:TempoMarker[]}`. Replaces the song's tempo map: from each marker on, the beats are a fixed grid (`manual`) or the detected beats of `analysis.json` (`auto`), until the next marker; every marker starts a bar. The server drops malformed markers (unknown kind, time outside 0..86400, `num`/`den` out of range) and malformed `clicks` (the marker is kept without them), clamps and rounds `bpm`, sorts by time, keeps one marker per 20 ms, and makes the first marker sit at 0 (adding an auto marker there when none is). More than 1000 -> 400 `too_many_markers`. New songs (and songs from before the feature) hold `[{"time":0,"kind":"auto"}]`. Snapping (a marker after a manual one sits a whole number of its beats later) is kept by the client, not checked by the server; so is keeping the first marker auto (the client treats it as the song's start, never edits it, and on load moves a manual marker at 0 from older maps one bar later).
- `PUT /api/songs/{id}/settings` `{settings:PlaybackSettings}` -> `{settings:PlaybackSettings}`. Replaces the song's playback settings (see `playback.md`). The server normalises the set: missing or malformed fields take their defaults, numbers are clamped (volumes and speed rounded to 0.001, `target_bpm` to 0.01, semitones to an integer), `speed` is 1 when `target_bpm` is set, unknown stems dropped and stem lists put in vocals, drums, bass, other order, so a set read back is always complete.
- `PATCH /api/songs/{id}` `{title}` -> Song; `DELETE /api/songs/{id}` -> 204 (removes R2 prefix `users/{uid}/songs/{sid}/`, DB rows)
- `POST /api/songs/{id}/reprocess` `{model}` -> Song (needs original still present; deletes old stems; joins the back of the queue as `pending`, started at once when a slot is free; 429 `queue_full`)
- `GET /api/songs/{id}/stems/{name}/download?format=m4a|flac` -> 302 to presigned GET with `Content-Disposition: attachment; filename="{title} - {name}.{ext}"`
- `GET /api/me/usage` -> Usage
- `GET /api/me/listening-settings` -> `{settings: PlaybackSettings | null}` (null until first saved); `PUT /api/me/listening-settings` `{settings:PlaybackSettings}` -> `{settings}`, normalised like song settings. One set per user, used for every song while the player's settings source is Listening.
Setlists (auth required, the user's own; other users' ids return 404; see `playback.md`):
- `GET /api/setlists` -> `{setlists: Setlist[]}`, most recently changed first.
- `POST /api/setlists` `{name, settings_source?, transition?, gap_s?, count_in_bars?, song_ids?: string[]}` -> SetlistDetail. `name` is trimmed, 1..200 characters (400 `invalid_name`); `settings_source` defaults to `setlist`, `transition` to `stop`, `gap_s` to 2, `count_in_bars` to 0 (400 `invalid_settings_source` / `invalid_transition` / `invalid_gap` / `invalid_count_in`). Songs that are not the user's are skipped.
- `GET /api/setlists/{id}` -> SetlistDetail; `PATCH /api/setlists/{id}` `{name?, settings_source?, transition?, gap_s?, count_in_bars?}` -> SetlistDetail; `DELETE /api/setlists/{id}` -> 204.
- `POST /api/setlists/{id}/entries` `{song_ids: string[]}` -> SetlistDetail. Appends the user's songs among them (a song may appear more than once), each with a copy of its current settings. At most 500 entries (400 `too_many_entries`).
- `PUT /api/setlists/{id}/entries` `{entries: {id, transition: "continue"|"stop"|null, notes?: string, count_in?: CountIn, start_s?: number}[]}` -> SetlistDetail. The list is the new order with each entry's transition and notes (trimmed, at most 1000 characters, 400 `invalid_notes`); entries left out are removed. `count_in` and `start_s` left out keep the entry's (a `count_in` given replaces all three fields, missing ones becoming null); out of range: 400 `invalid_count_in` / `invalid_start`. Unknown or repeated ids: 400 `invalid_entry`.
- `PUT /api/setlists/{id}/entries/{entry_id}/settings` `{settings: PlaybackSettings}` -> `{settings}`, normalised like song settings.
- Deleting a song removes its entries from every setlist.
Webhook: `POST /api/webhooks/jobs/{job_id}` (token auth as above, not cookie). Idempotent; ignores updates for jobs already in a terminal state or for a stale attempt (and tells the worker to stop, see Cancellation above). Deleting a song makes its running worker stop at its next update (heartbeat every ~15s) and remove what it already uploaded.

Job/song state machine: song `uploading` -> (complete) `pending` -> (slot free) `queued`; a link import starts `pending` -> (slot free) `importing` -> (download stored) `queued` | `failed`; `pending` -> (cancel) `failed`; songs still `importing` when the backend starts were interrupted and go back to `pending` (keeping their place) to download again; `queued` -> (first `running` webhook) `processing` -> `ready` | `failed`. `ready`/`failed` -> (reprocess) `pending`. Retryable failure with attempts < 3 re-spawns after backoff (30s, 120s) and stays `processing`/`queued`; reaper fails jobs without a heartbeat for 5 minutes, or 30 minutes while the worker has not reported yet (no `stage`: the call is still waiting for a GPU), retrying if attempts left and cancelling the abandoned Modal call via `cancel` and deletes `uploading` songs older than 24h (abort multipart, remove objects).

Env (backend): `DATABASE_URL`, `PUBLIC_BASE_URL`, `BIND_ADDR` (default 0.0.0.0:8080), `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_REGION` (default `auto`), `MODAL_ENDPOINT_URL`, `MODAL_SHARED_SECRET`, `WEBHOOK_SIGNING_KEY`, `MAX_UPLOAD_MB` (default 200), `MAX_DURATION_S` (default 900), `USER_QUOTA_MB` (default 5000), `MAX_CONCURRENT_JOBS` (default 2, per user), `MAX_QUEUED_PER_USER` (default 50), `MAX_CONCURRENT_IMPORTS` (default 2, across all users), `IMPORT_TIMEOUT_S` (default 600), `YTDLP_PATH` (default `yt-dlp`), `COOKIE_SECURE` (optional override).
