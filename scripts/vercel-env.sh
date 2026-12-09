#!/usr/bin/env bash
# Copies the backend's settings from the local .env to the Vercel project (production).
# Values go through stdin. They are never printed and never appear in a command line.
set -euo pipefail
cd "$(dirname "$0")/.."

NAMES=(CHANNELS_API_KEY CHANNELS_API_KEY_MAINNET FALLBACK_FEE_PAYERS LLM_BASE_URL LLM_API_KEY LLM_MODEL TRACTOR_SECRET FALLBACK_FEE_PAYERS_MAINNET VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT)

for name in "${NAMES[@]}"; do
  value=$(grep -E "^${name}=" .env | head -1 | cut -d= -f2- || true)
  if [ -z "$value" ]; then
    echo "skip  $name (not in .env)"
    continue
  fi
  vercel env rm "$name" production --yes >/dev/null 2>&1 || true
  if printf '%s' "$value" | vercel env add "$name" production --sensitive >/dev/null 2>&1; then
    echo "set   $name"
  else
    echo "FAIL  $name"
    exit 1
  fi
done
