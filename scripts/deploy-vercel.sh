#!/usr/bin/env bash
# Builds everything on this machine and uploads the finished output to Vercel (production).
# Only the build output is uploaded. The repo, .env, and keys stay here.
set -euo pipefail
cd "$(dirname "$0")/.."

# Scheduled functions (the cloud tractor) need Vercel CLI 65.11 or later. Pinned here.
VERCEL="npx --yes vercel@66.6.0"

echo "▸ Bundling the API into one function"
pnpm --filter @agent-wallet/api exec esbuild src/vercel.ts \
  --bundle --platform=node --format=esm --target=node22 \
  --outfile=../../api/index.mjs --log-level=warning \
  "--banner:js=import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"

echo "▸ Bundling the cloud tractor (a scheduled function)"
pnpm --filter @agent-wallet/api exec esbuild src/tractor/schedule.ts \
  --bundle --platform=node --format=esm --target=node22 \
  --outfile=../../api/tractor.mjs --log-level=warning \
  "--banner:js=import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"

echo "▸ Bundling the alert queue consumer (a queue-triggered function)"
pnpm --filter @agent-wallet/api exec esbuild src/notify/consumer.ts \
  --bundle --platform=node --format=esm --target=node22 \
  --outfile=../../api/alerts.mjs --log-level=warning \
  "--banner:js=import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"

echo "▸ Building for Vercel"
$VERCEL pull --yes --environment=production >/dev/null
$VERCEL build --prod

echo "▸ Uploading"
$VERCEL deploy --prebuilt --prod
