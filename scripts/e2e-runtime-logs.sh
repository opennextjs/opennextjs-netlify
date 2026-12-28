#!/usr/bin/env bash
set -euo pipefail

# Prints the deploy's function and edge function log messages since
# NEXT_TEST_RUNTIME_LOGS_SINCE, one per line. The Next.js harness polls this for tests that
# assert on runtime output (getRuntimeLogs in test/lib/next-modes/next-deploy.ts).

: "${NEXT_TEST_DEPLOY_URL:?}" "${NEXT_TEST_RUNTIME_LOGS_SINCE:?}" "${NETLIFY_SITE_ID:?}"

ADAPTER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

NO_COLOR=1 "$ADAPTER_DIR/node_modules/.bin/netlify" logs --json \
  --url "$NEXT_TEST_DEPLOY_URL" --since "$NEXT_TEST_RUNTIME_LOGS_SINCE" |
  node -e '
    const query = process.env.NEXT_TEST_RUNTIME_LOGS_QUERY ?? ""
    for (const line of require("node:fs").readFileSync(0, "utf8").split("\n")) {
      if (!line.startsWith("{")) continue
      const { message } = JSON.parse(line)
      if (message.includes(query)) console.log(message)
    }
  '
