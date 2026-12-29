#!/usr/bin/env python3
"""transcode_movies.py [--src DIR] [--out DIR] [--jobs N] [--crf N] [--preset NAME] [--only a,b] [--verify]

Transcodes all AV1 MP4 movies in web/assets/movie/*.mp4 to hardware-decodable
1080p H.264 MP4s (High@L4.1, yuv420p, +faststart) with copied AAC audio where
present (titlebg1..titlebg4 have no audio stream).

Writes incrementally using .manifest.json (keyed by filename, storing source
AV1 SHA-256 and encoder profile version) and atomic .tmp.mp4 -> rename writes.
Never commit transcoded .mp4 files to git.
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SRC = os.path.normpath(os.path.join(HERE, "../../web/assets/movie"))
DEFAULT_OUT = os.path.normpath(os.path.join(HERE, "../ios/build/movie-h264"))
PROFILE_VERSION = "h264-high-l41-yuv420p-v1"
BLOCK = 1 << 20
MANIFEST_NAME = ".manifest.json"
DURATION_TOLERANCE_SEC = 0.3


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(BLOCK)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def probe_streams(path):
    cmd = [
        "ffprobe", "-v", "error",
        "-show_entries", "stream=codec_type,codec_name,pix_fmt,width,height:format=duration",
        "-of", "json",
        path,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"ffprobe failed for {path}: {res.stderr.strip()}")
    data = json.loads(res.stdout)
    video = None
    audio = None
    for s in data.get("streams", []):
        if s.get("codec_type") == "video" and video is None:
            video = s
        elif s.get("codec_type") == "audio" and audio is None:
            audio = s
    dur_raw = data.get("format", {}).get("duration")
    duration = float(dur_raw) if dur_raw is not None else None
    return video, audio, duration


def verify_pair(src_path, out_path):
    name = os.path.basename(src_path)
    errors = []
    if not os.path.isfile(out_path):
        return [f"{name}: output missing"]
    src_v, src_a, src_dur = probe_streams(src_path)
    out_v, out_a, out_dur = probe_streams(out_path)
    if not out_v:
        return [f"{name}: missing video stream"]
    if out_v.get("codec_name") != "h264":
        errors.append(f"{name}: codec_name={out_v.get('codec_name')}, expected h264")
    if out_v.get("pix_fmt") != "yuv420p":
        errors.append(f"{name}: pix_fmt={out_v.get('pix_fmt')}, expected yuv420p")
    w, h = out_v.get("width"), out_v.get("height")
    if (w, h) != (1920, 1080):
        errors.append(f"{name}: dimensions={w}x{h}, expected 1920x1080")
    src_has_audio = src_a is not None
    out_has_audio = out_a is not None
    if src_has_audio != out_has_audio:
        errors.append(f"{name}: audio presence mismatch (source={src_has_audio}, out={out_has_audio})")
    elif out_has_audio and out_a.get("codec_name") != "aac":
        errors.append(f"{name}: audio codec_name={out_a.get('codec_name')}, expected aac")
    if src_dur is not None and out_dur is not None:
        if abs(src_dur - out_dur) > DURATION_TOLERANCE_SEC:
            errors.append(f"{name}: duration mismatch (source={src_dur:.3f}s, out={out_dur:.3f}s)")
    elif src_dur != out_dur:
        errors.append(f"{name}: missing duration metadata (source={src_dur}, out={out_dur})")
    return errors


def load_manifest(out_dir):
    path = os.path.join(out_dir, MANIFEST_NAME)
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_manifest(out_dir, manifest):
    path = os.path.join(out_dir, MANIFEST_NAME)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, sort_keys=True)
    os.replace(tmp, path)


def transcode_one(task):
    name, src_path, out_path, crf, preset, prev_entry = task
    src_sha = sha256_file(src_path)
    if (
        prev_entry
        and prev_entry.get("srcSha256") == src_sha
        and prev_entry.get("profileVersion") == PROFILE_VERSION
        and prev_entry.get("crf") == crf
        and prev_entry.get("preset") == preset
        and os.path.isfile(out_path)
        and os.path.getsize(out_path) > 0
        and (prev_entry.get("outSize") is None or prev_entry.get("outSize") == os.path.getsize(out_path))
    ):
        return name, True, prev_entry, None

    tmp_path = out_path[:-4] + ".tmp.mp4" if out_path.endswith(".mp4") else out_path + ".tmp.mp4"
    if os.path.exists(tmp_path):
        os.remove(tmp_path)

    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", src_path,
        "-threads", "2",
        "-c:v", "libx264",
        "-profile:v", "high",
        "-level:v", "4.1",
        "-pix_fmt", "yuv420p",
        "-preset", preset,
        "-crf", str(crf),
        "-fps_mode", "passthrough",
        "-map", "0:v:0",
        "-map", "0:a?",
        "-c:a", "copy",
        "-movflags", "+faststart",
        tmp_path,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        return name, False, None, f"ffmpeg failed for {name}: {res.stderr.strip()}"

    os.replace(tmp_path, out_path)
    entry = {
        "srcSha256": src_sha,
        "profileVersion": PROFILE_VERSION,
        "crf": crf,
        "preset": preset,
        "outSize": os.path.getsize(out_path),
    }
    return name, False, entry, None


def list_movies(src_dir, only):
    files = sorted(f for f in os.listdir(src_dir) if f.endswith(".mp4") and not f.startswith("."))
    if only:
        wanted = {x.strip() for x in only.split(",") if x.strip()}
        missing = sorted(wanted - set(files))
        if missing:
            raise SystemExit(f"requested movie(s) not found in {src_dir}: {', '.join(missing)}")
        files = [f for f in files if f in wanted]
    return files


def main():
    default_jobs = max(1, (os.cpu_count() or 2) // 2)
    ap = argparse.ArgumentParser(description="Transcode AV1 movies to 1080p H.264 for iOS/iPadOS hardware decoding")
    ap.add_argument("--src", default=DEFAULT_SRC, help="source directory containing AV1 *.mp4 movies")
    ap.add_argument("--out", default=DEFAULT_OUT, help="output directory for H.264 *.mp4 movies")
    ap.add_argument("--jobs", type=int, default=default_jobs, help=f"parallel ffmpeg workers (default {default_jobs})")
    ap.add_argument("--crf", type=int, default=21, help="libx264 CRF quality (default 21)")
    ap.add_argument("--preset", default="medium", help="libx264 preset (default medium)")
    ap.add_argument("--only", default="", help="comma-separated list of movie filenames to transcode/verify")
    ap.add_argument("--verify", action="store_true", help="verify output streams with ffprobe")
    args = ap.parse_args()

    if not os.path.isdir(args.src):
        raise SystemExit(f"source directory not found: {args.src}")
    os.makedirs(args.out, exist_ok=True)
    jobs = max(1, args.jobs)
    movies = list_movies(args.src, args.only)
    if not movies:
        raise SystemExit(f"no .mp4 movies found in {args.src}")

    manifest = load_manifest(args.out)
    tasks = [
        (name, os.path.join(args.src, name), os.path.join(args.out, name), args.crf, args.preset, manifest.get(name))
        for name in movies
    ]

    print(f"transcoding {len(movies)} movie(s) -> {args.out} (jobs={jobs}, crf={args.crf}, preset={args.preset}, profile={PROFILE_VERSION})")
    skipped = 0
    encoded = 0
    failures = []

    with concurrent.futures.ThreadPoolExecutor(max_workers=jobs) as pool:
        future_map = {pool.submit(transcode_one, t): t[0] for t in tasks}
        for fut in concurrent.futures.as_completed(future_map):
            name, was_skipped, entry, err = fut.result()
            if err:
                failures.append(err)
                print(f"[fail] {err}", file=sys.stderr)
                continue
            manifest[name] = entry
            if was_skipped:
                skipped += 1
                print(f"[skip] {name} (cached)")
            else:
                encoded += 1
                print(f"[done] {name} ({entry['outSize'] / 1_048_576:.2f} MiB)")

    save_manifest(args.out, manifest)
    print(f"summary: {encoded} encoded, {skipped} skipped, {len(failures)} failed")
    if failures:
        sys.exit(1)

    if args.verify:
        verify_errors = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=jobs) as pool:
            futs = [pool.submit(verify_pair, os.path.join(args.src, name), os.path.join(args.out, name)) for name in movies]
            for fut in concurrent.futures.as_completed(futs):
                errs = fut.result()
                for e in errs:
                    verify_errors.append(e)
                    print(f"[verify FAIL] {e}", file=sys.stderr)
        if verify_errors:
            sys.exit(1)
        print(f"verify: all {len(movies)} movie(s) passed ffprobe checks")


if __name__ == "__main__":
    main()
