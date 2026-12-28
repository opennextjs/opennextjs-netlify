#!/usr/bin/env bash
set -euo pipefail

# Prints the deploy's function and edge function log messages since
# NEXT_TEST_RUNTIME_LOGS_SINCE, one per line. The Next.js harness polls this for tests that
# assert on runtime output (getRuntimeLogs in test/lib/next-modes/next-deploy.ts).

: "${NEXT_TEST_DEPLOY_URL:?}" "${NEXT_TEST_RUNTIME_LOGS_SINCE:?}" "${NETLIFY_SITE_ID:?}"

ADAPTER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# A function's last log lines are only delivered with its next invocation, so cause one: a path no
# fixture has reaches the server handler for its 404.
curl -s -o /dev/null --max-time 10 "$NEXT_TEST_DEPLOY_URL/__e2e-flush-logs-$RANDOM" || true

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
