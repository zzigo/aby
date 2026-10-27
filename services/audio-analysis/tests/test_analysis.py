import json

import numpy as np

from aby_audio_analysis.analyze import analyze_file
from aby_audio_analysis.cli import main

from conftest import click_track, harmonic_tone, noise, sine


def band(document, key):
    return next(b for b in document["summary"]["tonalBalance"]["bands"] if b["key"] == key)


def test_tonal_balance_places_energy_in_the_right_band(tmp_audio):
    document = analyze_file(tmp_audio("sub", sine(40, 12, -12.0)))
    assert band(document, "sub")["relativeDb"] > -0.5
    assert band(document, "upperMid")["relativeDb"] < -40
    assert abs(band(document, "sub")["levelDbfs"] - (-12.0)) < 1.0
    assert document["summary"]["centroidHz"]["median"] < 120


def test_centroid_tracks_frequency(tmp_audio):
    document = analyze_file(tmp_audio("k1", sine(1000, 10, -12.0)))
    assert abs(document["summary"]["centroidHz"]["median"] - 1000) < 60


def test_harmonicity_separates_tone_from_noise(tmp_audio):
    tone = analyze_file(tmp_audio("tone", harmonic_tone(220, 10)))["summary"]["harmonicity"]["mean"]
    hiss = analyze_file(tmp_audio("hiss", noise(10)))["summary"]["harmonicity"]["mean"]
    assert tone > 0.8
    assert hiss < 0.65
    assert tone - hiss > 0.3


def test_click_track_tempo_and_onsets(tmp_audio):
    document = analyze_file(tmp_audio("clicks", click_track(120, 30)))
    rhythm = document["summary"]["rhythm"]
    assert abs(rhythm["bpm"] - 120) < 2 or abs(rhythm["bpm"] - 60) < 1 or abs(rhythm["bpm"] - 240) < 4
    assert 1.6 < rhythm["onsetRate"] < 2.4
    assert len(document["events"]["beats"]) > 20


def test_timbral_zones_find_the_changes(tmp_audio):
    signal = np.concatenate([noise(20, 0.15), harmonic_tone(330, 20), noise(20, 0.15, seed=4)])
    document = analyze_file(tmp_audio("zones", signal))
    boundaries = document["events"]["timbreBoundaries"]
    assert any(abs(b - 20) < 2 for b in boundaries)
    assert any(abs(b - 40) < 2 for b in boundaries)
    labels = [zone["label"] for zone in document["zones"]]
    assert labels[0] == labels[-1] != labels[1]


def test_rhythmic_change_peaks_at_tempo_change(tmp_audio):
    signal = np.concatenate([click_track(90, 30), click_track(150, 30)])
    document = analyze_file(tmp_audio("tempo-change", signal))
    series = np.array([np.nan if v is None else v for v in document["timeline"]["series"]["rhythmicNovelty"]])
    peak_time = np.nanargmax(series) * document["timeline"]["hopS"]
    assert abs(peak_time - 30) < 5


def test_cli_writes_strict_json(tmp_audio, tmp_path):
    output = tmp_path / "out" / "analysis.json"
    assert main([str(tmp_audio("cli", sine(440, 6, -6.0))), "--output", str(output), "--beats", "dp"]) == 0
    document = json.loads(output.read_text())
    assert document["schema"] == "aby.audio-analysis" and document["version"] == 1
    series = document["timeline"]["series"]
    assert len(series["centroidHz"]) == document["timeline"]["length"]
    assert set(series["bandsDbfs"]) == {"sub", "bass", "lowMid", "mid", "upperMid", "presence", "air"}
    assert len(document["waveform"]["max"]) == 2048
