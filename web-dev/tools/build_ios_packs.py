#!/usr/bin/env python3
"""build_ios_packs.py [--out DIR] [--part-mib N] [--movie-h264 DIR] [--verify]: web/assets as the parts the iOS app downloads. Standard library only.

The iOS app (web-dev/ios) does not carry the game's files: at 2.7 GB they are over what a release can hold in one file,
and a sideloaded app is installed again every week. It fetches them once, as parts of about 96 MiB:

  index.json            { format, id, totalBytes, fileCount, parts: [...], variants?: { h264: { replaces, totalBytes, fileCount, parts: [...] } } }
  assets-<hash>.part    the files of that part, one after another, in the order index.json lists them

A file's place in its part is the sum of the sizes before it; no file is split across parts. Nothing is compressed (the
files are AVIF, WebP, Opus and AV1/H.264 already). A part is named after its own SHA-256, so a part that comes out the same as
last time keeps its name and is neither uploaded nor downloaded again; each folder of web/assets starts a new part, so
a change in one folder leaves the other folders' parts as they were. `id` is the hash of the parts' hashes.

Base `parts` remain backward compatible with older IPAs (containing common parts + AV1 `movie/` parts). When
`--movie-h264 DIR` is supplied, matching `movie-h264/<name>.mp4` files are packed into variant parts and listed under
`variants.h264` so devices without hardware AV1 decode fetch H.264 instead.

As in upstream's Android and desktop apps, the loose voices and sound effects (assets/voice, assets/se) are left out where the
sound packs (assets/pack) carry them. Writes to web-dev/ios/build/packs unless --out says otherwise; --verify reads the
parts back and checks every size and hash.
"""
import argparse
import hashlib
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.normpath(os.path.join(HERE, "../../web/assets"))
OUT = os.path.normpath(os.path.join(HERE, "../ios/build/packs"))
# What the game reads first comes first, so a download that is watched shows the small parts going by quickly.
ORDER = ["", "scripts", "sys", "fonts", "ui", "pack", "bgm", "img", "movie"]
BLOCK = 1 << 20


def groups(assets):
    """The files of web/assets by top folder ("" for the files at its top): [(folder, [(path, size)])], paths with "/"."""
    by = {}
    skip = {"voice", "se"} if os.path.isdir(os.path.join(assets, "pack")) else set()
    for root, dirs, files in os.walk(assets):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        rel = os.path.relpath(root, assets).replace(os.sep, "/")
        top = "" if rel == "." else rel.split("/")[0]
        if top in skip:
            dirs[:] = []
            continue
        for name in sorted(files):
            if name.startswith("."):
                continue
            path = name if rel == "." else f"{rel}/{name}"
            by.setdefault(top, []).append((path, os.path.getsize(os.path.join(root, name))))
    return sorted(by.items(), key=lambda g: (ORDER.index(g[0]) if g[0] in ORDER else len(ORDER), g[0]))


def plan(assets, limit):
    """The parts: lists of (path, size), each list's sizes adding up to `limit` at most unless one file alone is larger."""
    parts = []
    for _, files in groups(assets):
        parts.extend(pack_list(files, limit))
    return parts


def pack_list(files, limit):
    """Splits a sorted list of (path, size) entries into parts of at most `limit` bytes (unless one file exceeds it)."""
    parts, part, used = [], [], 0
    for path, size in files:
        if part and used + size > limit:
            parts.append(part)
            part, used = [], 0
        part.append((path, size))
        used += size
    if part:
        parts.append(part)
    return parts


def write_part(part, resolve_path, out, tmp_name, codec=None):
    tmp = os.path.join(out, tmp_name)
    digest, size = hashlib.sha256(), 0
    with open(tmp, "wb") as w:
        for path, want in part:
            got = 0
            with open(resolve_path(path), "rb") as r:
                while True:
                    block = r.read(BLOCK)
                    if not block:
                        break
                    w.write(block)
                    digest.update(block)
                    got += len(block)
            if got != want:
                raise RuntimeError(f"{path} changed size while it was read")
            size += got
    sha = digest.hexdigest()
    name = f"assets-{sha[:16]}.part"
    os.replace(tmp, os.path.join(out, name))
    entry = {"name": name, "size": size, "sha256": sha, "files": [{"p": p, "s": s} for p, s in part]}
    if codec:
        entry["codec"] = codec
    return entry


def build_h264_variant(assets, h264_dir, out, limit):
    movie_dir = os.path.join(assets, "movie")
    if not os.path.isdir(movie_dir):
        raise RuntimeError(f"missing movie directory: {movie_dir}")
    if not os.path.isdir(h264_dir):
        raise RuntimeError(f"missing --movie-h264 directory: {h264_dir}")
    expected = sorted(f for f in os.listdir(movie_dir) if f.endswith(".mp4") and not f.startswith("."))
    missing = [f for f in expected if not os.path.isfile(os.path.join(h264_dir, f))]
    if missing:
        raise RuntimeError(f"--movie-h264 is missing {len(missing)} movie(s): {', '.join(missing)}")
    files = [(f"movie-h264/{f}", os.path.getsize(os.path.join(h264_dir, f))) for f in expected]
    listed, total, count = [], 0, 0
    for n, part in enumerate(pack_list(files, limit)):
        entry = write_part(
            part,
            lambda rel: os.path.join(h264_dir, rel.split("/", 1)[1]),
            out,
            f"part-h264-{n}.tmp",
            codec="h264",
        )
        listed.append(entry)
        total += entry["size"]
        count += len(part)
    return {
        "replaces": "movie",
        "totalBytes": total,
        "fileCount": count,
        "parts": listed,
    }


def build(assets, out, limit, movie_h264=None):
    os.makedirs(out, exist_ok=True)
    listed, total, count = [], 0, 0
    for n, part in enumerate(plan(assets, limit)):
        codec = "av1" if part and all(p.startswith("movie/") for p, _ in part) else None
        entry = write_part(part, lambda rel: os.path.join(assets, rel), out, f"part-{n}.tmp", codec=codec)
        listed.append(entry)
        total += entry["size"]
        count += len(part)
    index = {
        "format": 1,
        "id": hashlib.sha256("".join(p["sha256"] for p in listed).encode()).hexdigest(),
        "totalBytes": total,
        "fileCount": count,
        "parts": listed,
    }
    keep = {p["name"] for p in listed} | {"index.json"}
    if movie_h264:
        variant = build_h264_variant(assets, movie_h264, out, limit)
        index["variants"] = {"h264": variant}
        keep |= {p["name"] for p in variant["parts"]}
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, separators=(",", ":"))
    for name in os.listdir(out):   # parts of an earlier build that this one no longer names
        if name not in keep and (name.endswith(".part") or name.endswith(".tmp")):
            os.remove(os.path.join(out, name))
    return index


def _verify_parts(out, parts, label, seen):
    wrong = []
    for part in parts:
        path = os.path.join(out, part["name"])
        if not os.path.isfile(path):
            wrong.append(f"{label}{part['name']}: missing")
            continue
        digest = hashlib.sha256()
        with open(path, "rb") as f:
            for block in iter(lambda: f.read(BLOCK), b""):
                digest.update(block)
        if os.path.getsize(path) != part["size"] or digest.hexdigest() != part["sha256"]:
            wrong.append(f"{label}{part['name']}: size or hash differs")
        if sum(f["s"] for f in part["files"]) != part["size"]:
            wrong.append(f"{label}{part['name']}: its files do not add up to its size")
        for f in part["files"]:
            if f["p"] in seen or f["p"].startswith("/") or ".." in f["p"].split("/"):
                wrong.append(f"{label}{f['p']}: listed twice, or not a path inside the assets")
            seen.add(f["p"])
    return wrong


def verify(out):
    """Reads every part back (base and all variants): its size and hash, and that its files' sizes add up to it. Returns the problems found."""
    index = json.load(open(os.path.join(out, "index.json"), encoding="utf-8"))
    seen = set()
    wrong = _verify_parts(out, index["parts"], "", seen)
    if index["fileCount"] != len(seen) or index["totalBytes"] != sum(p["size"] for p in index["parts"]):
        wrong.append("index.json: the totals do not match the parts")
    for vname, variant in index.get("variants", {}).items():
        vparts = variant.get("parts", [])
        vseen = set(seen)
        before = len(vseen)
        wrong.extend(_verify_parts(out, vparts, f"variant[{vname}] ", vseen))
        added = len(vseen) - before
        if variant.get("fileCount") != added or variant.get("totalBytes") != sum(p["size"] for p in vparts):
            wrong.append(f"index.json: variant[{vname}] totals do not match its parts")
    return index, wrong


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--assets", default=ASSETS)
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--part-mib", type=int, default=96)
    ap.add_argument("--movie-h264", default=None, help="directory containing transcoded H.264 movie *.mp4 files")
    ap.add_argument("--verify", action="store_true")
    args = ap.parse_args()
    if not args.verify:
        build(args.assets, args.out, args.part_mib << 20, movie_h264=args.movie_h264)
    index, wrong = verify(args.out)
    sizes = [p["size"] for p in index["parts"]]
    print(f"{index['fileCount']} files, {index['totalBytes']} bytes in {len(sizes)} parts (largest {max(sizes)}), id {index['id'][:16]}")
    for vname, variant in index.get("variants", {}).items():
        vsizes = [p["size"] for p in variant["parts"]]
        print(f"  variant {vname}: {variant['fileCount']} files, {variant['totalBytes']} bytes in {len(vsizes)} parts (replaces {variant['replaces']})")
    for w in wrong:
        print("WRONG", w)
    if wrong:
        sys.exit(1)


if __name__ == "__main__":
    main()
