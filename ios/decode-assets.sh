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
