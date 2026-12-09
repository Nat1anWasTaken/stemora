/**
 * Dev-only mock of the Stemora backend (docs/contract.md). Enabled with VITE_MOCK=1.
 * In-memory state; resets when the dev server restarts. Seeded login: dev@stemora.test / password.
 * VITE_MOCK_FRESH=1 starts with zero users to exercise first-run bootstrap.
 */
import { randomUUID } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Plugin } from "vite"

type Role = "admin" | "user"
interface MockUser { id: string; email: string; password: string; role: Role }
interface MockSong {
  id: string
  title: string
  status: "pending" | "importing" | "uploading" | "queued" | "processing" | "ready" | "failed"
  duration_s: number | null
  size_bytes: number
  model: "htdemucs" | "htdemucs_ft" | "scnet_xl_ihf"
  progress: number
  stage: string | null
  error: string | null
  source_url: string | null
  created_at: string
  download: { downloaded_bytes: number; total_bytes: number | null; speed_bps: number | null; eta_s: number | null } | null
  /** when the song joined the queue (ms), while pending */
  queuedAt?: number
  /** link import started at this time (ms) */
  importStart?: number
  /** link import ends with this error instead */
  importFail?: string
  /** simulation start (ms) for queued/processing songs */
  simStart?: number
  /** keep failing (for the seeded failed song) */
  fixedFail?: boolean
  multipart?: boolean
}

const STEMS = ["vocals", "drums", "bass", "other"] as const
const MIB = 1024 * 1024
const mockModel = (m: unknown): MockSong["model"] => (m === "scnet_xl_ihf" ? m : "htdemucs")
const STAGES = ["downloading", "validating", "separating", "encoding", "uploading"]
/** MAX_CONCURRENT_JOBS: songs importing/queued/processing at once; more wait as `pending`. */
const MAX_ACTIVE = 2

const DEFAULT_MARKERS = [{ time: 0, kind: "auto" }]

export function mockApi(): Plugin {
  const users: MockUser[] = []
  if (process.env.VITE_MOCK_FRESH !== "1") {
    users.push({ id: randomUUID(), email: "dev@stemora.test", password: "password", role: "admin" })
  }
  const sessions = new Map<string, string>()
  // Mirrors the backend: the list never includes the token or link (stored hashed server-side).
  const invites: { id: string; created_at: string; expires_at: string; used_at: string | null; used_by_email: string | null; status: "pending" | "used" | "expired" }[] = []
  const now = Date.now()
  const iso = (ms: number) => new Date(ms).toISOString()
  /** A manual marker's click pattern as the server keeps it: 1..32 beats of 1..8 known levels. */
  const validClicks = (c: unknown) =>
    Array.isArray(c) && c.length >= 1 && c.length <= 32 && c.every((col) => Array.isArray(col) && col.length >= 1 && col.length <= 8 && col.every((l) => l === "accent" || l === "normal" || l === "soft" || l === "muted"))
  /** Tempo maps per song id (PUT /api/songs/{id}/tempo-markers). */
  const tempoMarkers = new Map<string, { time: number }[]>()
  /** Playback settings per song and the listening set (PUT /api/songs/{id}/settings, /api/me/listening-settings); stored as sent. */
  const songSettings = new Map<string, unknown>()
  let listeningSettings: unknown = null
  /** Setlists (docs/contract.md): entries hold song ids; the API view joins the songs. */
  type MockCountIn = { bars: number | null; beats: number | null; bpm: number | null }
  type MockEntry = { id: string; song_id: string; settings: unknown; transition: "continue" | "stop" | null; notes: string; count_in: MockCountIn; start_s: number }
  type MockSetlist = { id: string; name: string; settings_source: string; transition: string; gap_s: number; count_in_bars: number; created_at: string; updated_at: string; entries: MockEntry[] }
  const setlists: MockSetlist[] = []
  /** Drum-notation line breaks (bar start times) per song id (PUT /api/songs/{id}/drum-breaks). */
  const drumBreaks = new Map<string, number[]>()
  const songs: MockSong[] = [
    { id: randomUUID(), title: "Mock Song - Four Stems", status: "ready", duration_s: 20, size_bytes: 3.1 * MIB, model: "htdemucs", progress: 100, stage: "done", error: null, source_url: null, download: null, created_at: iso(now - 3600e3) },
    { id: randomUUID(), title: "Rainy Day Blues (live)", status: "processing", duration_s: null, size_bytes: 8.4 * MIB, model: "scnet_xl_ihf", progress: 0, stage: "separating", error: null, source_url: null, download: null, created_at: iso(now - 60e3), simStart: now - 5e3 },
    { id: randomUUID(), title: "corrupt-recording.mp3", status: "failed", duration_s: null, size_bytes: 0.2 * MIB, model: "htdemucs", progress: 35, stage: "validating", error: "File does not contain a decodable audio stream.", source_url: null, download: null, created_at: iso(now - 7200e3), fixedFail: true },
  ]
  // Enough ready songs to page through the library (infinite scroll loads 30 at a time).
  const FILLER = ["Morning Coffee", "Neon Skyline", "Paper Planes", "Golden Hour", "Midnight Drive", "Ocean Avenue", "Static Hearts", "Velvet Rain", "Northern Lights", "Slow Burn", "Wildflower", "City of Glass", "Echoes", "Low Tide", "Fever Dream", "Silver Lining", "Back Porch Jam", "Lost in Tokyo", "Satellite", "Brass & Bones"]
  if (process.env.VITE_MOCK_FRESH !== "1") {
    for (let i = 0; i < 40; i++) {
      const title = `${FILLER[i % FILLER.length]}${i >= FILLER.length ? " (Live)" : ""}`
      songs.push({ id: randomUUID(), title, status: "ready", duration_s: 120 + ((i * 37) % 240), size_bytes: (3 + (i % 7)) * MIB, model: i % 3 === 0 ? "scnet_xl_ihf" : "htdemucs", progress: 100, stage: "done", error: null, source_url: null, download: null, created_at: iso(now - (2 + i * 9) * 3600e3) })
    }
  }
  songs.forEach((s) => (s.size_bytes = Math.round(s.size_bytes)))

  /** GET /api/songs: same params and shape as the backend; the cursor is just an offset here. */
  const SORTS: Record<string, (a: MockSong, b: MockSong) => number> = {
    newest: (a, b) => b.created_at.localeCompare(a.created_at),
    oldest: (a, b) => a.created_at.localeCompare(b.created_at),
    title: (a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()),
    title_desc: (a, b) => b.title.toLowerCase().localeCompare(a.title.toLowerCase()),
    longest: (a, b) => (b.duration_s ?? -1) - (a.duration_s ?? -1),
    shortest: (a, b) => (a.duration_s ?? -1) - (b.duration_s ?? -1),
  }
  const STATUSES = ["pending", "importing", "uploading", "queued", "processing", "ready", "failed"]
  function listSongs(res: ServerResponse, params: URLSearchParams) {
    const compare = SORTS[params.get("sort") || "newest"]
    if (!compare) return err(res, 400, "invalid_sort", "unknown sort order")
    const offset = Number(params.get("cursor") || 0)
    if (!Number.isInteger(offset) || offset < 0) return err(res, 400, "invalid_cursor", "invalid cursor")
    const limit = Math.min(100, Math.max(1, Number(params.get("limit")) || 30))
    songs.forEach(tick)
    const q = (params.get("q") ?? "").trim().toLowerCase()
    const statuses = params.get("status")?.split(",").filter(Boolean) ?? null
    if (statuses?.some((st) => !STATUSES.includes(st))) return err(res, 400, "invalid_status", "unknown song status")
    const matching = songs.filter((s) => s.title.toLowerCase().includes(q) && (!statuses || statuses.includes(s.status))).sort((a, b) => compare(a, b) || a.id.localeCompare(b.id))
    const page = matching.slice(offset, offset + limit)
    const next = offset + limit < matching.length ? String(offset + limit) : null
    return json(res, 200, { songs: page.map(publicSong), next_cursor: next, total: matching.length })
  }

  const IMPORT_SIZE = Math.round(6.3 * MIB)
  // Mirrors the backend's import stages: waiting -> probing -> downloading -> storing.
  function tickImport(s: MockSong) {
    if (s.importStart === undefined || s.status !== "importing") return
    const t = (Date.now() - s.importStart) / 1000
    s.download = null
    if (t < 1) { s.stage = "waiting"; s.progress = 0; return }
    // Spotify tracks are first found on YouTube.
    if (t < 2.5) { s.stage = s.source_url?.includes("spotify.com/track/") && t < 1.8 ? "matching" : "probing"; return }
    if (s.importFail) { s.status = "failed"; s.stage = null; s.error = s.importFail; s.importStart = undefined; return }
    if (s.title === s.source_url) s.title = "Imported Song (mock)"
    s.duration_s = 214
    if (t < 9) {
      const f = (t - 2.5) / 6.5
      s.stage = "downloading"
      s.progress = Math.round(f * 100)
      s.download = { downloaded_bytes: Math.round(f * IMPORT_SIZE), total_bytes: IMPORT_SIZE, speed_bps: IMPORT_SIZE / 6.5, eta_s: Math.ceil(9 - t) }
      return
    }
    if (t < 10) { s.stage = "storing"; s.progress = 100; return }
    s.importStart = undefined
    s.size_bytes = IMPORT_SIZE
    s.status = "queued"
    s.simStart = Date.now()
  }

  function tick(s: MockSong) {
    tickImport(s)
    if (s.status === "importing") return
    if (s.simStart === undefined || s.fixedFail) return
    const t = (Date.now() - s.simStart) / 1000
    if (t < 2) { s.status = "queued"; s.progress = 0; s.stage = null }
    else if (t < 16) {
      s.status = "processing"
      s.progress = Math.min(99, Math.round(((t - 2) / 14) * 100))
      s.stage = STAGES[Math.min(STAGES.length - 1, Math.floor(((t - 2) / 14) * STAGES.length))]
    } else { s.status = "ready"; s.progress = 100; s.stage = "done"; s.duration_s = 20; s.simStart = undefined }
  }
  // Mirrors the backend's queue: start the oldest pending songs while there are free slots.
  const waiting = () => songs.filter((s) => s.status === "pending").sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0))
  function pump() {
    songs.forEach(tick)
    let free = MAX_ACTIVE - songs.filter((s) => s.status === "importing" || s.status === "queued" || s.status === "processing").length
    for (const s of waiting()) {
      if (free-- <= 0) break
      s.queuedAt = undefined
      if (s.source_url && s.size_bytes === 0) { s.status = "importing"; s.stage = "waiting"; s.importStart = Date.now() }
      else { s.status = "queued"; s.simStart = Date.now() }
    }
  }
  const enqueue = (s: MockSong) => {
    s.status = "pending"; s.stage = null; s.progress = 0; s.error = null; s.simStart = undefined; s.queuedAt = Date.now()
    pump()
  }
  const publicSong = (s: MockSong) => {
    tick(s)
    const { simStart: _a, fixedFail: _b, multipart: _c, importStart: _d, importFail: _e, queuedAt: _f, ...rest } = s
    void _a; void _b; void _c; void _d; void _e; void _f
    const position = waiting().indexOf(s)
    return { ...rest, queue_position: position < 0 ? null : position + 1 }
  }

  const json = (res: ServerResponse, status: number, body?: unknown) => {
    res.statusCode = status
    if (body === undefined) return res.end()
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify(body))
  }
  const err = (res: ServerResponse, status: number, code: string, error: string) => json(res, status, { error, code })
  const readBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks).toString()
    try { return raw ? JSON.parse(raw) : {} } catch { return {} }
  }
  const cookieUser = (req: IncomingMessage) => {
    const m = /stemora_session=([^;]+)/.exec(req.headers.cookie ?? "")
    const id = m && sessions.get(m[1])
    return users.find((u) => u.id === id)
  }
  const startSession = (res: ServerResponse, u: MockUser) => {
    const sid = randomUUID()
    sessions.set(sid, u.id)
    res.setHeader("set-cookie", `stemora_session=${sid}; Path=/; HttpOnly; SameSite=Lax`)
  }
  const pubUser = (u: MockUser) => ({ id: u.id, email: u.email, role: u.role })

  return {
    name: "stemora-mock-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://x")
        const path = url.pathname
        const method = req.method ?? "GET"

        // Fake presigned upload target: PUT /mock-upload/{id}[/part/{n}]
        const up = /^\/mock-upload\/([\w-]+)(?:\/part\/(\d+))?$/.exec(path)
        if (up && method === "PUT") {
          let size = 0
          for await (const c of req) size += (c as Buffer).length
          await new Promise((r) => setTimeout(r, 400 + Math.random() * 600))
          res.setHeader("etag", `"mock-etag-${up[1].slice(0, 6)}-${up[2] ?? "0"}-${size}"`)
          res.setHeader("access-control-expose-headers", "ETag")
          return json(res, 200)
        }
        if (!path.startsWith("/api/")) return next()

        try {
          const user = cookieUser(req)
          // ---- auth
          if (path === "/api/auth/status" && method === "GET") return json(res, 200, { needs_bootstrap: users.length === 0 })
          if (path === "/api/auth/bootstrap" && method === "POST") {
            if (users.length > 0) return err(res, 403, "bootstrap_closed", "Already bootstrapped")
            const b = await readBody(req)
            const u: MockUser = { id: randomUUID(), email: String(b.email), password: String(b.password), role: "admin" }
            users.push(u); startSession(res, u)
            return json(res, 200, pubUser(u))
          }
          if (path === "/api/auth/login" && method === "POST") {
            const b = await readBody(req)
            const u = users.find((x) => x.email === b.email && x.password === b.password)
            if (!u) return err(res, 401, "invalid_credentials", "Invalid email or password")
            startSession(res, u)
            return json(res, 200, pubUser(u))
          }
          if (path === "/api/auth/logout" && method === "POST") {
            res.setHeader("set-cookie", "stemora_session=; Path=/; Max-Age=0")
            return json(res, 204)
          }
          if (path === "/api/auth/me" && method === "GET") return user ? json(res, 200, pubUser(user)) : err(res, 401, "unauthorized", "Not signed in")
          if (path === "/api/auth/me" && method === "PATCH") {
            if (!user) return err(res, 401, "unauthorized", "Not signed in")
            const b = await readBody(req)
            if (b.current_password !== user.password) return err(res, 401, "invalid_credentials", "current password is incorrect")
            const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : undefined
            if (email && users.some((u) => u.email === email && u.id !== user.id)) return err(res, 409, "email_taken", "an account with that email already exists")
            if (typeof b.new_password === "string" && b.new_password.length < 8) return err(res, 400, "weak_password", "password must be at least 8 characters")
            if (email) user.email = email
            if (typeof b.new_password === "string") user.password = b.new_password
            return json(res, 200, pubUser(user))
          }
          const inv = /^\/api\/invites\/([^/]+)$/.exec(path)
          if (inv && method === "GET") return json(res, 200, { valid: inv[1] !== "invalid" && inv[1] !== "expired" })
          if (path === "/api/auth/accept-invite" && method === "POST") {
            const b = await readBody(req)
            const u: MockUser = { id: randomUUID(), email: String(b.email), password: String(b.password), role: "user" }
            users.push(u); startSession(res, u)
            return json(res, 200, pubUser(u))
          }

          if (!user) return err(res, 401, "unauthorized", "Not signed in")

          // ---- admin
          if (path === "/api/admin/invites") {
            if (user.role !== "admin") return err(res, 403, "forbidden", "Admins only")
            if (method === "GET") return json(res, 200, invites)
            if (method === "POST") {
              const token = randomUUID().replace(/-/g, "")
              const expires_at = iso(Date.now() + 7 * 86400e3)
              invites.unshift({ id: token.slice(0, 12), created_at: iso(Date.now()), expires_at, used_at: null, used_by_email: null, status: "pending" })
              return json(res, 200, { token, url: `http://${req.headers.host}/invite/${token}`, expires_at })
            }
          }
          if (path === "/api/me/listening-settings") {
            if (method === "PUT") listeningSettings = (await readBody(req)).settings ?? null
            return json(res, 200, { settings: listeningSettings })
          }
          if (path === "/api/me/usage") return json(res, 200, { used_bytes: songs.reduce((a, s) => a + s.size_bytes, 0), quota_bytes: 5000 * MIB })

          // ---- setlists
          const setlistView = (l: MockSetlist) => {
            const live = l.entries.filter((e) => songs.some((x) => x.id === e.song_id))
            return { id: l.id, name: l.name, settings_source: l.settings_source, transition: l.transition, gap_s: l.gap_s, count_in_bars: l.count_in_bars, entry_count: live.length,
              duration_s: live.reduce((a, e) => a + (songs.find((x) => x.id === e.song_id)?.duration_s ?? 0), 0), created_at: l.created_at, updated_at: l.updated_at }
          }
          const setlistDetail = (l: MockSetlist) => ({ setlist: setlistView(l), entries: l.entries.flatMap((e) => {
            const song = songs.find((x) => x.id === e.song_id)
            return song ? [{ id: e.id, song: publicSong(song), settings: e.settings, transition: e.transition, notes: e.notes, count_in: e.count_in, start_s: e.start_s }] : []
          }) })
          const appendSongs = (l: MockSetlist, ids: unknown) => {
            for (const id of Array.isArray(ids) ? ids : []) {
              if (songs.some((x) => x.id === id)) l.entries.push({ id: randomUUID(), song_id: id as string, settings: songSettings.get(id as string) ?? null, transition: null, notes: "", count_in: { bars: null, beats: null, bpm: null }, start_s: 0 })
            }
            l.updated_at = iso(Date.now())
          }
          if (path === "/api/setlists") {
            if (method === "GET") return json(res, 200, { setlists: [...setlists].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map(setlistView) })
            if (method === "POST") {
              const b = await readBody(req)
              const name = typeof b.name === "string" ? b.name.trim() : ""
              if (!name) return err(res, 400, "invalid_name", "a setlist needs a name of 1 to 200 characters")
              const now = iso(Date.now())
              const l: MockSetlist = { id: randomUUID(), name, settings_source: (b.settings_source as string) ?? "setlist", transition: (b.transition as string) ?? "stop", gap_s: typeof b.gap_s === "number" ? b.gap_s : 2, count_in_bars: typeof b.count_in_bars === "number" ? b.count_in_bars : 0, created_at: now, updated_at: now, entries: [] }
              appendSongs(l, b.song_ids)
              setlists.push(l)
              return json(res, 200, setlistDetail(l))
            }
          }
          const sm = /^\/api\/setlists\/([\w-]+)(?:\/(entries)(?:\/([\w-]+)\/settings)?)?$/.exec(path)
          if (sm) {
            const l = setlists.find((x) => x.id === sm[1])
            if (!l) return err(res, 404, "not_found", "Setlist not found")
            if (!sm[2]) {
              if (method === "GET") return json(res, 200, setlistDetail(l))
              if (method === "DELETE") { setlists.splice(setlists.indexOf(l), 1); return json(res, 204) }
              if (method === "PATCH") {
                const b = await readBody(req)
                if (typeof b.name === "string" && b.name.trim()) l.name = b.name.trim()
                if (typeof b.settings_source === "string") l.settings_source = b.settings_source
                if (typeof b.transition === "string") l.transition = b.transition
                if (typeof b.gap_s === "number") {
                  if (!(b.gap_s >= 0 && b.gap_s <= 60)) return err(res, 400, "invalid_gap", "the gap between songs is 0 to 60 seconds")
                  l.gap_s = b.gap_s
                }
                if (typeof b.count_in_bars === "number") {
                  if (!(Number.isInteger(b.count_in_bars) && b.count_in_bars >= 0 && b.count_in_bars <= 8)) return err(res, 400, "invalid_count_in", "a count-in is 0 to 8 bars")
                  l.count_in_bars = b.count_in_bars
                }
                l.updated_at = iso(Date.now())
                return json(res, 200, setlistDetail(l))
              }
            } else if (sm[3] && method === "PUT") {
              const e = l.entries.find((x) => x.id === sm[3])
              if (!e) return err(res, 404, "not_found", "Entry not found")
              e.settings = (await readBody(req)).settings ?? null
              return json(res, 200, { settings: e.settings })
            } else if (method === "POST") {
              appendSongs(l, (await readBody(req)).song_ids)
              return json(res, 200, setlistDetail(l))
            } else if (method === "PUT") {
              const list = ((await readBody(req)).entries ?? []) as { id: string; transition: "continue" | "stop" | null; notes?: string; count_in?: Partial<MockCountIn>; start_s?: number }[]
              const next: MockEntry[] = []
              for (const e of list) {
                const old = l.entries.find((x) => x.id === e.id)
                if (!old || next.includes(old)) return err(res, 400, "invalid_entry", "unknown or repeated entry")
                const count_in = e.count_in ? { bars: e.count_in.bars ?? null, beats: e.count_in.beats ?? null, bpm: e.count_in.bpm ?? null } : old.count_in
                next.push({ ...old, transition: e.transition ?? null, notes: (e.notes ?? "").trim(), count_in, start_s: typeof e.start_s === "number" ? e.start_s : old.start_s })
              }
              l.entries = next
              l.updated_at = iso(Date.now())
              return json(res, 200, setlistDetail(l))
            }
          }

          // ---- songs
          if (path.startsWith("/api/songs")) pump()
          if (path === "/api/songs" && method === "GET") return listSongs(res, url.searchParams)
          if (path === "/api/songs" && method === "POST") {
            const b = await readBody(req)
            if (!String(b.content_type ?? "").startsWith("audio/") && !/\.(mp3|m4a|wav|flac|ogg|opus|aac)$/i.test(String(b.filename))) return err(res, 415, "unsupported_media_type", "That does not look like an audio file")
            if (b.size > 200 * MIB) return err(res, 413, "too_large", "File is larger than 200 MB")
            const s: MockSong = { id: randomUUID(), title: String(b.title), status: "uploading", duration_s: null, size_bytes: Number(b.size), model: mockModel(b.model), progress: 0, stage: null, error: null, source_url: null, download: null, created_at: iso(Date.now()) }
            songs.push(s)
            if (b.size <= 50 * MIB) return json(res, 200, { song: publicSong(s), upload: { mode: "single", url: `/mock-upload/${s.id}`, headers: { "Content-Type": String(b.content_type || "application/octet-stream") } } })
            s.multipart = true
            const part_size = 16 * MIB
            return json(res, 200, { song: publicSong(s), upload: { mode: "multipart", upload_id: randomUUID(), part_size, part_count: Math.ceil(b.size / part_size) } })
          }
          // Links containing "broken" cannot be read, "long" are too long, "fail" fail during the import.
          if (path === "/api/songs/import/preview" && method === "POST") {
            const b = await readBody(req)
            const link = String(b.url ?? "").trim()
            if (!/^https?:\/\/[^/\s]+\.[^/\s]+/.test(link)) return err(res, 400, "invalid_url", "not a valid link")
            await new Promise((r) => setTimeout(r, 800))
            if (link.includes("broken")) return err(res, 422, "link_unavailable", "The link is private, removed or unavailable.")
            const long = link.includes("long")
            return json(res, 200, { title: "Imported Song (mock)", duration_s: long ? 3600 : 214, uploader: "Mock Artist", site: "Youtube", filesize: IMPORT_SIZE, problem: long ? "Audio is 60.0 min long; the maximum is 15.0 min." : null })
          }
          const addImport = (b: Record<string, unknown>, model: unknown): MockSong | string => {
            const link = String(b.url ?? "").trim()
            if (!/^https?:\/\/[^/\s]+\.[^/\s]+/.test(link)) return "not a valid link"
            const title = String(b.title ?? "").trim() || link.slice(0, 200)
            const s: MockSong = { id: randomUUID(), title, status: "pending", duration_s: null, size_bytes: 0, model: mockModel(model), progress: 0, stage: null, error: null, source_url: link, download: null, created_at: iso(Date.now()), importFail: link.includes("fail") ? "The link is private, removed or unavailable." : undefined }
            songs.push(s)
            enqueue(s)
            return s
          }
          if (path === "/api/songs/import" && method === "POST") {
            const b = await readBody(req)
            const s = addImport(b, b.model)
            return typeof s === "string" ? err(res, 400, "invalid_url", s) : json(res, 200, publicSong(s))
          }
          if (path === "/api/songs/import/batch" && method === "POST") {
            const b = await readBody(req)
            const items: Record<string, unknown>[] = Array.isArray(b.items) ? b.items : []
            if (items.length === 0 || items.length > 200) return err(res, 400, "invalid_batch", "send 1 to 200 links")
            const added: MockSong[] = []
            const failed: { url: string; error: string; code: string }[] = []
            for (const it of items) {
              const s = addImport(it, b.model)
              if (typeof s === "string") failed.push({ url: String(it.url), error: s, code: "invalid_url" })
              else added.push(s)
            }
            return json(res, 200, { songs: added.map(publicSong), failed })
          }
          // Spotify tracks get YouTube matches ("nomatch": none), Spotify albums/playlists and YouTube/SoundCloud
          // playlists list mock songs, "broken" links cannot be read; anything else is one song.
          if (path === "/api/songs/import/resolve" && method === "POST") {
            const b = await readBody(req)
            const link = String(b.url ?? "").trim()
            if (!/^(https?:\/\/[^/\s]+\.[^/\s]+|spotify:)/.test(link)) return err(res, 400, "invalid_url", "not a valid link")
            await new Promise((r) => setTimeout(r, 900))
            if (link.includes("broken")) return err(res, 422, "link_unavailable", "The link is private, removed or unavailable.")
            const spotify = /spotify/.test(link)
            if (spotify && /track/.test(link)) {
              const matches = link.includes("nomatch") ? [] : [
                { url: "https://www.youtube.com/watch?v=mock1", title: "Mock Song", channel: "Mock Artist - Topic", duration_s: 214, music: true, score: 1 },
                { url: "https://www.youtube.com/watch?v=mock2", title: "Mock Artist - Mock Song (Official Video)", channel: "Mock Artist", duration_s: 262, music: false, score: 0.86 },
                { url: "https://www.youtube.com/watch?v=mock3", title: "Mock Song (Lyrics)", channel: "Lyric Uploads", duration_s: 215, music: false, score: 0.8 },
                { url: "https://www.youtube.com/watch?v=mock4", title: "Mock Artist - Mock Song (Live at the Mock Arena)", channel: "Mock Fan", duration_s: 301, music: false, score: 0.41 },
              ]
              return json(res, 200, { kind: "song", title: "Mock Song", subtitle: "Mock Artist", site: "Spotify", matches,
                entries: [{ url: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT", title: "Mock Song", artists: ["Mock Artist"], duration_s: 213.6, problem: null }] })
            }
            if (spotify || /playlist|\/sets\/|\/album\/|\/browse\//.test(link)) {
              const entries = Array.from({ length: 14 }, (_, i) => ({
                url: spotify ? `https://open.spotify.com/track/mock${String(i).padStart(18, "0")}` : `https://www.youtube.com/watch?v=mock${i}`,
                title: i === 6 ? "A Very Long Live Jam That Goes On And On (Extended Festival Version)" : `Mock Track ${i + 1}`,
                artists: spotify ? ["Mock Artist", ...(i % 3 === 0 ? ["Guest"] : [])] : ["Mock Channel"],
                duration_s: i === 6 ? 2400 : 150 + i * 13,
                problem: i === 6 ? "Audio is 40.0 min long; the maximum is 15.0 min." : null,
              }))
              return json(res, 200, { kind: "collection", title: spotify ? "Mock Road Trip" : "Mock Playlist", subtitle: spotify ? "Mock Listener" : null, site: spotify ? "Spotify" : "YouTube", entries, matches: null })
            }
            return json(res, 200, { kind: "song", title: "Imported Song (mock)", subtitle: "Mock Artist", site: "YouTube", matches: null,
              entries: [{ url: link, title: "Imported Song (mock)", artists: ["Mock Artist"], duration_s: 214, problem: link.includes("long") ? "Audio is 60.0 min long; the maximum is 15.0 min." : null }] })
          }
          const m = /^\/api\/songs\/([\w-]+)(?:\/(.+))?$/.exec(path)
          if (m) {
            const s = songs.find((x) => x.id === m[1])
            if (!s) return err(res, 404, "not_found", "Song not found")
            const sub = m[2]
            if (!sub && method === "GET") {
              const p = publicSong(s)
              return json(res, 200, s.status === "ready"
                ? { song: p, stems: STEMS.map((name) => ({ name, url: `/mock/${name}.m4a`, size_bytes: 240000 })), peaks_url: "/mock/peaks.json", analysis_url: "/mock/analysis.json", drum_breaks: [], drum_break_times: drumBreaks.get(s.id) ?? [], tempo_markers: tempoMarkers.get(s.id) ?? DEFAULT_MARKERS, settings: songSettings.get(s.id) ?? null }
                : { song: p, stems: [], peaks_url: null, analysis_url: null, drum_breaks: [], drum_break_times: drumBreaks.get(s.id) ?? [], tempo_markers: tempoMarkers.get(s.id) ?? DEFAULT_MARKERS, settings: songSettings.get(s.id) ?? null })
            }
            if (sub === "tempo-markers" && method === "PUT") {
              const b = await readBody(req)
              const list = Array.isArray(b.markers) ? (b.markers as Record<string, unknown>[]) : []
              if (list.length > 1000) return err(res, 400, "too_many_markers", "too many tempo markers")
              const ok = list
                .filter((m) => typeof m.time === "number" && m.time >= 0 && (m.kind === "auto" || (m.kind === "manual" && typeof m.bpm === "number" && [2, 4, 8, 16].includes(m.den as number) && Number.isInteger(m.num) && (m.num as number) >= 1 && (m.num as number) <= 32)))
                .map((m) => (m.kind === "auto" ? { time: m.time as number, kind: "auto" } : { time: m.time as number, kind: "manual", bpm: Math.round(Math.min(400, Math.max(20, m.bpm as number)) * 100) / 100, num: m.num, den: m.den, ...(validClicks(m.clicks) ? { clicks: m.clicks } : {}) }))
                .sort((x, y) => x.time - y.time)
              const out: { time: number }[] = []
              for (const m of ok) {
                if (out.length === 0) {
                  if (m.time < 0.02) { out.push({ ...m, time: 0 }); continue }
                  out.push(DEFAULT_MARKERS[0])
                }
                if (m.time - out[out.length - 1].time >= 0.02) out.push(m)
              }
              const markers = out.length ? out : DEFAULT_MARKERS
              tempoMarkers.set(s.id, markers)
              return json(res, 200, { markers })
            }
            if (sub === "settings" && method === "PUT") {
              const settings = (await readBody(req)).settings ?? null
              songSettings.set(s.id, settings)
              return json(res, 200, { settings })
            }
            if (sub === "drum-breaks" && method === "PUT") {
              const b = await readBody(req)
              const times = [...new Set(((b.times ?? []) as number[]).filter((t) => Number.isFinite(t) && t > 0 && t <= 86400))].sort((x, y) => x - y)
              if (times.length > 2000) return err(res, 400, "too_many_breaks", "too many line breaks")
              drumBreaks.set(s.id, times)
              return json(res, 200, { times })
            }
            if (!sub && method === "PATCH") { const b = await readBody(req); s.title = String(b.title); return json(res, 200, publicSong(s)) }
            if (!sub && method === "DELETE") { songs.splice(songs.indexOf(s), 1); pump(); return json(res, 204) }
            if (sub === "upload/parts" && method === "POST") {
              const b = await readBody(req)
              return json(res, 200, { urls: (b.part_numbers as number[]).map((n) => ({ part_number: n, url: `/mock-upload/${s.id}/part/${n}` })) })
            }
            if (sub === "cancel" && method === "POST") {
              tick(s)
              if (s.status !== "importing" && s.status !== "pending") return err(res, 409, "not_cancellable", "the song is no longer waiting or importing")
              const link = s.source_url !== null && s.size_bytes === 0
              s.status = "failed"; s.stage = null; s.download = null; s.importStart = undefined; s.queuedAt = undefined
              s.error = link ? "The import was cancelled." : "Cancelled before processing started."
              pump()
              return json(res, 200, publicSong(s))
            }
            if (sub === "complete" && method === "POST") {
              if (s.status === "uploading") enqueue(s)
              return json(res, 200, publicSong(s))
            }
            if (sub === "reprocess" && method === "POST") {
              const b = await readBody(req)
              s.model = mockModel(b.model)
              s.fixedFail = false
              enqueue(s)
              return json(res, 200, publicSong(s))
            }
            const dl = /^stems\/(\w+)\/download$/.exec(sub ?? "")
            if (dl && method === "GET") {
              res.statusCode = 302
              res.setHeader("location", `/mock/${dl[1]}.m4a`)
              return res.end()
            }
          }
          return err(res, 404, "not_found", `No mock route for ${method} ${path}`)
        } catch (e) {
          return err(res, 500, "mock_error", String(e))
        }
      })
    },
  }
}
