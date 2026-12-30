#!/usr/bin/env python3
"""
updateaby / ingest-aby-movies.py
Scans ~/Movies/aby-incoming (or a path passed as $1), converts each movie to
Aby's canonical browser/mobile-ready MP4 (H.264 + multi-language AAC stereo +
VTT/mov_text subtitles + TMDB w780 poster) using Apple Silicon VideoToolbox
hardware acceleration when transcoding is needed, uploads to Wasabi
(wasabi:untref-licmusica/zzttuntref/aby/mov/<director>/<Year - Title>/),
archives 5.1+ originals to mov/spatial/, and cleans local incoming files.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import urllib.parse
import urllib.request

INCOMING_DEFAULT = os.path.expanduser("~/Movies/aby-incoming")
WASABI_ROOT = "wasabi:untref-licmusica/zzttuntref"
ABY_MOV = f"{WASABI_ROOT}/aby/mov"
SPATIAL_DEST = f"{WASABI_ROOT}/mov/spatial"
VIDEO_EXTS = {".mkv", ".mp4", ".avi", ".mov", ".m4v", ".vob", ".ts", ".webm"}
INCOMPLETE_EXTS = {".part", ".!qb", ".tmp", ".crdownload", ".aria2"}
TEXT_SUB_CODECS = {"subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text"}

# TMDB ISO 639-1 -> ISO 639-2/B+T codes for matching ffprobe stream language tags
ISO639_1_TO_2 = {
    "en": ("eng", "en"),
    "es": ("spa", "es"),
    "fr": ("fra", "fre", "fr"),
    "de": ("deu", "ger", "de"),
    "it": ("ita", "it"),
    "pt": ("por", "pt"),
    "ru": ("rus", "ru"),
    "ja": ("jpn", "ja"),
    "ko": ("kor", "ko"),
    "zh": ("zho", "chi", "zh"),
    "cn": ("zho", "chi", "zh"),
    "no": ("nor", "nob", "nno", "no"),
    "nb": ("nob", "nor", "nb", "no"),
    "nn": ("nno", "nor", "nn", "no"),
    "sv": ("swe", "sv"),
    "da": ("dan", "da"),
    "fi": ("fin", "fi"),
    "is": ("isl", "ice", "is"),
    "pl": ("pol", "pl"),
    "cs": ("ces", "cze", "cs"),
    "hu": ("hun", "hu"),
    "ro": ("ron", "rum", "ro"),
    "nl": ("nld", "dut", "nl"),
    "el": ("ell", "gre", "el"),
    "tr": ("tur", "tr"),
    "ar": ("ara", "ar"),
    "he": ("heb", "he"),
    "fa": ("fas", "per", "fa"),
    "hi": ("hin", "hi"),
    "th": ("tha", "th"),
    "vi": ("vie", "vi"),
    "uk": ("ukr", "uk"),
    "sr": ("srp", "sr"),
    "hr": ("hrv", "hr"),
    "ca": ("cat", "ca"),
    "eu": ("eus", "baq", "eu"),
}


def tmdb_lang_codes(iso1):
    code = (iso1 or "").strip().lower()
    if not code:
        return ()
    return ISO639_1_TO_2.get(code, (code,))


def canonical_iso639_2(tag):
    t = (tag or "und").strip().lower()
    if len(t) == 2 and t in ISO639_1_TO_2:
        return ISO639_1_TO_2[t][0]
    return t or "und"


def run(cmd, check=True, capture=False):
    print("+", " ".join(cmd), flush=True)
    return subprocess.run(cmd, check=check, text=True, capture_output=capture)


def load_tmdb_creds():
    token = os.environ.get("TMDB_READ_ACCESS_TOKEN", "").strip()
    key = os.environ.get("TMDB_API_KEY", "").strip()
    for env_path in [
        "/Users/zztt/projects/packages/aby/.env",
        os.path.expanduser("~/.env"),
    ]:
        if os.path.exists(env_path):
            for line in open(env_path, encoding="utf-8", errors="ignore"):
                line = line.strip()
                if not token and line.startswith("TMDB_READ_ACCESS_TOKEN="):
                    token = line.split("=", 1)[1].strip().strip('"').strip("'")
                elif not key and line.startswith("TMDB_API_KEY="):
                    key = line.split("=", 1)[1].strip().strip('"').strip("'")
    if not token and not key:
        try:
            out = subprocess.check_output(
                ["ssh", "hetzner", 'bash -lc "grep -E \'^TMDB_(READ_ACCESS_TOKEN|API_KEY)=\' /opt/apps/aby/.env"'],
                text=True,
                timeout=8,
            )
            for line in out.splitlines():
                if line.startswith("TMDB_READ_ACCESS_TOKEN="):
                    token = line.split("=", 1)[1].strip().strip('"').strip("'")
                elif line.startswith("TMDB_API_KEY="):
                    key = line.split("=", 1)[1].strip().strip('"').strip("'")
        except Exception:
            pass
    return token, key


def slugify_director(name):
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii").lower()
    parts = [p for p in re.split(r"[^a-z0-9]+", s) if p]
    return parts[-1] if parts else "unknown"


def clean_filename_guess(name):
    stem = re.sub(r"\.[^.]+$", "", name)
    ym = re.search(r"\b(19[1-9]\d|20[0-2]\d)\b", stem)
    year = int(ym.group(1)) if ym else None
    title = stem[: ym.start()] if ym else stem
    title = re.sub(r"[._\[\]()]+", " ", title)
    title = re.sub(r"\b(1080p|720p|2160p|4k|bdrip|bluray|webrip|web-dl|dvdrip|x264|x265|hevc|avc|aac|ac3|yts|mx|yify)\b.*", "", title, flags=re.I)
    title = re.sub(r"\s+", " ", title).strip(" -")
    return title or stem, year


def lookup_tmdb(title, year, token, key):
    if not token and not key:
        return None
    params = {"query": title, "include_adult": "false", "language": "en-US"}
    if year:
        params["primary_release_year"] = str(year)
    if not token and key:
        params["api_key"] = key
    headers = {"accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        url = "https://api.themoviedb.org/3/search/movie?" + urllib.parse.urlencode(params)
        data = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=10).read())
        results = data.get("results") or []
        if not results and year:
            params.pop("primary_release_year", None)
            url = "https://api.themoviedb.org/3/search/movie?" + urllib.parse.urlencode(params)
            data = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=10).read())
            results = data.get("results") or []
        if not results:
            return None
        mid = results[0]["id"]
        dp = {"append_to_response": "credits", "language": "en-US"}
        if not token and key:
            dp["api_key"] = key
        durl = f"https://api.themoviedb.org/3/movie/{mid}?" + urllib.parse.urlencode(dp)
        d = json.loads(urllib.request.urlopen(urllib.request.Request(durl, headers=headers), timeout=10).read())
        directors = [c["name"] for c in (d.get("credits", {}).get("crew") or []) if (c.get("job") or "").lower() == "director"]
        return {
            "title": d.get("title") or title,
            "year": int(d["release_date"][:4]) if d.get("release_date") else year,
            "director": directors[0] if directors else "",
            "director_slug": slugify_director(directors[0]) if directors else "cinema",
            "original_language": (d.get("original_language") or "").lower(),
            "poster_url": f"https://image.tmdb.org/t/p/w780{d['poster_path']}" if d.get("poster_path") else None,
        }
    except Exception:
        return None


def ffprobe_json(path):
    res = subprocess.check_output([
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration:stream=index,codec_type,codec_name,pix_fmt,channels,width,height,disposition:stream_tags=language,title",
        "-of", "json", path
    ], text=True)
    return json.loads(res)


def normalize_srt_utf8(srt_path):
    raw = open(srt_path, "rb").read()
    for enc in ("utf-8-sig", "utf-8", "cp1251", "latin-1"):
        try:
            txt = raw.decode(enc)
            open(srt_path, "w", encoding="utf-8").write(txt)
            return True
        except UnicodeDecodeError:
            continue
    return False


def lookup_tmdb_tv(title, year, token, key):
    if not token and not key:
        return None
    params = {"query": title, "include_adult": "false", "language": "en-US"}
    if year:
        params["first_air_date_year"] = str(year)
    if not token and key:
        params["api_key"] = key
    headers = {"accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        url = "https://api.themoviedb.org/3/search/tv?" + urllib.parse.urlencode(params)
        data = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=10).read())
        results = data.get("results") or []
        if not results and year:
            params.pop("first_air_date_year", None)
            url = "https://api.themoviedb.org/3/search/tv?" + urllib.parse.urlencode(params)
            data = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=10).read())
            results = data.get("results") or []
        if not results:
            return None
        tid = results[0]["id"]
        dp = {"language": "en-US"}
        if not token and key:
            dp["api_key"] = key
        durl = f"https://api.themoviedb.org/3/tv/{tid}?" + urllib.parse.urlencode(dp)
        d = json.loads(urllib.request.urlopen(urllib.request.Request(durl, headers=headers), timeout=10).read())
        creators = [c["name"] for c in (d.get("created_by") or []) if c.get("name")]
        show_name = d.get("name") or title
        return {
            "title": show_name,
            "year": int(d["first_air_date"][:4]) if d.get("first_air_date") else year,
            "director": creators[0] if creators else "",
            "director_slug": slugify_director(show_name),
            "original_language": (d.get("original_language") or "").lower(),
            "poster_url": f"https://image.tmdb.org/t/p/w780{d['poster_path']}" if d.get("poster_path") else None,
        }
    except Exception:
        return None


def detect_srt_lang(path):
    low = path.lower()
    checks = [
        ("eng", ("english", ".en.", ".eng.", "_en.", "_eng.")),
        ("spa", ("spanish", "español", "espanol", "latino", ".es.", ".spa.")),
        ("nor", ("norwegian", "norsk", "bokmal", "bokmål", ".no.", ".nor.", ".nb.")),
        ("ita", ("italian", "italiano", ".it.", ".ita.")),
        ("ger", ("german", "deutsch", ".de.", ".ger.", ".deu.")),
        ("fra", ("french", "français", "francais", ".fr.", ".fra.", ".fre.")),
        ("rus", ("russian", "рус", ".ru.", ".rus.")),
        ("por", ("portuguese", "português", "portugues", ".pt.", ".por.")),
    ]
    for code, needles in checks:
        if any(n in low for n in needles):
            return code
    return "eng"


def episode_tag(name):
    m = re.search(r"(S\d{1,2}E\d{1,2})", name, flags=re.I)
    if m:
        return m.group(1).upper()
    m2 = re.search(r"\b(\d{1,2})x(\d{2})\b", name, flags=re.I)
    if m2:
        return f"S{int(m2.group(1)):02d}E{int(m2.group(2)):02d}"
    return None


def find_incoming_movies(root):
    if not os.path.exists(root):
        return []
    found = []
    for entry in sorted(os.listdir(root)):
        if entry.startswith("."):
            continue
        full = os.path.join(root, entry)
        if os.path.isfile(full):
            ext = os.path.splitext(entry)[1].lower()
            if ext in VIDEO_EXTS and os.path.getsize(full) > 50_000_000:
                ep = episode_tag(entry)
                found.append({"video": full, "container_dir": None, "srts": [], "episode": ep, "series_dir": None})
        elif os.path.isdir(full):
            has_incomplete = False
            vids = []
            srts = []
            for r, ds, fs in os.walk(full):
                for f in fs:
                    if f.startswith("."):
                        continue
                    fp = os.path.join(r, f)
                    ext = os.path.splitext(f)[1].lower()
                    if ext in INCOMPLETE_EXTS:
                        has_incomplete = True
                    elif ext in VIDEO_EXTS and os.path.getsize(fp) > 50_000_000 and "sample" not in f.lower():
                        vids.append((os.path.getsize(fp), fp))
                    elif ext == ".srt" and os.path.getsize(fp) > 100:
                        srts.append(fp)
            if not vids:
                if has_incomplete:
                    print(f"Skipping '{entry}' (still downloading — incomplete .part/.!qb file found)", flush=True)
                continue
            ep_vids = [(episode_tag(os.path.basename(vp)), vp) for _, vp in vids if episode_tag(os.path.basename(vp))]
            if len(ep_vids) >= 2:
                # TV Series season folder: ingest each completed episode (even if another episode still has .part)
                if has_incomplete:
                    print(f"Note: '{entry}' has incomplete .part file(s) — ingesting {len(ep_vids)} completed episode(s) and keeping folder.", flush=True)
                ep_vids.sort(key=lambda x: x[0])
                for idx, (ep, vp) in enumerate(ep_vids):
                    ep_srts = [s for s in sorted(srts) if episode_tag(os.path.basename(s)) == ep]
                    found.append({
                        "video": vp,
                        "container_dir": (full if (idx == len(ep_vids) - 1 and not has_incomplete) else None),
                        "srts": ep_srts,
                        "episode": ep,
                        "series_dir": entry,
                    })
            else:
                if has_incomplete:
                    print(f"Skipping '{entry}' (still downloading — incomplete .part/.!qb file found)", flush=True)
                    continue
                vids.sort(reverse=True)
                found.append({"video": vids[0][1], "container_dir": full, "srts": sorted(srts), "episode": None, "series_dir": None})
    return found


def sanitize_filename(name):
    return re.sub(r'[\\/:*?"<>|]+', "", name).strip()


def process_movie(item, token, key, dry_run=False, keep_local=False, swap_audio=False):
    video_path = item["video"]
    ep = item.get("episode")
    if ep:
        raw_show = item.get("series_dir") or os.path.basename(video_path)
        raw_show = re.sub(r"[-–—]?\s*(season\s*\d+|s\d+e\d+|\d+x\d+).*$", "", raw_show, flags=re.I)
        guess_title, guess_year = clean_filename_guess(raw_show)
        meta = lookup_tmdb_tv(guess_title, guess_year, token, key) or {
            "title": guess_title,
            "year": guess_year,
            "director": "",
            "director_slug": slugify_director(guess_title),
            "original_language": "",
            "poster_url": None,
        }
        safe_title = sanitize_filename(f"{meta['title']} {ep}")
    else:
        guess_title, guess_year = clean_filename_guess(os.path.basename(video_path))
        meta = lookup_tmdb(guess_title, guess_year, token, key) or {
            "title": guess_title,
            "year": guess_year,
            "director": "",
            "director_slug": "cinema",
            "original_language": "",
            "poster_url": None,
        }
        safe_title = sanitize_filename(meta["title"])
    folder_label = f"{meta['year']} - {safe_title}" if meta["year"] else safe_title
    dest_rel = f"{meta['director_slug']}/{folder_label}"
    dest_remote = f"{ABY_MOV}/{dest_rel}"

    info = ffprobe_json(video_path)
    src_dur = float(info.get("format", {}).get("duration") or 0)
    streams = info.get("streams", [])
    vid = next((s for s in streams if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic") and s.get("codec_name") != "mjpeg"), None)
    audios = [s for s in streams if s.get("codec_type") == "audio"]
    emb_subs = [s for s in streams if s.get("codec_type") == "subtitle" and (s.get("codec_name") or "").lower() in TEXT_SUB_CODECS]
    max_ch = max((int(a.get("channels") or 0) for a in audios), default=2)
    can_copy_video = bool(vid and vid.get("codec_name") == "h264" and vid.get("pix_fmt") == "yuv420p")

    print(f"\n==> {safe_title} ({meta['year'] or '?'}) — {meta['director'] or meta['director_slug']}")
    print(f"    Source : {video_path}")
    print(f"    Target : aby/mov/{dest_rel}/{safe_title}.mp4")
    print(f"    Video  : {vid.get('codec_name') if vid else '?'} ({'lossless copy' if can_copy_video else 'Apple Silicon h264_videotoolbox'})")
    print(f"    OrigLn : {meta.get('original_language') or 'unknown'} (rule: #0 original -> #1 eng -> #2+ others)")
    print(f"    Audio  : {len(audios)} tracks (max {max_ch}ch -> {'archive spatial' if max_ch > 2 else 'delete source'})")
    print(f"    Subs   : {len(emb_subs)} embedded + {len(item['srts'])} external .srt")
    if dry_run:
        return

    work = tempfile.mkdtemp(prefix="updateaby-")
    out_dir = os.path.join(work, "out")
    os.makedirs(out_dir, exist_ok=True)
    try:
        out_mp4 = os.path.join(out_dir, f"{safe_title}.mp4")

        def lang_of(s):
            return ((s.get("tags") or {}).get("language") or "und").lower()

        def title_of(s):
            return ((s.get("tags") or {}).get("title") or "").lower()

        # Permanent audio track ordering rule:
        #   #0 = Original language of the film (from TMDB original_language)
        #   #1 = English (eng)
        #   #2+ = All remaining languages (dubs, commentary last)
        orig_codes = set(tmdb_lang_codes(meta.get("original_language")))
        eng_codes = {"eng", "en"}

        def audio_priority(a):
            l = lang_of(a)
            t = title_of(a)
            is_commentary = any(w in t for w in ("commentary", "коммент", "kommentar", "comentario"))
            is_dub = any(w in t for w in ("dub", "дубляж", "озвуч", "doblaje", "voiceover"))
            if is_commentary:
                rank = 9
            elif orig_codes and l in orig_codes and not is_dub:
                rank = 0
            elif l in eng_codes and not is_dub:
                rank = 1
            elif orig_codes and l in orig_codes:
                rank = 2
            elif l in eng_codes:
                rank = 3
            elif l == "und":
                rank = 5
            else:
                rank = 4
            return (rank, a["index"])

        ordered_audio = sorted(audios, key=audio_priority)
        if swap_audio and len(ordered_audio) >= 2:
            ordered_audio[0], ordered_audio[1] = ordered_audio[1], ordered_audio[0]
        if len(audios) >= 2 and all(lang_of(a) == "und" for a in audios):
            print("    ⚠ Warning: multiple untagged ('und') audio tracks; verify track #0 is original (re-run with --swap-audio if needed).")

        selected_audio = []
        seen_langs = set()
        for a in ordered_audio:
            l = canonical_iso639_2(lang_of(a))
            if l != "und" and l in seen_langs and len(ordered_audio) > 2:
                continue
            seen_langs.add(l)
            selected_audio.append(a)

        ext_srts = []
        for idx, s in enumerate(item["srts"]):
            cp = os.path.join(work, f"{idx}_{os.path.basename(s)}")
            shutil.copy2(s, cp)
            normalize_srt_utf8(cp)
            ext_srts.append((cp, detect_srt_lang(s)))

        cmd = ["ffmpeg", "-loglevel", "warning", "-y", "-fflags", "+genpts", "-i", video_path]
        for cp, _ in ext_srts:
            cmd += ["-i", cp]
        cmd += ["-map", f"0:{vid['index']}"]
        for a in selected_audio:
            cmd += ["-map", f"0:{a['index']}"]
        for s in emb_subs:
            cmd += ["-map", f"0:{s['index']}"]
        for idx in range(len(ext_srts)):
            cmd += ["-map", f"{idx + 1}:0"]

        if can_copy_video:
            cmd += ["-c:v", "copy"]
        else:
            cmd += ["-c:v", "h264_videotoolbox", "-q:v", "65", "-pix_fmt", "yuv420p"]

        cmd += ["-c:a", "aac", "-ac", "2", "-b:a", "192k"]
        if emb_subs or ext_srts:
            cmd += ["-c:s", "mov_text"]

        for idx, a in enumerate(selected_audio):
            l = canonical_iso639_2(lang_of(a))
            if l == "und" and idx == 0 and meta.get("original_language"):
                l = canonical_iso639_2(meta["original_language"])
            cmd += [f"-metadata:s:a:{idx}", f"language={l}", f"-disposition:a:{idx}", "default" if idx == 0 else "0"]

        sub_idx = 0
        used_vtts = set()
        for s in emb_subs:
            l = lang_of(s)
            cmd += [f"-metadata:s:s:{sub_idx}", f"language={l}", f"-disposition:s:{sub_idx}", "0"]
            vtt_name = f"{safe_title}.{l}.vtt" if f"{safe_title}.{l}.vtt" not in used_vtts else f"{safe_title}.{l}.{sub_idx + 1}.vtt"
            vtt_path = os.path.join(out_dir, vtt_name)
            r = run(["ffmpeg", "-loglevel", "warning", "-y", "-i", video_path, "-map", f"0:{s['index']}", "-c:s", "webvtt", vtt_path], check=False)
            if r.returncode == 0 and os.path.exists(vtt_path) and os.path.getsize(vtt_path) > 30:
                used_vtts.add(vtt_name)
            sub_idx += 1

        for cp, l in ext_srts:
            cmd += [f"-metadata:s:s:{sub_idx}", f"language={l}", f"-disposition:s:{sub_idx}", "0"]
            vtt_name = f"{safe_title}.{l}.vtt" if f"{safe_title}.{l}.vtt" not in used_vtts else f"{safe_title}.{l}.{sub_idx + 1}.vtt"
            vtt_path = os.path.join(out_dir, vtt_name)
            r = run(["ffmpeg", "-loglevel", "warning", "-y", "-i", cp, "-c:s", "webvtt", vtt_path], check=False)
            if r.returncode == 0 and os.path.exists(vtt_path) and os.path.getsize(vtt_path) > 30:
                used_vtts.add(vtt_name)
            sub_idx += 1

        cmd += [
            "-metadata", f"title={safe_title}",
            "-metadata", f"date={meta['year'] or ''}",
            "-metadata", f"artist={meta['director']}",
            "-movflags", "+faststart",
            out_mp4,
        ]
        run(cmd)

        out_info = ffprobe_json(out_mp4)
        out_dur = float(out_info.get("format", {}).get("duration") or 0)
        out_sz = os.path.getsize(out_mp4)
        if out_sz < 50_000_000 or (src_dur > 60 and abs(out_dur - src_dur) > 20):
            raise RuntimeError(f"Output verification failed (src={src_dur:.1f}s out={out_dur:.1f}s sz={out_sz})")

        # Poster from TMDB (w780) or fallback frame
        poster_path = os.path.join(out_dir, "poster.jpg")
        if meta.get("poster_url"):
            try:
                urllib.request.urlretrieve(meta["poster_url"], poster_path)
            except Exception:
                pass
        if not os.path.exists(poster_path) or os.path.getsize(poster_path) < 2000:
            ss = str(int(out_dur * 0.15)) if out_dur > 60 else "30"
            run(["ffmpeg", "-loglevel", "warning", "-y", "-ss", ss, "-i", out_mp4, "-frames:v", "1", "-update", "1", "-q:v", "3", poster_path], check=False)

        # Upload canonical MP4 + VTT + poster to Wasabi
        run(["rclone", "copy", out_dir, dest_remote, "--s3-no-check-bucket", "--progress"])
        chk = json.loads(run(["rclone", "lsjson", f"{dest_remote}/{safe_title}.mp4"], capture=True).stdout)
        if not chk or chk[0].get("Size", 0) != out_sz:
            raise RuntimeError("Wasabi upload size verification failed")

        # Rule 4: archive 5.1+ original to mov/spatial/
        if max_ch > 2:
            print(f"    Archiving {max_ch}ch original to mov/spatial/ ...", flush=True)
            run(["rclone", "copyto", video_path, f"{SPATIAL_DEST}/{os.path.basename(video_path)}", "--s3-no-check-bucket", "--progress"])

        # Clean local incoming file/folder
        if not keep_local:
            if item["container_dir"]:
                shutil.rmtree(item["container_dir"])
            else:
                os.remove(video_path)

        print(f"    ✓ Live in aby.zztt.org/view -> aby/mov/{dest_rel}/{safe_title}.mp4 ({out_sz/1e6:.1f} MB)", flush=True)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser(description="Convert local incoming movies and upload to Aby on Wasabi")
    parser.add_argument("folder", nargs="?", default=INCOMING_DEFAULT, help="Incoming folder (default: ~/Movies/aby-incoming)")
    parser.add_argument("--dry-run", action="store_true", help="Inspect movies without converting or uploading")
    parser.add_argument("--keep-local", action="store_true", help="Keep local source after upload")
    parser.add_argument("--swap-audio", action="store_true", help="Swap first two audio tracks (useful for untagged RuTracker AVIs)")
    args = parser.parse_args()

    os.makedirs(args.folder, exist_ok=True)
    movies = find_incoming_movies(args.folder)
    if not movies:
        print(f"No completed movies found in {args.folder}")
        print("Tip: Save torrent downloads into ~/Movies/aby-incoming and run `updateaby`.")
        return

    token, key = load_tmdb_creds()
    print(f"Found {len(movies)} movie(s) in {args.folder}")
    for m in movies:
        process_movie(m, token, key, dry_run=args.dry_run, keep_local=args.keep_local, swap_audio=args.swap_audio)
    print("\nAll done! Refresh https://aby.zztt.org/view.")


if __name__ == "__main__":
    main()
