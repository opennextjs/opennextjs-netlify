import { load } from 'cheerio'
import { getLogger } from 'lambda-local'
import { existsSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { HttpResponse, http, passthrough } from 'msw'
import { setupServer } from 'msw/node'
import { gt, prerelease } from 'semver'
import { v4 } from 'uuid'
import {
  Mock,
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest'
import { getPatchesToApply } from '../../src/build/content/server.js'
import { SERVER_HANDLER_NAME } from '../../src/build/plugin-context.js'
import { type FixtureTestContext } from '../utils/contexts.js'
import {
  createFixture,
  getFixtureSourceDirectory,
  getNetlifyVaryHeaderNames,
  invokeFunction,
  invokeFunctionAsRSCRequest,
  loadSandboxedFunction,
  runPlugin,
} from '../utils/fixture.js'
import {
  decodePageBlobKey,
  generateRandomObjectID,
  getBlobEntries,
  pageBlobKey,
  startMockBlobStore,
  isAdapterMode,
} from '../utils/helpers.js'
import {
  hasDefaultTurbopackBuilds,
  isExperimentalPPRHardDeprecated,
  nextVersionSatisfies,
  shouldHaveAppRouterGlobalErrorInPrerenderManifest,
  shouldHaveAppRouterNotFoundInPrerenderManifest,
  shouldHaveSlashIndexTagForIndexPage,
} from '../utils/next-version-helpers.mjs'

const mockedCp = cp as Mock<(typeof import('node:fs/promises'))['cp']>

vi.mock('node:fs/promises', async (importOriginal) => {
  const fsPromisesModule = (await importOriginal()) as typeof import('node:fs/promises')
  return {
    ...fsPromisesModule,
    cp: vi.fn(fsPromisesModule.cp.bind(fsPromisesModule)),
  }
})

let server: ReturnType<typeof setupServer>

// captured before any test installs Next's lazy `globalThis.WebSocket` getter
const nativeWebSocket = globalThis.WebSocket

// Disable the verbose logging of the lambda-local runtime
getLogger().level = 'alert'

const purgeAPI = vi.fn()

beforeAll(() => {
  server = setupServer(
    http.post('https://api.netlify.com/api/v1/purge', async ({ request }) => {
      purgeAPI(await request.json())

      return HttpResponse.json({
        ok: true,
      })
    }),
    http.all(/.*/, () => passthrough()),
  )
  server.listen()
})

afterAll(() => {
  // Disable API mocking after the tests are done.
  server.close()
})

beforeEach<FixtureTestContext>(async (ctx) => {
  // set for each test a new deployID and siteID
  ctx.deployID = generateRandomObjectID()
  ctx.siteID = v4()
  vi.stubEnv('SITE_ID', ctx.siteID)
  vi.stubEnv('DEPLOY_ID', ctx.deployID)
  // hide debug logs in tests
  vi.spyOn(console, 'debug').mockImplementation(() => {})

  purgeAPI.mockClear()

  await startMockBlobStore(ctx)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

test<FixtureTestContext>('Test that the simple next app is working', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)
  // check if the blob entries where successful set on the build plugin
  const blobEntries = await getBlobEntries(ctx)
  expect(blobEntries.map(({ key }) => decodePageBlobKey(key)).sort()).toEqual(
    [
      shouldHaveAppRouterNotFoundInPrerenderManifest() ? undefined : '/404',
      shouldHaveAppRouterNotFoundInPrerenderManifest() && !isAdapterMode
        ? '/_not-found'
        : undefined,
      '/api/cached-permanent',
      '/api/cached-revalidate',
      '/app-redirect/dest',
      '/app-redirect/prerendered',
      '/config-redirect',
      '/config-redirect/dest',
      '/config-rewrite',
      '/config-rewrite/dest',
      '/grouped/prerendered',
      '/image/local',
      '/image/migration-from-v4-runtime',
      '/image/remote-domain',
      '/image/remote-pattern-1',
      '/image/remote-pattern-2',
      '/index',
      '/other',
      '/route-resolves-to-not-found',
      '/slotted/prerendered',
      // adapter mode publishes static HTML to the CDN instead of blobs
      ...(isAdapterMode ? [] : ['404.html', '500.html', 'fully-static.html']),
    ].filter(Boolean),
  )

  // test the function call
  const home = await invokeFunction(ctx)
  expect(home.statusCode).toBe(200)
  expect(load(home.body)('h1').text()).toBe('Home')

  const other = await invokeFunction(ctx, { url: 'other' })
  expect(other.statusCode).toBe(200)
  expect(load(other.body)('h1').text()).toBe('Other')

  const notFound = await invokeFunction(ctx, { url: 'route-resolves-to-not-found' })
  expect(notFound.statusCode).toBe(404)
  // depending on Next version code found in 404 page can be either NEXT_NOT_FOUND or NEXT_HTTP_ERROR_FALLBACK
  // see https://github.com/vercel/next.js/commit/997105d27ebc7bfe01b7e907cd659e5e056e637c that moved from NEXT_NOT_FOUND to NEXT_HTTP_ERROR_FALLBACK
  expect(
    notFound.body?.includes('NEXT_NOT_FOUND') ||
      notFound.body?.includes('NEXT_HTTP_ERROR_FALLBACK'),
    '404 page should contain NEXT_NOT_FOUND or NEXT_HTTP_ERROR_FALLBACK code',
  ).toBe(true)

  const notExisting = await invokeFunction(ctx, { url: 'non-exisitng' })
  expect(notExisting.statusCode).toBe(404)
  expect(load(notExisting.body)('h1').text()).toBe('404 Not Found')
})

// Next.js 15.5.14 added an on-disk LRU cache for the image optimizer. Its
// `ImageOptimizerCache` constructor eagerly kicks off `mkdir('<distDir>/cache/images')`
// without awaiting the result, so when `<distDir>` is read-only - as `/var/task` is in
// a Lambda - the failure escapes as an unhandled rejection and the worker gets torn
// down mid-invocation, dropping whatever request was in flight.
//
// `/_next/image` is normally rewritten to Netlify Image CDN before it can reach the
// server function, but that rewrite only matches requests carrying exactly `url`, `w`
// and `q`, so anything else (bots probing `/_next/image`, HTML-escaped `&amp;` in image
// URLs) still lands here. We therefore need the server function to never touch the
// on-disk image cache at all.
//
// See https://github.com/opennextjs/opennextjs-netlify/issues/3546
test<FixtureTestContext>('image requests do not use the Next.js on-disk image cache', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  const diskImageCacheDir = join(ctx.functionDist, SERVER_HANDLER_NAME, '.next', 'cache', 'images')

  expect(
    existsSync(diskImageCacheDir),
    'server function bundle should not contain an image cache directory to begin with',
  ).toBe(false)

  // `ImageOptimizerCache.validateParams` hard-requires all three of `url`, `w` and `q`,
  // so omitting `w`/`q` is a guaranteed rejection on every Next.js version. A rejected
  // request is enough here because the disk cache is initialized from the
  // `ImageOptimizerCache` constructor, which runs *before* the params are validated - and
  // it keeps this test independent of `sharp` being loadable for the current platform.
  const image = await invokeFunction(ctx, { url: '/_next/image?url=%2Fsquirrel.jpg' })
  // in adapter mode `/_next/image` is not an output, so the request never reaches Next's image
  // optimizer and 404s instead — the assertion below still guards against the cache dir showing up
  expect(image.statusCode).toBe(process.env.NETLIFY_NEXT_EXPERIMENTAL_ADAPTER ? 404 : 400)

  // The mkdir is fire-and-forget and not tracked as background work, so give it a
  // window to land rather than racing it.
  await new Promise((resolve) => setTimeout(resolve, 500))

  expect(
    existsSync(diskImageCacheDir),
    'server function should not create the on-disk image cache (in production this is a mkdir into read-only /var/task that surfaces as an unhandled rejection)',
  ).toBe(false)
})

describe('verification', () => {
  test<FixtureTestContext>("Should warn if publish dir doesn't exist", async (ctx) => {
    await createFixture('simple', ctx)
    await expect(() => runPlugin(ctx, { PUBLISH_DIR: 'no-such-directory' })).rejects.toThrowError(
      /Your publish directory was not found at: \S+no-such-directory. Please check your build settings/,
    )
  })

  test<FixtureTestContext>('Should warn if publish dir is root', async (ctx) => {
    await createFixture('simple', ctx)
    await expect(() => runPlugin(ctx, { PUBLISH_DIR: '.' })).rejects.toThrowError(
      'Your publish directory cannot be the same as the base directory of your site. Please check your build settings',
    )
  })

  test<FixtureTestContext>('Should warn if publish dir is root (package path variant)', async (ctx) => {
    await createFixture('simple', ctx)
    await expect(() =>
      runPlugin(ctx, { PUBLISH_DIR: 'app/.', PACKAGE_PATH: 'app' }),
    ).rejects.toThrowError(
      'Your publish directory cannot be the same as the base directory of your site. Please check your build settings',
    )
  })

  test<FixtureTestContext>('Should warn if publish dir is not set to Next.js output directory', async (ctx) => {
    await createFixture('simple', ctx)
    await expect(() => runPlugin(ctx, { PUBLISH_DIR: 'public' })).rejects.toThrowError(
      'Your publish directory does not contain expected Next.js build output. Please check your build settings',
    )
  })
  test<FixtureTestContext>('Should not warn if using "out" as publish dir when output is "export"', async (ctx) => {
    await createFixture('output-export', ctx)
    await expect(runPlugin(ctx, { PUBLISH_DIR: 'out' })).resolves.not.toThrow()
  })

  test<FixtureTestContext>('Should not throw when using custom distDir and output is "export', async (ctx) => {
    await createFixture('output-export-custom-dist', ctx)
    await expect(runPlugin(ctx, { PUBLISH_DIR: 'custom-dist' })).resolves.not.toThrow()
  })
})

test<FixtureTestContext>('Should add cache-tags to prerendered app pages', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  const staticFetch1 = await invokeFunction(ctx, { url: '/other' })

  expect(staticFetch1.headers?.['netlify-cache-tag']).toBe(
    '_N_T_/layout,_N_T_/other/layout,_N_T_/other/page,_N_T_/other',
  )
})

test<FixtureTestContext>('index should be normalized within the cacheHandler and have cache-tags', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)
  const index = await invokeFunction(ctx, { url: '/' })
  expect(index.statusCode).toBe(200)
  expect(index.headers?.['netlify-cache-tag']).toBe(
    shouldHaveSlashIndexTagForIndexPage()
      ? '_N_T_/layout,_N_T_/page,_N_T_/,_N_T_/index'
      : '_N_T_/layout,_N_T_/page,_N_T_/',
  )
})

// with 15.0.0-canary.187 and later Next.js no longer produce `stale-while-revalidate` directive
// for permanently cached response
test.skipIf(nextVersionSatisfies('>=15.0.0-canary.187'))<FixtureTestContext>(
  'stale-while-revalidate headers should be normalized to include delta-seconds',
  async (ctx) => {
    await createFixture('simple', ctx)
    await runPlugin(ctx)
    const index = await invokeFunction(ctx, { url: '/' })
    expect(index.headers?.['netlify-cdn-cache-control']).toContain(
      'stale-while-revalidate=31536000, durable',
    )
  },
)

test<FixtureTestContext>('404 responses for PHP pages should be cached indefinitely', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)
  const index = await invokeFunction(ctx, { url: '/admin.php' })
  expect(index.headers?.['netlify-cdn-cache-control'] ?? '').toMatch(
    /\b(?:max-age|s-maxage)=31536000\b.*\bdurable\b/,
  )
})

test<FixtureTestContext>('handlers receive correct site domain', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)
  const index = await invokeFunction(ctx, { url: '/api/url' })
  const data = JSON.parse(index.body)
  const url = new URL(data.url)
  expect(url.hostname).toBe('example.netlify')
})

// adapted from https://github.com/vercel/next.js/blob/bd605245aae4c8545bdd38a597b89ad78ca3d978/test/e2e/app-dir/actions/app-action.test.ts#L119-L127
test<FixtureTestContext>('handlers can add cookies in route handlers with the correct overrides', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)
  const index = await invokeFunction(ctx, { url: '/api/headers' })
  expect(index.headers['content-type']).toEqual('text/custom')
  const setCookieHeader = index.headers['set-cookie']
  expect(setCookieHeader).toContain('bar=bar2; Path=/')
  expect(setCookieHeader).toContain('baz=baz2; Path=/')
  expect(setCookieHeader).toContain('foo=foo1; Path=/')
  expect(setCookieHeader).toContain('test1=value1; Path=/; Secure')
  expect(setCookieHeader).toContain('test2=value2; Path=/handler; HttpOnly')
})

test<FixtureTestContext>("slow NOT cacheable route handler is NOT cached on cdn (dynamic='force-dynamic')", async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  const { invokeFunction } = await loadSandboxedFunction(ctx)

  // there is a side effect of initializing next-server that might impact "random" request/response which can't
  // be forced, so this test attempt its best to trigger a lot of requests in hope it will hit the side effect

  const staggeredInvocationPromises = [] as Promise<ReturnType<typeof invokeFunction>>[]
  for (let delay = 0; delay < 5_000; delay += 100) {
    staggeredInvocationPromises.push(
      new Promise((res) => {
        setTimeout(() => {
          res(invokeFunction({ url: '/api/slow-not-cacheable' }))
        }, delay)
      }),
    )
  }

  const staggeredInvocations = await Promise.all(staggeredInvocationPromises)

  for (const invocation of staggeredInvocations) {
    expect(invocation.statusCode).toBe(200)
    expect(invocation.headers['netlify-cdn-cache-control']).toBeUndefined()
  }
})

test<FixtureTestContext>("slow NOT cacheable route handler reading html files is NOT cached on cdn (dynamic='force-dynamic')", async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  const { invokeFunction } = await loadSandboxedFunction(ctx)

  // there is a side effect of initializing next-server that might impact "random" request/response which can't
  // be forced, so this test attempt its best to trigger a lot of requests in hope it will hit the side effect

  const staggeredInvocationPromises = [] as Promise<ReturnType<typeof invokeFunction>>[]
  for (let delay = 0; delay < 5_000; delay += 100) {
    staggeredInvocationPromises.push(
      new Promise((res) => {
        setTimeout(() => {
          res(invokeFunction({ url: '/api/slow-not-cacheable-with-html-read' }))
        }, delay)
      }),
    )
  }

  const staggeredInvocations = await Promise.all(staggeredInvocationPromises)

  for (const invocation of staggeredInvocations) {
    expect(invocation.statusCode).toBe(200)
    expect(invocation.headers['netlify-cdn-cache-control']).toBeUndefined()
  }
})

test<FixtureTestContext>('cacheable route handler is cached on cdn (revalidate=false / permanent caching)', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  const permanentlyCachedResponse = await invokeFunction(ctx, { url: '/api/cached-permanent' })
  expect(permanentlyCachedResponse.headers['netlify-cdn-cache-control']).toBe(
    // adapter mode passes on Next's own cache-control, like for pages
    process.env.NETLIFY_NEXT_EXPERIMENTAL_ADAPTER
      ? 's-maxage=31536000, durable'
      : 's-maxage=31536000, stale-while-revalidate=31536000, durable',
  )
})

test<FixtureTestContext>('purge API is not used when unstable_cache cache entry gets stale', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  // set the NETLIFY_PURGE_API_TOKEN to get pass token check and allow fetch call to be made
  vi.stubEnv('NETLIFY_PURGE_API_TOKEN', 'mock')

  const page1 = await invokeFunction(ctx, {
    url: '/unstable_cache',
  })
  const data1 = load(page1.body)('pre').text()

  // allow for cache entry to get stale
  await new Promise((res) => setTimeout(res, 2000))

  const page2 = await invokeFunction(ctx, {
    url: '/unstable_cache',
  })
  const data2 = load(page2.body)('pre').text()

  const page3 = await invokeFunction(ctx, {
    url: '/unstable_cache',
  })
  const data3 = load(page3.body)('pre').text()

  expect(purgeAPI, 'Purge API should not be hit').toHaveBeenCalledTimes(0)
  expect(
    data2,
    'Should use stale cache entry for current request and invalidate it in background',
  ).toBe(data1)
  expect(data3, 'Should use updated cache entry').not.toBe(data2)
})

test<FixtureTestContext>('cacheable route handler is cached on cdn (revalidate=15)', async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  // build output is fresh as of the build (see prerendered.ts), so the prerendered response is
  // already cacheable with the route's revalidate
  const firstTimeCachedResponse = await invokeFunction(ctx, { url: '/api/cached-revalidate' })
  expect(firstTimeCachedResponse.headers['netlify-cdn-cache-control']).toMatch(
    /(max-age|s-maxage)=15, stale-while-revalidate=\d+, durable/,
  )

  const secondTimeCachedResponse = await invokeFunction(ctx, { url: '/api/cached-revalidate' })
  expect(secondTimeCachedResponse.headers['netlify-cdn-cache-control']).toMatch(
    /(max-age|s-maxage)=15, stale-while-revalidate=\d+, durable/,
  )
})

describe('CDN cache headers for 404 responses', () => {
  test<FixtureTestContext>('non-existing page (no matching route)', async (ctx) => {
    await createFixture('simple', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, { url: '/non-existing' })
    expect(response.statusCode).toBe(404)
    if (isAdapterMode) {
      // adapter mode deliberately keeps the prerendered not-found page's own cache headers, so
      // every bot probe doesn't invoke the function (see `finalize.ts`)
      expect(response.headers['netlify-cdn-cache-control']).toBe('s-maxage=31536000, durable')
      return
    }
    // https://github.com/vercel/next.js/pull/66674 made changes to returned cache-control header,
    // before that 404 page would have `private` directive, after that (14.2.4 and canary.24) it
    // would not ... and then https://github.com/vercel/next.js/pull/69802 changed it back again
    // (14.2.10 and canary.147)
    const shouldHavePrivateDirective = nextVersionSatisfies(
      '<14.2.4 || >=14.2.10 <15.0.0-canary.24 || >=15.0.0-canary.147',
    )
    expect(response.headers['netlify-cdn-cache-control']).toBe(
      `${shouldHavePrivateDirective ? 'private, ' : ''}no-cache, no-store, max-age=0, must-revalidate, durable`,
    )
  })

  test<FixtureTestContext>('page calling notFound() is cached permanently', async (ctx) => {
    await createFixture('simple', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, { url: '/route-resolves-to-not-found' })
    expect(response.statusCode).toBe(404)
    expect(response.headers['netlify-cdn-cache-control']).toMatch(
      nextVersionSatisfies('>=15.0.0-canary.187')
        ? /(max-age|s-maxage)=31536000, durable/
        : 's-maxage=31536000, stale-while-revalidate=31536000, durable',
    )
  })
})

// next.config.js rewrites and redirects to a cacheable page used to let the CDN serve a cached RSC
// payload for a regular HTML navigation (and vice versa). The responses must stay cacheable and
// tell the CDN to vary on the RSC request headers.
describe('RSC cache poisoning: next.config.js rewrite/redirect to a cacheable page', () => {
  for (const { label, url } of [
    { label: 'rewrite source', url: '/config-rewrite/source' },
    { label: 'redirect destination', url: '/config-redirect/dest' },
  ]) {
    test<FixtureTestContext>(`${label} RSC and HTML responses are cacheable and vary on RSC request headers`, async (ctx) => {
      await createFixture('simple', ctx)
      await runPlugin(ctx)

      const rscResponse = await invokeFunctionAsRSCRequest(ctx, { url })
      expect(rscResponse.statusCode).toBe(200)
      expect(rscResponse.headers['content-type']).toMatch(/text\/x-component/)
      expect(rscResponse.headers['netlify-cdn-cache-control']).toMatch(
        /(max-age|s-maxage)=31536000/,
      )
      expect(getNetlifyVaryHeaderNames(rscResponse.headers)).toContain('rsc')

      const htmlResponse = await invokeFunction(ctx, { url })
      expect(htmlResponse.statusCode).toBe(200)
      expect(htmlResponse.headers['content-type']).toMatch(/text\/html/)
      expect(htmlResponse.headers['netlify-cdn-cache-control']).toMatch(
        /(max-age|s-maxage)=31536000/,
      )
      expect(getNetlifyVaryHeaderNames(htmlResponse.headers)).toContain('rsc')
    })
  }
})

// there's a bug where requests accept-encoding header
// result in corrupted bodies
// while that bug stands, we want to ignore accept-encoding
test<FixtureTestContext>('rewrites to external addresses dont use compression', async (ctx) => {
  // Since next@16.3.0-canary.98 external rewrites are proxied with `httpxy` instead of the
  // vendored `http-proxy`. `httpxy` only writes the proxied request once the outgoing socket
  // emits "connect", while msw's `MockHttpSocket` only leaves the connecting state after it
  // parsed that request - so the two deadlock and the request never completes. This test hits
  // a real external host and doesn't need any of the msw handlers, so turn interception off.
  server.close()
  onTestFinished(() => {
    // Next's `node-environment-baseline` installs a lazy `globalThis.WebSocket` getter that
    // requires `next/dist/compiled/ws` (not part of the bundled handler), and msw's WebSocket
    // interceptor *reads* that global on `listen()`. Assigning first hits the getter's `set`
    // trap, which replaces it with a plain value, so `listen()` never triggers the require.
    globalThis.WebSocket = nativeWebSocket
    server.listen()
  })

  await createFixture('simple', ctx)
  await runPlugin(ctx)

  const page = await invokeFunction(ctx, {
    url: '/rewrite-no-basepath',
    headers: { 'accept-encoding': 'gzip' },
  })
  expect(page.headers).not.toHaveProperty('content-length')
  expect(page.headers).not.toHaveProperty('transfer-encoding')
  expect(page.headers['content-encoding']).toBe('gzip')
  expect(gunzipSync(page.bodyBuffer).toString('utf-8')).toContain('<title>Example Domain</title>')
})

test.skipIf(
  process.env.NEXT_VERSION !== 'canary' && nextVersionSatisfies('<16.0.0'),
)<FixtureTestContext>('Test that a simple next app with PPR is working', async (ctx) => {
  await createFixture('ppr', ctx)
  await runPlugin(ctx)

  // check if the blob entries were successfully set on the build plugin
  const blobEntries = await getBlobEntries(ctx)
  expect(blobEntries.map(({ key }) => decodePageBlobKey(key)).sort()).toEqual(
    [
      shouldHaveAppRouterNotFoundInPrerenderManifest() ? undefined : '/404',
      isExperimentalPPRHardDeprecated() ? undefined : '/static-params/[id]',
      shouldHaveAppRouterGlobalErrorInPrerenderManifest() ? '/_global-error' : undefined,
      shouldHaveAppRouterNotFoundInPrerenderManifest() && !isAdapterMode
        ? '/_not-found'
        : undefined,
      '/dynamic-params/[id]',
      '/index',
      '/static-params/1',
      '/static-params/2',
      '/static-params/[id]',
      // adapter mode publishes static HTML to the CDN instead of blobs
      ...(isAdapterMode ? [] : ['404.html', '500.html']),
    ].filter(Boolean),
  )

  // test the function call
  const home = await invokeFunction(ctx)
  expect(home.statusCode).toBe(200)
  expect(load(home.body)('h1').text()).toBe('Home')

  const res1 = await invokeFunction(ctx, { url: '/static-params/1' })
  expect(res1.statusCode).toBe(200)
  expect(load(res1.body)('h1').text()).toBe('Dynamic Page (static params): 1')

  const res2 = await invokeFunction(ctx, { url: '/static-params/3' })
  expect(res2.statusCode).toBe(200)
  expect(load(res2.body)('h1').text()).toBe('Dynamic Page (static params): 3')

  const res3 = await invokeFunction(ctx, { url: '/dynamic-params/123' })
  expect(res3.statusCode).toBe(200)
  // on this page, the `await params` is in a Suspense boundary
  expect(load(res3.body)('body').text()).toContain('loading...')
})

// setup for this test only works with webpack builds due to usage of ` __non_webpack_require__` to avoid bundling a file
test.skipIf(hasDefaultTurbopackBuilds())<FixtureTestContext>(
  'can require CJS module that is not bundled',
  async (ctx) => {
    await createFixture('simple', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, { url: '/api/cjs-file-with-js-extension' })

    expect(response.statusCode).toBe(200)

    const parsedBody = JSON.parse(response.body)

    expect(parsedBody.notBundledCJSModule.isBundled).toEqual(false)
    expect(parsedBody.bundledCJSModule.isBundled).toEqual(true)
  },
)

// below version check is not exact (not located exactly when, but Next.js had a bug for prerender pages that should redirect would not work correctly)
// currently only know that 13.5.1 and 14.2.35 doesn't have correct response (either not a 307 or completely missing 'location' header), while 15.5.9 has 307 response with location header
test.skipIf(nextVersionSatisfies('<15.0.0'))<FixtureTestContext>(
  `app router page that uses next/navigation#redirect works when page is prerendered`,
  async (ctx) => {
    await createFixture('simple', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, { url: `/app-redirect/prerendered` })

    expect(response.statusCode).toBe(307)
    expect(response.headers['location']).toBe('/app-redirect/dest')
  },
)

test<FixtureTestContext>(`app router page in a route group with dynamicParams = false serves prerendered page`, async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  const prerendered = await invokeFunction(ctx, { url: `/grouped/prerendered` })
  expect(prerendered.statusCode).toBe(200)
  expect(load(prerendered.body)('h1').text()).toBe('Grouped prerendered')

  const notPrerendered = await invokeFunction(ctx, { url: `/grouped/not-prerendered` })
  expect(notPrerendered.statusCode).toBe(404)
})

test<FixtureTestContext>(`app router page in a route group with a parallel slot and dynamicParams = false serves prerendered page`, async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  const prerendered = await invokeFunction(ctx, { url: `/slotted/prerendered` })
  expect(prerendered.statusCode).toBe(200)
  expect(load(prerendered.body)('h1').text()).toBe('Slotted prerendered')
  expect(load(prerendered.body)('p').text()).toBe('Extra slot')

  const notPrerendered = await invokeFunction(ctx, { url: `/slotted/not-prerendered` })
  expect(notPrerendered.statusCode).toBe(404)
})

test<FixtureTestContext>(`app router page that uses next/navigation#redirect works when page is NOT prerendered`, async (ctx) => {
  await createFixture('simple', ctx)
  await runPlugin(ctx)

  const response = await invokeFunction(ctx, { url: `/app-redirect/non-prerendered` })

  expect(response.statusCode).toBe(307)
  expect(response.headers['location']).toBe('/app-redirect/dest')
})

describe('next patching', async () => {
  const { cp: originalCp, appendFile } = (await vi.importActual(
    'node:fs/promises',
  )) as typeof import('node:fs/promises')

  const { version: nextVersion } = createRequire(
    `${getFixtureSourceDirectory('simple')}/:internal:`,
  )('next/package.json')

  beforeAll(() => {
    process.env.NETLIFY_NEXT_FORCE_APPLY_ONGOING_PATCHES = 'true'
  })

  afterAll(() => {
    delete process.env.NETLIFY_NEXT_FORCE_APPLY_ONGOING_PATCHES
  })

  beforeEach(() => {
    mockedCp.mockClear()
    mockedCp.mockRestore()
  })

  test<FixtureTestContext>(`expected patches are applied and used (next version: "${nextVersion}")`, async (ctx) => {
    const patches = getPatchesToApply(nextVersion)

    await createFixture('simple', ctx)

    const fieldNamePrefix = `TEST_${Date.now()}`

    mockedCp.mockImplementation(async (...args) => {
      const returnValue = await originalCp(...args)
      if (typeof args[1] === 'string') {
        for (const patch of patches) {
          if (args[1].includes(join(patch.nextModule))) {
            // we append something to assert that patch file was actually used
            await appendFile(
              args[1],
              `;globalThis['${fieldNamePrefix}_${patch.nextModule}'] = 'patched'`,
            )
          }
        }
      }

      return returnValue
    })

    await runPlugin(ctx)

    // patched files was not used before function invocation
    for (const patch of patches) {
      expect(globalThis[`${fieldNamePrefix}_${patch.nextModule}`]).not.toBeDefined()
    }

    const home = await invokeFunction(ctx)
    // make sure the function does work
    expect(home.statusCode).toBe(200)
    expect(load(home.body)('h1').text()).toBe('Home')

    let shouldUpdateUpperBoundMessage = ''

    // file was used during function invocation
    for (const patch of patches) {
      expect(globalThis[`${fieldNamePrefix}_${patch.nextModule}`]).toBe('patched')

      if (patch.ongoing && !prerelease(nextVersion) && gt(nextVersion, patch.maxStableVersion)) {
        shouldUpdateUpperBoundMessage += `Ongoing ${shouldUpdateUpperBoundMessage ? '\n' : ''}"${patch.nextModule}" patch still works on "${nextVersion}" which is higher than currently set maxStableVersion ("${patch.maxStableVersion}"). Update maxStableVersion in "src/build/content/server.ts" for this patch to at least "${nextVersion}".`
      }
    }

    if (shouldUpdateUpperBoundMessage) {
      expect.fail(shouldUpdateUpperBoundMessage)
    }
  })
})
