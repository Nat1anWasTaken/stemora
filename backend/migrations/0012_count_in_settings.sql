-- The count-in moves into playback settings sets (docs/playback.md): a song's own, a setlist entry's and the listening
-- set each hold one, and the player's settings source picks which is heard. A setlist entry's count-in (its own bars,
-- else the setlist's) goes into the entry's set; an entry without a set gets a copy of its song's, as it would when
-- added now. Sets are normalised when read, so the partial sets written here read back complete.
UPDATE setlist_entries e
SET settings = jsonb_set(
        COALESCE(e.settings, s.settings, '{}'::jsonb),
        '{count_in}',
        jsonb_build_object(
            'bars', COALESCE(e.count_in_bars, l.count_in_bars),
            'beats', e.count_in_beats,
            'bpm', e.count_in_bpm
        )
    )
FROM setlists l, songs s
WHERE l.id = e.setlist_id
  AND s.id = e.song_id
  AND (COALESCE(e.count_in_bars, l.count_in_bars) > 0 OR e.count_in_beats IS NOT NULL OR e.count_in_bpm IS NOT NULL);

ALTER TABLE setlist_entries
    DROP COLUMN count_in_bars,
    DROP COLUMN count_in_beats,
    DROP COLUMN count_in_bpm;

ALTER TABLE setlists DROP COLUMN count_in_bars;
