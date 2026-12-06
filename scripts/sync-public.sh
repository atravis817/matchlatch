#!/bin/bash
# Sync root frontend files to public/ before deploy.
# Root is the source of truth; public/ is the Vercel deploy target.
# Run this before every deploy: bash scripts/sync-public.sh
set -euo pipefail
cd "$(dirname "$0")/.."

SYNCED=0
for f in *.html *.css *.svg *.png *.txt *.xml; do
  [ -f "$f" ] || continue
  [ -L "$f" ] && continue  # skip symlinks
  if [ -f "public/$f" ]; then
    if ! diff -q "$f" "public/$f" >/dev/null 2>&1; then
      cp "$f" "public/$f"
      SYNCED=$((SYNCED+1))
    fi
  else
    cp "$f" "public/$f"
    SYNCED=$((SYNCED+1))
  fi
done

echo "Synced $SYNCED files to public/"
