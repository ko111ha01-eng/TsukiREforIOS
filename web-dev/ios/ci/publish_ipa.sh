#!/usr/bin/env bash
# publish_ipa.sh <tag> <ipa>: the unsigned IPA as the sole asset of its release, replacing the one before it and
# removing any leftover asset-pack files (index.json, *.part), with a note of the commit and run that built it.
# Needs gh and GH_TOKEN.
set -euo pipefail
tag="$1"; ipa="$2"
repo="${GITHUB_REPOSITORY:?}"
if ! gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
    gh release create "$tag" --repo "$repo" --target "${GITHUB_SHA:-HEAD}" --title "Tsukihime for iOS"
fi
gh release upload "$tag" "$ipa" --clobber --repo "$repo"
gh release view "$tag" --repo "$repo" --json assets --jq '.assets[].name' | while read -r name; do
    if [ "$name" = "index.json" ] || [[ "$name" == *.part ]]; then
        echo "removing $name from $tag (packs live on ios-assets)"
        gh release delete-asset "$tag" "$name" --repo "$repo" --yes
    fi
done
gh release edit "$tag" --repo "$repo" --notes "The unsigned IPA for sideloading on iPhone & iPad (iOS/iPadOS 18+), updated on pushes to \`main\` or \`ios\`.

The game's asset packs (including H.264 movies for devices without AV1 hardware decode) are hosted separately on the \`ios-assets\` pre-release and downloaded automatically by the app on first launch.

This build: commit ${GITHUB_SHA:-?}, run ${GITHUB_SERVER_URL:-https://github.com}/$repo/actions/runs/${GITHUB_RUN_ID:-?}.

How to install it without a Mac: README.md."
gh release view "$tag" --repo "$repo" --json assets --jq '.assets[] | select(.name | endswith(".ipa")) | "\(.name) \(.size) bytes"'
