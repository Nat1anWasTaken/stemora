-- Playing a setlist live (see docs/playback.md): the silence between songs that play on, and count-ins.
ALTER TABLE setlists
    -- Seconds of silence between a song's end and the next song's count-in (or first note) when it plays on.
    ADD COLUMN gap_s double precision NOT NULL DEFAULT 2 CHECK (gap_s >= 0 AND gap_s <= 60),
    -- Bars of count-in before each song starts; 0 = none.
    ADD COLUMN count_in_bars smallint NOT NULL DEFAULT 0 CHECK (count_in_bars BETWEEN 0 AND 8);

ALTER TABLE setlist_entries
    -- Count-in for this song: bars (NULL = the setlist's), clicks per bar (NULL = the song's meter where it starts)
    -- and tempo as heard (NULL = the song's tempo where it starts, at the entry's speed).
    ADD COLUMN count_in_bars smallint CHECK (count_in_bars BETWEEN 0 AND 8),
    ADD COLUMN count_in_beats smallint CHECK (count_in_beats BETWEEN 1 AND 32),
    ADD COLUMN count_in_bpm double precision CHECK (count_in_bpm BETWEEN 20 AND 400),
    -- Where the song starts, in song seconds (a tempo marker chosen in the app); 0 = the beginning.
    ADD COLUMN start_s double precision NOT NULL DEFAULT 0 CHECK (start_s >= 0);
