import { load } from 'cheerio'
import glob from 'fast-glob'
import { getLogger } from 'lambda-local'
import { http, passthrough } from 'msw'
import { setupServer } from 'msw/node'
import { existsSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { v4 } from 'uuid'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { type FixtureTestContext } from '../utils/contexts.js'
import {
  cdnHandler,
  createFixture,
  invokeFunction,
  runPlugin,
  runPluginStep,
} from '../utils/fixture.js'
import {
  decodeBlobKeyToRoute,
  decodePageBlobKey,
  encodeBlobKeyForRoute,
  generateRandomObjectID,
  getBlobEntries,
  isAdapterMode,
  startMockBlobStore,
} from '../utils/helpers.js'
import { nextVersionSatisfies } from '../utils/next-version-helpers.mjs'

// Disable the verbose logging of the lambda-local runtime
getLogger().level = 'alert'

const server = setupServer(
  cdnHandler,
  http.all(/.*/, () => passthrough()),
)
// the runtime's ESM named imports of `node:https` only see msw's patch once synced
beforeAll(() => {
  server.listen()
  syncBuiltinESMExports()
})
afterAll(() => {
  server.close()
  syncBuiltinESMExports()
})

beforeEach<FixtureTestContext>(async (ctx) => {
  // set for each test a new deployID and siteID
  ctx.deployID = generateRandomObjectID()
  ctx.siteID = v4()
  vi.stubEnv('DEPLOY_ID', ctx.deployID)
  // hide debug logs in tests
  // vi.spyOn(console, 'debug').mockImplementation(() => {})

  await startMockBlobStore(ctx)
})

test<FixtureTestContext>('requesting a non existing page route that needs to be fetched from the CDN', async (ctx) => {
  await createFixture('page-router', ctx)
  await runPlugin(ctx)

  // `decodePageBlobKey` maps a (possibly route-scoped or prerender group) key back to its route. The
  // long product route's on-disk key is truncated and ends in a hash, so only its prefix survives —
  // we match it separately and assert the rest exactly.
  const routes = (await getBlobEntries(ctx)).map(({ key }) => decodePageBlobKey(key))
  const longProductRoute = routes.find((route) => route.startsWith('/products/an-incr'))
  expect(longProductRoute).toBeDefined()
  expect(routes.filter((route) => route !== longProductRoute).sort()).toEqual(
    [
      '/fallback-true/[slug]',
      '/fallback-true/prerendered',
      // prerender groups are keyed by the output's pathname as is
      isAdapterMode
        ? '/index/account'
        : decodeBlobKeyToRoute(encodeBlobKeyForRoute({ route: '/index/account', kind: 'PAGES' })),
      '/products/prerendered',
      '/products/プリレンダリング',
      '/products/事前レンダリング,test',
      // the adapter output has a prerender (404.html) for the `notFound: true` page
      isAdapterMode ? '/static/not-found' : undefined,
      '/static/revalidate-automatic',
      '/static/revalidate-manual',
      '/static/revalidate-slow',
      '/static/revalidate-slow-data',
      // adapter mode: static HTML is on the CDN, fallbacks in their prerender group
      ...(isAdapterMode
        ? []
        : ['404.html', '500.html', 'fallback-true/[slug].html', 'static/fully-static.html']),
    ].filter(Boolean),
  )

  // test that it should request the 404.html file
  const call1 = await invokeFunction(ctx, { url: 'static/revalidate-not-existing' })
  expect(call1.statusCode).toBe(404)
  expect(load(call1.body)('p').text()).toBe('Custom 404 page')

  if (process.env.NETLIFY_NEXT_EXPERIMENTAL_ADAPTER) {
    // The 404 page is build output that only a deploy can change, so it is served with the static
    // file's cache headers rather than re-rendered per request (see `cache 404s`).
    expect(call1.headers, 'a cache hit on the first invocation of a prerendered page').toEqual(
      expect.objectContaining({
        'netlify-cdn-cache-control': 'max-age=31536000, durable',
      }),
    )
  } else {
    // https://github.com/vercel/next.js/pull/69802 made changes to returned cache-control header,
    // after that (14.2.10 and canary.147) 404 pages would have `private` directive, before that it
    // would not
    const shouldHavePrivateDirective = nextVersionSatisfies('^14.2.10 || >=15.0.0-canary.147')
    expect(call1.headers, 'a cache hit on the first invocation of a prerendered page').toEqual(
      expect.objectContaining({
        'netlify-cdn-cache-control':
          (shouldHavePrivateDirective ? 'private, ' : '') +
          'no-cache, no-store, max-age=0, must-revalidate, durable',
      }),
    )
  }
})

test<FixtureTestContext>('linked static resources are placed in correct place in publish directory (no basePath)', async (ctx) => {
  await createFixture('simple', ctx)
  const {
    constants: { PUBLISH_DIR },
  } = await runPlugin(ctx)

  const publishDirAfterBuild = (
    await glob('**/*', { cwd: join(ctx.cwd, PUBLISH_DIR), dot: true, absolute: true })
  ).sort()

  await runPluginStep(ctx, 'onPostBuild')

  // fetch index page
  const call1 = await invokeFunction(ctx, { url: '/' })
  expect(call1.statusCode).toBe(200)

  const document = load(call1.body)

  // collect linked resources - those should
  // contain scripts and an image (can contain duplicates)
  const resourcesPaths = [
    ...Array.from(document('script[src]')).map((elem) => {
      return elem.attribs.src
    }),
    ...Array.from(document('link[href]:not([rel="expect"])')).map((elem) => {
      return elem.attribs.href
    }),
    ...Array.from(document('img[src]')).map((elem) => {
      return elem.attribs.src
    }),
  ]

  // To make sure test works as expected, we will check if we found
  // at least one script and one image
  expect(resourcesPaths.find((path) => path.endsWith('.js'))).not.toBeUndefined()
  expect(resourcesPaths.find((path) => path.endsWith('.jpg'))).not.toBeUndefined()

  // check if linked resources are accessible in publish dir in expected locations
  for (const path of resourcesPaths) {
    expect(existsSync(join(ctx.cwd, PUBLISH_DIR, path))).toBe(true)
  }

  // check if we restore publish dir to its original state
  await runPluginStep(ctx, 'onEnd')
  expect(
    (await glob('**/*', { cwd: join(ctx.cwd, PUBLISH_DIR), dot: true, absolute: true })).sort(),
  ).toEqual(publishDirAfterBuild)
})

test<FixtureTestContext>('linked static resources are placed in correct place in publish directory (with basePath)', async (ctx) => {
  await createFixture('base-path', ctx)
  const {
    constants: { PUBLISH_DIR },
  } = await runPlugin(ctx)

  console.log(PUBLISH_DIR)
  const publishDirAfterBuild = (
    await glob('**/*', { cwd: join(ctx.cwd, PUBLISH_DIR), dot: true, absolute: true })
  ).sort()

  await runPluginStep(ctx, 'onPostBuild')

  // fetch index page
  const call1 = await invokeFunction(ctx, { url: 'base/path' })
  expect(call1.statusCode).toBe(200)

  const document = load(call1.body)

  // collect linked resources - those should
  // contain scripts and an image (can contain duplicates because of preload links)
  const resourcesPaths = [
    ...Array.from(document('script[src]')).map((elem) => {
      return elem.attribs.src
    }),
    ...Array.from(document('link[href]:not([rel="expect"])')).map((elem) => {
      return elem.attribs.href
    }),
    ...Array.from(document('img[src]')).map((elem) => {
      return elem.attribs.src
    }),
  ]

  // To make sure test works as expected, we will check if we found
  // at least one script and one image
  expect(resourcesPaths.find((path) => path.endsWith('.js'))).not.toBeUndefined()
  expect(resourcesPaths.find((path) => path.endsWith('.jpg'))).not.toBeUndefined()

  // check if linked resources are accessible in publish dir in expected locations
  for (const path of resourcesPaths) {
    expect(existsSync(join(ctx.cwd, PUBLISH_DIR, path))).toBe(true)
  }
  // check if we restore publish dir to its original state
  await runPluginStep(ctx, 'onEnd')
  expect(
    (await glob('**/*', { cwd: join(ctx.cwd, PUBLISH_DIR), dot: true, absolute: true })).sort(),
  ).toEqual(publishDirAfterBuild)
})
