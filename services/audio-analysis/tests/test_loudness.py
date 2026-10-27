from aby_audio_analysis.loudness import finish_loudness, parse_ebur128_log, start_loudness

from conftest import sine


def test_ebu_tech_3341_case_1(tmp_audio):
    # Stereo 1 kHz sine at -23 dBFS on both channels reads -23.0 LUFS (+-0.1 LU).
    path = tmp_audio("ebu", sine(997, 20, -23.0))
    result = finish_loudness(start_loudness(path, "ffmpeg", 3600))
    assert abs(result.integrated_lufs - (-23.0)) < 0.1
    assert abs(result.true_peak_dbtp - (-23.0)) < 0.2
    assert abs(result.plr_db) < 0.3
    assert result.lra_lu is not None and result.lra_lu < 1.0
    assert len(result.momentary) >= 190


def test_parse_handles_silence_and_inf():
    log = (
        "[Parsed_ebur128_0 @ 0x1] t: 0.1  TARGET:-23 LUFS    M:-120.7 S:-120.7     I: -70.0 LUFS  LRA:   0.0 LU  "
        "SPK:  -inf dBFS  FTPK:  -inf dBFS  TPK:  -inf dBFS\n"
        "Summary:\n\n  Integrated loudness:\n    I:         -70.0 LUFS\n\n  Loudness range:\n    LRA:         0.0 LU\n"
        "  True peak:\n    Peak:       -inf dBFS\n"
    )
    result = parse_ebur128_log(log)
    assert result.momentary == [(0.1, None)]
    assert result.integrated_lufs is None
    assert result.true_peak_dbtp is None
    assert result.plr_db is None
