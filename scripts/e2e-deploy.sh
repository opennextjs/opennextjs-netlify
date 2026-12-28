#!/usr/bin/env bash
set -euo pipefail

# Required — set by the Next.js test harness / CI environment
: "${ADAPTER_DIR:?ADAPTER_DIR must be set to the adapter repository root}"
: "${ADAPTER_TARBALL:?ADAPTER_TARBALL must point to the pre-packed adapter tarball}"
: "${NETLIFY_SITE_ID:?NETLIFY_SITE_ID must be set}"

# NETLIFY_AUTH_TOKEN is deliberately NOT required. The CLI resolves its own auth: the
# env var is how CI supplies it, but a developer who has run `netlify login` already
# has a token on disk, and demanding the env var would make them dig it out to say
# something the CLI already knows.

if [ -n "${ADAPTER_DEBUG_LOGS:-}" ]; then
  echo "PWD: $(pwd)" >&2
fi

# Every command below appends its output to this single log file, so on any
# failure we can cat it and see the full history (install + build + deploy) at
# once. It's also what e2e-logs.sh replays as next.cliOutput. cwd is a fresh
# per-fixture temp dir, but initialize it empty to be defensive.
: > .adapter-deploy.log

# Hand the fixture's env to the deployed functions.
#
# The build half needs nothing: the harness spawns this script with the test's
# env already in scriptEnv (next-modes/next-deploy.ts:70), so `netlify deploy`
# inherits it. Only the deployed functions are a separate process, and `--env`
# puts the variables on the deploy itself (netlify/cli#8413, CLI >= 27.2.0),
# taking priority over site-level ones.
#
# This used to be `netlify env:set` per variable, which writes to the SHARED
# site: parallel shards raced each other ("failed to set env var ...", 44 tests
# in one run) and every variable leaked into every later deploy.
#
# NEXT_TEST_ENV is the same env as JSON. node emits it NUL-delimited so values
# containing newlines, quotes, `#` or `=` survive `read`; from there they go to
# the CLI as argv, with no shell or dotenv re-parsing to escape for.
DEPLOY_ENV_ARGS=()
if [ -n "${NEXT_TEST_ENV:-}" ]; then
  while IFS= read -r -d '' key && IFS= read -r -d '' value; do
    DEPLOY_ENV_ARGS+=(--env "$key=$value")
    if [ -n "${ADAPTER_DEBUG_LOGS:-}" ]; then
      echo "deploy env $key" >&2
    fi
  done < <(node -e "
const env = JSON.parse(process.env.NEXT_TEST_ENV || '{}')
const out = []
for (const [key, value] of Object.entries(env)) {
  if (value === null || value === undefined) continue
  out.push(key, '\0', String(value), '\0')
}
process.stdout.write(out.join(''))
")
fi
# Honeycomb tracing (the workflow's honeycombTracing input), with Next's detailed spans: on the
# deploy, like the test's env, so it doesn't trace every deploy of the shared site. Not for tests
# registering their own tracer provider: ours registers first and OTel rejects theirs.
if [ -n "${HONEYCOMB_API_KEY:-}" ] && [[ "${TEST_FILE_PATH:-}" != */opentelemetry/client-trace-metadata/* ]]; then
  DEPLOY_ENV_ARGS+=(--env "HONEYCOMB_API_KEY=$HONEYCOMB_API_KEY" --env NEXT_OTEL_VERBOSE=1)
fi

# Jest sets NODE_ENV=test and the harness passes its whole env on. `next build` keeps a NODE_ENV that
# is already set while it reads next.config, so fixtures branching on it there would get a test (not
# a production) config. Only a test that sets it itself means it.
if ! node -e "process.exit('NODE_ENV' in JSON.parse(process.env.NEXT_TEST_ENV || '{}') ? 0 : 1)"; then
  unset NODE_ENV
fi

# Which package manager installs the fixture is not ours to pick. The harness
# always writes a `packageManager` field into the temp app's package.json
# (test/lib/next-modes/base.ts): the next.js repo's own pnpm by default, but a
# test may override it — handle-non-hoisted-swc-helpers and filesystem-cache ask
# for npm, yarn-pnp asks for yarn, because the test is *about* that package
# manager's node_modules layout. CI runs with corepack enabled, and corepack
# refuses to run a package manager the project didn't ask for:
#   "This project is configured to use npm because <dir>/package.json has a
#    "packageManager" field"
# So dispatch on the field rather than hardcoding one. Read it now (before the
# package.json edit below, which needs it) rather than where it's used later.
export PACKAGE_MANAGER
PACKAGE_MANAGER="$(node -p "(require('./package.json').packageManager || 'pnpm').split('@')[0]")"

# In deploy mode the Next.js harness creates the temp app with `skipInstall`
# (test/lib/next-modes/next-deploy.ts -> createTestDir({ skipInstall: true })):
# it writes package.json + fixture files + an .npmrc pointing at the
# preview-builds npm mirror, but installs nothing. `netlify deploy` runs the
# build but does NOT install dependencies either, so the deploy script is what
# has to populate node_modules.
#
# Declare the adapter as a file: dependency on the pre-packed adapter tarball,
# named @netlify/plugin-nextjs (what netlify.toml references below), so the
# install below picks it up.
#
# When testing next.js from source (NEXT_ENV_TARBALL set — see
# adapter-e2e.yml), also redirect @next/env to the locally packed tarball.
# `next` itself is already installed from a local file: (NEXT_TEST_VERSION,
# read by next.js's own harness), but its package.json still pins an exact,
# non-optional dependency on @next/env at the same monorepo version — and a
# from-source checkout's version routinely hasn't finished publishing to npm
# yet. @next/env isn't a dependency of the fixture itself, so there's no plain
# `dependencies` entry to redirect it via — only a transitive-override field,
# spelled differently per package manager.
node -e "
const fs = require('fs');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
pkg.dependencies = pkg.dependencies || {};
pkg.dependencies['@netlify/plugin-nextjs'] = 'file:${ADAPTER_TARBALL}';
// The harness resolves \`workspace:*\` dependencies (@next/mdx, @next/third-parties, ...) to
// NEXT_TEST_VERSION, which is the packed next tarball here, not those packages. Use their
// published version of the same release instead (packNextjs needs a published version anyway).
const nextSpec = process.env.NEXT_TEST_VERSION || '';
if (nextSpec.startsWith('file:')) {
  const { version } = JSON.parse(
    require('child_process').execFileSync('tar', ['-xOzf', nextSpec.slice(5), 'package/package.json'], { encoding: 'utf8' }),
  );
  for (const [name, spec] of Object.entries(pkg.dependencies)) {
    if (name.startsWith('@next/') && spec === nextSpec) {
      pkg.dependencies[name] = version;
    }
  }
}
const envTarball = process.env.NEXT_ENV_TARBALL;
if (envTarball) {
  const spec = 'file:' + envTarball;
  switch (process.env.PACKAGE_MANAGER) {
    case 'pnpm':
      pkg.pnpm = pkg.pnpm || {};
      pkg.pnpm.overrides = { ...(pkg.pnpm.overrides || {}), '@next/env': spec };
      break;
    case 'npm':
      pkg.overrides = { ...(pkg.overrides || {}), '@next/env': spec };
      break;
    case 'yarn':
      pkg.resolutions = { ...(pkg.resolutions || {}), '@next/env': spec };
      break;
  }
}
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2));
" >&2

# Each install needs the same two concessions, spelled differently per manager:
#   (a) tolerate peer-dependency conflicts. Fixtures pin next/react versions that
#       don't satisfy every peer range in the tree, and the adapter arrives as a
#       file: tarball whose own peers won't line up either. This must warn, not
#       fail.
#   (b) don't demand a lockfile. The temp app is generated fresh and has none, so
#       any "must match the lockfile" mode aborts immediately.
export COREPACK_ENABLE_AUTO_PIN=0
case "$PACKAGE_MANAGER" in
  # pnpm fails the install on a peer conflict, and --frozen-lockfile is its
  # default when CI=true — so both concessions have to be made explicitly.
  pnpm) INSTALL=(pnpm install --strict-peer-dependencies=false --no-frozen-lockfile) ;;
  # npm errors with ERESOLVE on a peer conflict; --legacy-peer-deps downgrades
  # that to a warning. `npm install` (unlike `npm ci`) already writes the
  # lockfile it lacks, so there's nothing to relax for (b).
  npm) INSTALL=(npm install --legacy-peer-deps) ;;
  # yarn only ever warns about peers, so (a) is free. For (b): yarn 1 is
  # non-immutable by default, while yarn 2+ turns immutable installs ON when
  # CI=true and then dies on the missing lockfile. Setting that via the env var
  # rather than --no-immutable covers yarn 2+ without yarn 1 (which is what
  # yarn-pnp pins) choking on a flag it has never heard of.
  yarn) INSTALL=(env YARN_ENABLE_IMMUTABLE_INSTALLS=false yarn install) ;;
  *)
    echo "Unsupported packageManager '$PACKAGE_MANAGER' in the fixture's package.json"
    exit 1
    ;;
esac

# Install into the temp app: `next` (resolved from the preview-builds mirror via
# the harness-written .npmrc), react, the fixture's own deps, and the file:
# adapter. This is the ONLY thing that populates node_modules.
# On failure, cat the full log to stdout so the harness captures it (same
# rationale as the deploy command below).
if ! "${INSTALL[@]}" >> .adapter-deploy.log 2>&1; then
  cat .adapter-deploy.log
  exit 1
fi

# The next-config-ts-native-{ts,mts} fixtures need Node's native TypeScript
# resolution for next.config.(ts|mts): their configs carry a deliberate
# top-level await, and Next's default path transpiles the config to CJS and
# require()s it, which throws ERR_REQUIRE_ASYNC_MODULE on an async module. The
# build then dies before the adapter ever runs (transpile-config.ts). The
# native path is gated on this env var, normally set by `next build
# --experimental-next-config-strip-types` (bin/next.ts).
#
# Upstream runs these two directories in dedicated jobs that export the same
# variable (build_and_test.yml); its deploy job never reaches them, because it
# runs Node 20, where `process.features.typescript` is undefined and the tests
# skip themselves. We need Node >= 22.13 for netlify-cli, so they run here.
#
# Scoped to those directories rather than to every TS config, so the other 57
# next.config.ts fixtures keep the transpile path a real user's build takes.
# TEST_FILE_PATH is the absolute path of the running test file: e2e-utils sets
# it at module scope (test/lib/e2e-utils/index.ts) and next-deploy passes its
# whole env to this script.
#
# Upstream also exports NODE_OPTIONS=--experimental-transform-types, for Node
# versions where type stripping is still behind a flag. We must not: pnpm
# rejects it ("--experimental-transform-types is not allowed in NODE_OPTIONS",
# exit 9) and fixtures run their post-build through pnpm. Nothing here needs it
# — Node >= 22.18 strips types by default, which is what makes
# `process.features.typescript` truthy in the first place, and these configs
# only use erasable syntax.
case "${TEST_FILE_PATH:-}" in
  */next-config-ts-native-ts/*|*/next-config-ts-native-mts/*)
    export __NEXT_NODE_NATIVE_TS_LOADER_ENABLED=true
    if [ -n "${ADAPTER_DEBUG_LOGS:-}" ]; then
      echo "native TS config resolution enabled for $TEST_FILE_PATH" >&2
    fi
    ;;
esac

# The fixture's own requests to its /test-data route need the deployment's origin, which its
# origin.ts only knows as Vercel's VERCEL_URL (or next start's PORT). Functions don't get the
# deploy's URL in their env, so it comes from the request's Netlify context.
case "${TEST_FILE_PATH:-}" in
  */on-demand-prerender-error-boundary/*)
    cat > origin.ts <<'ORIGIN'
export function getOrigin() {
  return (globalThis as any).Netlify.context.url.origin
}
ORIGIN
    ;;
esac

# Fixtures with a distDir outside `.next` declare where it is for Vercel in vercel.json
# (`outputDirectory`), which is the same thing as Netlify's publish directory.
PUBLISH_DIR="$(node -p "try { require('./vercel.json').outputDirectory || '.next' } catch { '.next' }")"
# In a workspace (pnpm-workspace.yaml or package.json `workspaces`) netlify-cli asks which
# package to deploy, and with no TTY to answer that hangs until the harness times out.
# `--filter` answers it with the Next.js app's package. The app is the directory holding
# next.config.*, not the publish dir's parent: distDir can live outside the app
# (upward-distdir: `apps/.next`, nx-handling: `dist/apps/next-nx-test/.next`). Without a
# package.json there it's not a workspace package and there is nothing to select. The root
# next.config.js is skipped: the harness always writes a stub there.
# TODO: fixtures don't declare their Next.js project dir; we infer it from files and from
# vercel.json, which is Vercel config. The harness should let tests state the app dir (and
# distDir) explicitly so deploy scripts don't depend on either.
FILTER_ARGS=()
APP_DIR="$(dirname "$(find . -path ./node_modules -prune -o -path './*/*' -name 'next.config.*' -print -quit)")"
APP_DIR="${APP_DIR#./}"
if [ "$APP_DIR" != "." ] && [ -f "$APP_DIR/package.json" ]; then
  FILTER_ARGS=(--filter "$APP_DIR")
fi

# Create netlify.toml pointing to the installed plugin
cat > netlify.toml <<EOF
[build]
  command = "npm run build"
  publish = "./$PUBLISH_DIR/"

[build.environment]
  NEXT_PRIVATE_TEST_MODE = "e2e"

[[plugins]]
  package = "@netlify/plugin-nextjs"
EOF

# Deploy — Netlify CLI runs the build (`npm run build`) automatically before
# deploying. Dependencies are already installed by `npm install` above. We invoke
# the netlify-cli that's already installed (and version-pinned) in the adapter's
# node_modules, rather than installing it per fixture.
# NO_COLOR=1 disables ANSI escape codes so the URL grep below is reliable.
# Output is appended to .adapter-deploy.log (the single log file), which is read
# again below AND replayed by e2e-logs.sh as next.cliOutput.
#   - On success, this script's stdout must contain ONLY the deploy URL — the
#     Next.js harness reads stdout and validates it with `new URL()`
#     (next-modes/next-deploy.ts) — so command output must stay out of stdout.
#   - On failure, we cat the full log to stdout (below) so the harness captures it
#     in the thrown "Custom deploy script failed: <stdout> ..." error, which flows
#     into the jest failure message and the JUnit <failure> element.
# We deliberately do NOT also stream to stderr: run-tests.js buffers child output
# and prints it only for failed tests, so sending it to stderr here as well would
# duplicate the whole log in the GitHub Actions failed-test output.
# E2E_*: tracing attributes, see getHoneycombBuildConfig
if ! E2E_TEST_TYPE=next.js E2E_FIXTURE="test/${TEST_FILE_PATH#*/test/}" NO_COLOR=1 NETLIFY_NEXT_SKEW_PROTECTION=1 PLATFORM_PROVIDES_CACHE_HANDLER=1 "$ADAPTER_DIR/node_modules/.bin/netlify" deploy ${FILTER_ARGS[@]+"${FILTER_ARGS[@]}"} ${DEPLOY_ENV_ARGS[@]+"${DEPLOY_ENV_ARGS[@]}"} >> .adapter-deploy.log 2>&1; then
  cat .adapter-deploy.log
  exit 1
fi

# Extract the permalink from the deploy output.
# Netlify CLI prints: "Draft URL: <https://xxxxx--mysite.netlify.app>"
# `|| true` so a no-match grep (under `set -o pipefail`) doesn't abort the
# script before the empty-URL check below can surface a useful error.
DEPLOY_URL=$(grep -oE 'Draft URL: <https?://[^>]+>' .adapter-deploy.log | grep -oE 'https?://[^>]+' | tail -1) || true

if [ -z "$DEPLOY_URL" ]; then
  # Surface the reason + full log on stdout so the harness captures it
  # (see the note on the deploy command above).
  echo "Error: Could not extract deployment URL from deploy output"
  cat .adapter-deploy.log
  exit 1
fi

# No metadata markers are written here any more.
#
# We used to emit BUILD_ID / DEPLOYMENT_ID / NEXT_SUPPORTS_IMMUTABLE_ASSETS into
# .adapter-deploy-metadata.log, which e2e-logs.sh printed FIRST so it won the harness's
# first-match parse. All three are redundant — the fixture's post-build script already
# prints them from inside the build (the harness appends `&& pnpm post-build` to every
# fixture's build script in deploy mode) — and the DEPLOYMENT_ID we supplied was
# actively WRONG: it was the Netlify deploy id scraped from the deploy URL, whereas
# Next.js means the skew protection token by "deployment id" — the value inlined into
# the bundle, which skew tests then send back as ?dpl= / x-deployment-id / __vdpl.
#
# post-build echoes process.env.NEXT_DEPLOYMENT_ID, which our own onPreBuild sets from
# NETLIFY_SKEW_PROTECTION_TOKEN (src/build/skew-protection.ts). That token only exists
# inside the Netlify build container — which is precisely why the fixture, running in
# there, is the right thing to report it, and this script, running out here, is not.
#
# Only the deployment URL goes to stdout — this is what the Next.js test harness reads
echo "$DEPLOY_URL"
