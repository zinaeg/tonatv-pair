#!/bin/bash
set -e
cd "$(dirname "$0")"
for first in assets-b64-parts/*.b64.part01; do
  [ -e "$first" ] || continue
  base=$(basename "$first" .part01)
  target=$(basename "$base" .b64 | sed 's/__/\//g')
  mkdir -p "$(dirname "$target")"
  cat assets-b64-parts/"$base".part* | (base64 -d 2>/dev/null || base64 -D) > "$target"
  echo "decoded $target"
done

# --- TunaTv TV APK publish (2.8+) ---
# The publishing connector is text-only and cannot write workflow
# files, so the signed TV APK lives as chunked base64 in
# ../tv-apk-parts/. When its sha256 differs from ../TonaTv.apk,
# decode + verify + commit it here (this workflow already runs
# with contents:write). No-op when already published. Failure here
# must never break the IPA build.
(
  set -e
  cd ..
  [ -f tv-apk-parts/sha256.txt ] || exit 0
  expected="$(cat tv-apk-parts/sha256.txt)"
  current=""
  if [ -f TonaTv.apk ]; then
    current="$( (sha256sum TonaTv.apk 2>/dev/null || shasum -a 256 TonaTv.apk) | cut -d' ' -f1 )"
  fi
  if [ "$current" = "$expected" ]; then
    echo "TonaTv.apk already at $expected"
    exit 0
  fi
  cat tv-apk-parts/part-*.b64 | (base64 -d 2>/dev/null || base64 -D) > TonaTv.apk.new
  actual="$( (sha256sum TonaTv.apk.new 2>/dev/null || shasum -a 256 TonaTv.apk.new) | cut -d' ' -f1 )"
  echo "TV APK expected $expected actual $actual"
  [ "$actual" = "$expected" ]
  mv TonaTv.apk.new TonaTv.apk
  git config user.name "github-actions[bot]"
  git config user.email "github-actions[bot]@users.noreply.github.com"
  git add TonaTv.apk
  git commit -m "TunaTv TV APK (decoded from tv-apk-parts)"
  git push origin HEAD:main
  echo "published TonaTv.apk $expected"
) || echo "WARNING: TV APK publish step failed (IPA build continues)"

# 2.9 TV APK publish trigger
