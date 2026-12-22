# Playback: settings, Up Next and setlists

Design for listening to and performing with songs, not only practising one at a time. Interfaces it adds are
specified in `contract.md`; this file explains the model and where things go in the UI.Steps marked are not
built yet.

## Words
- **Processing**: songs being imported or split into stems (the server-side job queue, formerly "Queue").
- **Up Next**: what plays after the current song on this device. Never called "queue" in the UI.
- **Setlist**: a saved, named, ordered list of songs, for listening or for the stage.

## Settings
A *settings set* holds the playback preferences: the mixer (volume, mute, solo per stem), speed (a multiplier, or a fixed BPM), key
(semitones relative to the original, plus the key switch), which stems follow the key, the metronome click on/off and
the click sound. Speed and key are relative, and a fixed BPM is worked out per song, so a set can apply to any song.

What belongs to the song itself is never part of a set: the tempo map, its click patterns, drum line breaks and the
analysis. They always come from the song.

Sets live in three places:

| Source | Stored | Scope | Offered | Typical use |
| --- | --- | --- | --- | --- |
| Song settings | one per song (`songs.settings`) | the song, everywhere | always | practice |
| Setlist settings | one per setlist entry | the song in that setlist | while playing a setlist | stage |
| Listening settings | one per user (`users.listening_settings`) | every song | always | listening |

One switch picks the source, and the player reads **and writes** only that source. There is no mixing or inheritance:
every value you hear comes from the selected set, and every change you make goes back to it. Data moves between sources
only through explicit actions ("Save as song settings", "Copy to setlist entry"). A setlist entry gets a *copy* of the
song settings when it is added, so practising later never changes a rehearsed setlist.

Switching the source by hand applies the new set at once (an A/B comparison). A song played from a setlist that is not
in it (added with Play next) uses its song settings while the switch is on Setlist, and says so.

### Persistence without waiting
- **Read**: `SongDetail.settings` arrives with the song, which the player already waits for, so there is no extra
  request and nothing flashes from defaults to the saved values.
- **Write**: the store and the engine change at once; the set is saved behind the UI (debounced, one request in flight,
  a keepalive request when the page goes away).
- **Failure**: unlike the tempo map, a failed save does not roll back what you hear. The unsent set stays in
  localStorage and is sent again on the next change, when the browser comes back online, or the next time the song
  opens (it wins over the server copy, being newer).
- **Migration**: a song without server settings is seeded from this browser's old per-song mixer and its global
  "stems that follow the key" and click sound, then saved, and the old mixer key is removed.
- **Conflicts**: last write wins. It is one user's data; two devices editing one song at the same moment is rare.

### Fixed BPM
A set can hold a target tempo (`target_bpm`) instead of a speed: "play everything at 160". Only the target is stored; the
speeds are worked out when a song plays (`frontend/src/player/speed-plan.ts`), so they never count as a change to save.
It works the same in every source, and copying a set copies the target.

The song is cut into sections of steady tempo, and each gets the speed `target / its BPM`. A manual tempo marker is a
section of its own; detected beats are cut at a bar line only where the tempo changes by more than 4 % for four bars, so
the detector's wobble and a band's small pushes are left alone. A section without a tempo keeps the speed around it, and
a song without any plays at its original speed.

Speeds stay within 0.5-1.5. A target outside that aims for half or double time, where the beats still line up (100 BPM at
a target of 160 plays at 80). Each section is decided by itself, so every section that can reach the target does, even
next to one in half time. With "Allow half / double time" off it stops at the limit instead (150). The panel says so
whenever the target is not what is heard.

The engine changes speed in place as the song crosses into a section, driven by a timer: a late one delays the new tempo
but never moves stems, clicks and playhead apart. Where the page is frozen in the background (iOS) the change waits until
the page runs again. The song's end, which the next song is scheduled from, adds up the sections' lengths at their speeds.

## UI placement
Same kind of thing, same component; one home per control; settings are edited in the player, never on a separate page.

| What | Where | Pattern |
| --- | --- | --- |
| Processing | main nav (was Queue); `/queue` redirects to `/processing` | count badge |
| Setlists | `Songs \| Setlists` pill tabs at the top of the Library | `pill` tabs, like Chords \| Drums |
| Settings source | chip on the player header's subtitle line, opening an `ActionMenu` radio group plus the copy actions | single choice |
| Fixed BPM, half / double time | under the dial in the metronome panel's Speed tab; the dial then sets the target | `PanelSetting` switches |
| Up Next | player header button left of More, with a count badge, opening a `ResponsivePanel` | panel of controls |
| Remove played songs (all before the current one) | Up Next panel, command palette | button, `useCommands` |
| Play next, Add to Up Next, Add to setlist… | song `ActionMenu` in the Library; Add to setlist… also in the player's More menu | song actions |
| Add to Up Next gesture | swipe a Library song right (left is Delete) | `use-swipe-action` |
| Next / previous song | mini player, Up Next panel, lock screen, command palette | Media Session, `useCommands` |
| Mini player | above the bottom nav on phones, bottom of the main area on desktop | `glass`, like the nav |
| Setlists | Library tab; a setlist page with Play, Perform, Setlist settings and an options menu; entry menus | `pill` tabs, `ActionMenu` |
| Setlist settings (play with, after each song, gap, count-in bars) | setlist page header, and "Count-in & gap" in Stage view | `ResponsivePanel` |
| A song's count-in and start | "Count-in and start…" in its entry menu | `ResponsiveDialog` |
| A song that stops | the next song is loaded paused, shown in the player, mini player and Stage view | — |

The transport row keeps its five practice buttons; previous/next song do not go there (seven 44 px buttons do not fit a
phone, and "next song" next to "+10 s" invites mis-taps on stage). The source chip is muted for Song settings and
accented otherwise; the mini player shows the source only when it is not Song settings. Closing the player sheet
shrinks it to the mini player and returns to the page it was opened from, instead of stopping playback.

Stage view: a full-screen view entered with Perform on a setlist: large type, next song, a touch lock,
screen wake lock, page-turner pedals (they send `PageDown`/`ArrowRight`, registered as commands), count-in, and
"Make available offline" for the whole setlist (stems cached by song and stem, not by presigned URL). It shows the
current song's count-in exactly ("1 bar of 4 at 120 BPM (2.0 s) · from 0:32"), a countdown and the count-in's beats while
a song waits to start, and for the next song how it follows ("Plays on after 2.0 s"), when ("Count-in in 3:12") and
whether it has loaded (Ready, Loading 45 %, or Not loaded with Retry).

## Playing
Up Next (`frontend/src/player/up-next.ts`) is kept in this browser. Opening a song makes it the current one, keeping
the rest. When a song ends, the next one plays (songs outside a setlist), or follows the transition after it: the
entry's own, else the setlist's; *stop* shows the next song and waits for Play. All songs share one AudioContext and the
silent keep-alive element keeps running between songs, so the next one can start by itself on iOS.

**The next song is loaded ahead.** Once the current song is in, the next item of Up Next is downloaded, decoded and
made ready to play (stretchers built for its speed and key, its beat grid worked out) in an engine of its own
(`store.ts`, `prepareStandby`), from the offline copy when there is one. A failed load is tried again after 2, 8 and
30 s, then only with Retry. Showing it is instant: pressing Next, a *stop* transition and a song ending all swap it in
without touching the network. Reordering Up Next or changing the settings source updates or replaces it. While both
songs play from the same set (Listening settings), every change to it reaches the loaded song too. Two songs
are decoded at once while this runs, which costs memory (roughly 85 MB per stem for four minutes at 44.1 kHz).

**Exact gaps.** When a song plays on into the next, the next one is scheduled on the audio clock while the current one
still plays: its count-in starts exactly `gap_s` after the current song's last sample, and the song after the count-in,
sample-accurately and also in a background tab, rather than when the page hears about the end. Seeking, pausing, a speed
change or a loop on the current song reschedules or cancels it; pausing during the gap cancels it. Songs outside a
setlist play on with no gap. A song that was not loaded in time still keeps the gap when it can, counted from the end.

**Count-in and start.** A setlist has a count-in of 0-8 bars (0 = none). Each entry may set its own bars, clicks a bar
and tempo (as heard, so the entry's speed does not change a set tempo); left unset, the clicks a bar and the tempo are
those of the bar the song starts in, heard at its speed. An entry can also start at one of its song's tempo markers
(`start_s`): the song is shown there, Previous returns there, and the count-in takes that bar's meter and tempo. The
count-in plays before a setlist song that starts by itself and before Play in Stage view, through the metronome's
sound, beat 1 of every bar accented.

## Offline
"Make available offline" on a setlist keeps every ready song's stems, peaks, analysis and details in Cache Storage
under `/offline/song/{id}/…`, and the setlist under `/offline/setlist/{id}.json`. The player plays kept songs from
there, online too. Without a network Up Next falls back to the kept details and setlist, a failed refresh of the
signed-in user keeps the app open, and with offline setlists the last user is remembered so the installed app can
open offline (forgotten on sign-out).
