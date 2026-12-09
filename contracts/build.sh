#!/usr/bin/env bash
# Builds the three contracts as optimized wasm and prints their hashes.
set -euo pipefail
cd "$(dirname "$0")"

STELLAR="${STELLAR:-../.tools/stellar}"
if ! out=$("$STELLAR" contract build --locked --optimize=true "$@" 2>&1); then
  echo "$out"
  exit 1
fi

for name in agent_account recipient_policy stake_policy tip_jar coin_flip lucky_dice savings_jar daily_streak; do
  file="target/wasm32v1-none/release/$name.wasm"
  printf '%s  %s bytes  %s\n' "$(shasum -a 256 "$file" | cut -d' ' -f1)" "$(wc -c < "$file" | tr -d ' ')" "$file"
done
