#!/usr/bin/env bash
# publish_packs.sh <tag> <packs dir>: the asset packs (web-dev/tools/build_ios_packs.py) as assets of a release.
# Needs gh and GH_TOKEN. Only what the release does not have yet is uploaded: a part is named after its own hash, so
# one that is there already is the same part. Order: the new parts, then index.json, then the parts the new index no
# longer names are removed; a phone in the middle of a download finds every part its index names until the index is
# replaced, and reads the new index when a part has gone.
set -euo pipefail
tag="$1"; dir="$2"
[ -f "$dir/index.json" ] || { echo "no $dir/index.json" >&2; exit 1; }

if ! gh release view "$tag" >/dev/null 2>&1; then
    gh release create "$tag" --prerelease --target "${GITHUB_SHA:-HEAD}" --title "iOS: asset packs" \
        --notes "Asset packs (index.json and .part files) downloaded by the iOS/iPadOS app on first launch. Download the app IPA separately from the ios-latest release."
fi

have="$(mktemp)"; want="$(mktemp)"
gh release view "$tag" --json assets --jq '.assets[].name' >"$have"
python3 -c '
import json, sys
idx = json.load(open(sys.argv[1]))
names, seen = [], set()
for p in idx["parts"]:
    if p["name"] not in seen:
        seen.add(p["name"]); names.append(p["name"])
for v in idx.get("variants", {}).values():
    for p in v.get("parts", []):
        if p["name"] not in seen:
            seen.add(p["name"]); names.append(p["name"])
print("\n".join(names))
' "$dir/index.json" >"$want"

new=()
while read -r name; do
    grep -qxF "$name" "$have" || new+=("$dir/$name")
done <"$want"
echo "parts: $(wc -l <"$want" | tr -d ' ') in the index, ${#new[@]} to upload"
if [ "${#new[@]}" -gt 0 ]; then
    backoffs=(5 15 30)
    total="${#new[@]}"
    idx=0
    for file in "${new[@]}"; do
        idx=$((idx + 1))
        name="$(basename "$file")"
        uploaded=0
        for attempt in 1 2 3; do
            echo "uploading ${idx}/${total}: ${name} (attempt ${attempt}/3)"
            if gh release upload "$tag" "$file" --clobber; then
                uploaded=1
                break
            fi
            if [ "$attempt" -lt 3 ]; then
                wait_s="${backoffs[$((attempt - 1))]}"
                echo "upload failed for ${name} (attempt ${attempt}/3); retrying in ${wait_s}s" >&2
                sleep "$wait_s"
            fi
        done
        if [ "$uploaded" != 1 ]; then
            echo "failed to upload ${name} after 3 attempts" >&2
            exit 1
        fi
    done
fi
gh release upload "$tag" "$dir/index.json" --clobber

{ grep '\.part$' "$have" || true; } | while read -r name; do
    if ! grep -qxF "$name" "$want"; then
        echo "removing $name (no longer in the index)"
        gh release delete-asset "$tag" "$name" --yes
    fi
done
echo "published: $(gh release view "$tag" --json url --jq .url)"
