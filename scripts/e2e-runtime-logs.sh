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

# `netlify logs` returns the oldest 100 lines per source, so ask again from the last one's time until
# there are no more
NETLIFY_BIN="$ADAPTER_DIR/node_modules/.bin/netlify" NO_COLOR=1 node -e '
  const { promisify } = require("node:util")
  const execFile = promisify(require("node:child_process").execFile)
  const { NETLIFY_BIN, NEXT_TEST_DEPLOY_URL, NEXT_TEST_RUNTIME_LOGS_SINCE } = process.env
  const query = process.env.NEXT_TEST_RUNTIME_LOGS_QUERY ?? ""
  const PAGE_SIZE = 100

  async function readSource(source) {
    const entries = []
    let since = new Date(NEXT_TEST_RUNTIME_LOGS_SINCE).toISOString()
    while (true) {
      const args = ["logs", "--json", "--url", NEXT_TEST_DEPLOY_URL, "--source", source, "--since", since]
      const { stdout } = await execFile(NETLIFY_BIN, args, { maxBuffer: 64 * 1024 * 1024 })
      const page = stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line))
      if (page.length < PAGE_SIZE) return [...entries, ...page]
      const last = page.at(-1).timestamp
      if (last === since) {
        // a whole page within one millisecond, there is no way to ask for the rest of it
        entries.push(...page)
        since = new Date(Date.parse(last) + 1).toISOString()
      } else {
        // the next page starts with all lines of that millisecond
        entries.push(...page.filter(({ timestamp }) => timestamp !== last))
        since = last
      }
    }
  }

  Promise.all(["functions", "edge-functions"].map(readSource)).then(
    (sources) => {
      const entries = sources.flat().sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      for (const { message } of entries) if (message.includes(query)) console.log(message)
    },
    (error) => {
      console.error(error)
      process.exitCode = 1
    },
  )
'
