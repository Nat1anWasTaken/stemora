//! Playback settings sets (docs/playback.md): the mixer, speed, key, which stems follow the key, the metronome click,
//! its sound and the count-in. The client sends a whole set; the server keeps only well-formed values, filling the rest with
//! defaults, so a set read back is always complete.

use serde_json::{Map, Value, json};

use crate::routes::songs::STEM_NAMES;

pub const MIN_SPEED: f64 = 0.5;
pub const MAX_SPEED: f64 = 1.5;
pub const MAX_SEMITONES: i64 = 12;
/// Stems that follow a key change unless the set says otherwise: drums are unpitched.
const DEFAULT_TRANSPOSED: [&str; 3] = ["vocals", "bass", "other"];
const DEFAULT_CLICK_SOUND: &str = "classic";
pub const MAX_COUNT_IN_BARS: i64 = 8;
const MAX_COUNT_IN_BEATS: i64 = 32;
const COUNT_IN_BPM: (f64, f64) = (20.0, 400.0);

/// The stems named in `v` (a JSON array), once each, in STEM_NAMES order; `fallback` when `v` is not an array.
fn stems(v: Option<&Value>, fallback: &[&str]) -> Value {
    match v.and_then(Value::as_array) {
        Some(a) => STEM_NAMES
            .iter()
            .filter(|n| a.iter().any(|x| x.as_str() == Some(n)))
            .map(|n| json!(n))
            .collect(),
        None => fallback.iter().map(|n| json!(n)).collect(),
    }
}

fn click_sound_ok(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

/// The count-in: bars (0 = none), clicks a bar and tempo as heard (null = the song's where it starts). Out-of-range
/// bars are clamped; clicks a bar or a tempo out of range fall back to the song's.
fn count_in(v: Option<&Value>) -> Value {
    let bars = v
        .and_then(|c| c.get("bars"))
        .and_then(Value::as_f64)
        .filter(|x| x.is_finite())
        .map_or(0, |x| (x.round() as i64).clamp(0, MAX_COUNT_IN_BARS));
    let beats = v
        .and_then(|c| c.get("beats"))
        .and_then(Value::as_f64)
        .filter(|x| x.is_finite())
        .map(|x| x.round() as i64)
        .filter(|x| (1..=MAX_COUNT_IN_BEATS).contains(x));
    let bpm = v
        .and_then(|c| c.get("bpm"))
        .and_then(Value::as_f64)
        .filter(|x| x.is_finite() && (COUNT_IN_BPM.0..=COUNT_IN_BPM.1).contains(x))
        .map(|x| (x * 100.0).round() / 100.0);
    json!({"bars": bars, "beats": beats, "bpm": bpm})
}

/// A set with only its count-in's bars changed (the clicks a bar and tempo kept), normalised.
pub fn with_count_in_bars(v: &Value, bars: i64) -> Value {
    let mut s = normalize(v);
    s["count_in"]["bars"] = json!(bars.clamp(0, MAX_COUNT_IN_BARS));
    s
}

/// A complete, normalised settings set from untrusted JSON.
pub fn normalize(v: &Value) -> Value {
    let mixer = v.get("mixer");
    let mut volumes = Map::new();
    for n in STEM_NAMES {
        let vol = mixer
            .and_then(|m| m.get("volumes"))
            .and_then(|vs| vs.get(n))
            .and_then(Value::as_f64)
            .filter(|x| x.is_finite())
            .map_or(1.0, |x| (x.clamp(0.0, 1.0) * 1000.0).round() / 1000.0);
        volumes.insert(n.into(), json!(vol));
    }
    let speed = v
        .get("speed")
        .and_then(Value::as_f64)
        .filter(|x| x.is_finite())
        .map_or(1.0, |x| {
            (x.clamp(MIN_SPEED, MAX_SPEED) * 1000.0).round() / 1000.0
        });
    let semitones = v
        .get("semitones")
        .and_then(Value::as_f64)
        .filter(|x| x.is_finite())
        .map_or(0, |x| {
            (x.round() as i64).clamp(-MAX_SEMITONES, MAX_SEMITONES)
        });
    let flag = |k: &str, d: bool| v.get(k).and_then(Value::as_bool).unwrap_or(d);
    let click_sound = v
        .get("click_sound")
        .and_then(Value::as_str)
        .filter(|s| click_sound_ok(s))
        .unwrap_or(DEFAULT_CLICK_SOUND);
    json!({
        "mixer": {
            "volumes": volumes,
            "muted": stems(mixer.and_then(|m| m.get("muted")), &[]),
            "soloed": stems(mixer.and_then(|m| m.get("soloed")), &[]),
        },
        "speed": speed,
        "semitones": semitones,
        "key_enabled": flag("key_enabled", true),
        "transposed": stems(v.get("transposed"), &DEFAULT_TRANSPOSED),
        "metronome": flag("metronome", false),
        "click_sound": click_sound,
        "count_in": count_in(v.get("count_in")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fills_defaults() {
        let s = normalize(&json!({}));
        assert_eq!(s["speed"], json!(1.0));
        assert_eq!(s["semitones"], json!(0));
        assert_eq!(s["key_enabled"], json!(true));
        assert_eq!(s["transposed"], json!(["vocals", "bass", "other"]));
        assert_eq!(s["mixer"]["volumes"]["drums"], json!(1.0));
        assert_eq!(s["mixer"]["muted"], json!([]));
        assert_eq!(s["click_sound"], json!("classic"));
        assert_eq!(
            s["count_in"],
            json!({"bars": 0, "beats": null, "bpm": null})
        );
    }

    #[test]
    fn count_in() {
        let s = normalize(&json!({"count_in": {"bars": 2, "beats": 3, "bpm": 96.504}}));
        assert_eq!(s["count_in"], json!({"bars": 2, "beats": 3, "bpm": 96.5}));
        let s = normalize(&json!({"count_in": {"bars": 12, "beats": 0, "bpm": 900}}));
        assert_eq!(
            s["count_in"],
            json!({"bars": 8, "beats": null, "bpm": null})
        );
        let s = with_count_in_bars(
            &json!({"speed": 0.8, "count_in": {"bars": 1, "beats": 6}}),
            4,
        );
        assert_eq!(s["count_in"], json!({"bars": 4, "beats": 6, "bpm": null}));
        assert_eq!(s["speed"], json!(0.8));
    }

    #[test]
    fn clamps_and_filters() {
        let s = normalize(&json!({
            "mixer": {"volumes": {"vocals": 3, "bass": -1, "other": "x"}, "muted": ["bass", "nope", "bass", "vocals"]},
            "speed": 9, "semitones": -30.4, "transposed": [], "metronome": true, "click_sound": "../etc",
        }));
        assert_eq!(s["mixer"]["volumes"]["vocals"], json!(1.0));
        assert_eq!(s["mixer"]["volumes"]["bass"], json!(0.0));
        assert_eq!(s["mixer"]["volumes"]["other"], json!(1.0));
        assert_eq!(s["mixer"]["muted"], json!(["vocals", "bass"]));
        assert_eq!(s["speed"], json!(1.5));
        assert_eq!(s["semitones"], json!(-12));
        assert_eq!(s["transposed"], json!([]));
        assert_eq!(s["metronome"], json!(true));
        assert_eq!(s["click_sound"], json!("classic"));
    }
}
