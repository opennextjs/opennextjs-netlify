import { load } from 'cheerio'
import { getLogger } from 'lambda-local'
import { v4 } from 'uuid'
import { beforeEach, expect, test, vi } from 'vitest'
import { type FixtureTestContext } from '../utils/contexts.js'
import {
  createFixture,
  invokeFunction,
  invokeSandboxedFunction,
  runPlugin,
} from '../utils/fixture.js'
import {
  encodeBlobKeyForRoute,
  generateRandomObjectID,
  getBlobServerGets,
  isAdapterMode,
  pageBlobKey,
  startMockBlobStore,
  trackBlobServerGetsForKey,
} from '../utils/helpers.js'
import { TAG_REVALIDATION_MARKER_KEY } from '../../src/run/handlers/tags-handler.cjs'
import { nextVersionSatisfies } from '../utils/next-version-helpers.mjs'

function isTagManifest(key: string) {
  return key.startsWith('_N_T_')
}

expect.extend({
  toBeDistinct(received: string[]) {
    const { isNot } = this
    const pass = new Set(received).size === received.length
    return {
      pass,
      message: () => `${received} is${isNot ? ' not' : ''} array with distinct values`,
    }
  },
})

interface CustomMatchers<R = unknown> {
  toBeDistinct(): R
}

declare module 'vitest' {
  interface Assertion<T = any> extends CustomMatchers<T> {}
}

// Disable the verbose logging of the lambda-local runtime
getLogger().level = 'alert'

beforeEach<FixtureTestContext>(async (ctx) => {
  // set for each test a new deployID and siteID
  ctx.deployID = generateRandomObjectID()
  ctx.siteID = v4()
  vi.stubEnv('SITE_ID', ctx.siteID)
  vi.stubEnv('DEPLOY_ID', ctx.deployID)
  vi.stubEnv('NETLIFY_PURGE_API_TOKEN', 'fake-token')
  // hide debug logs in tests
  // vi.spyOn(console, 'debug').mockImplementation(() => {})

  await startMockBlobStore(ctx)
})

test<FixtureTestContext>('should revalidate a route by tag', async (ctx) => {
  await createFixture('server-components', ctx)
  await runPlugin(ctx)

  expect(
    await ctx.blobStore.get(
      isAdapterMode
        ? pageBlobKey('/static-fetch-1')
        : encodeBlobKeyForRoute({ route: '/static-fetch-1', kind: 'APP_PAGE' }),
    ),
  ).not.toBeNull()

  ctx.blobServerOnRequestSpy.mockClear()
  const markerGets = trackBlobServerGetsForKey(ctx, TAG_REVALIDATION_MARKER_KEY)

  // test the function call
  const post1 = await invokeFunction(ctx, { url: '/static-fetch-1' })
  const post1Date = load(post1.body)('[data-testid="date-now"]').text()
  const post1Quote = load(post1.body)('[data-testid="quote"]').text()
  expect(post1.statusCode).toBe(200)
  expect(load(post1.body)('h1').text()).toBe('Hello, Static Fetch 1')
  expect(post1.headers, 'a cache hit on the first invocation of a prerendered page').toEqual(
    expect.objectContaining({
      'cache-status': expect.stringMatching(/"Next.js"; hit/),
      'netlify-cdn-cache-control': nextVersionSatisfies('>=15.0.0-canary.187')
        ? expect.stringMatching(/(max-age|s-maxage)=31536000, durable/)
        : 's-maxage=31536000, stale-while-revalidate=31536000, durable',
    }),
  )

  expect(
    getBlobServerGets(ctx, isTagManifest),
    `expected tag manifests to be retrieved at most once per tag`,
  ).toBeDistinct()
  expect(markerGets(), 'no revalidation happened yet, so the marker is read').toBe(1)
  ctx.blobServerOnRequestSpy.mockClear()

  const revalidate = await invokeFunction(ctx, { url: '/api/on-demand-revalidate/tag' })
  expect(revalidate.statusCode).toBe(200)
  expect(JSON.parse(revalidate.body)).toEqual({ revalidated: true, now: expect.any(String) })

  // it does not wait for the revalidation
  await new Promise<void>((resolve) => setTimeout(resolve, 100))

  ctx.blobServerOnRequestSpy.mockClear()

  const post2 = await invokeFunction(ctx, { url: '/static-fetch-1' })
  const post2Date = load(post2.body)('[data-testid="date-now"]').text()
  const post2Quote = load(post2.body)('[data-testid="quote"]').text()
  expect(post2.statusCode).toBe(200)
  expect(load(post2.body)('h1').text()).toBe('Hello, Static Fetch 1')
  expect(post2.headers, 'a cache miss on the on demand revalidated page').toEqual(
    expect.objectContaining({
      'cache-status': '"Next.js"; fwd=miss',
      'netlify-cdn-cache-control': nextVersionSatisfies('>=15.0.0-canary.187')
        ? expect.stringMatching(/(max-age|s-maxage)=31536000, durable/)
        : 's-maxage=31536000, stale-while-revalidate=31536000, durable',
    }),
  )
  expect(post2Date).not.toBe(post1Date)
  expect(post2Quote).not.toBe(post1Quote)

  expect(
    getBlobServerGets(ctx, isTagManifest),
    `expected tag manifests to be retrieved at most once per tag`,
  ).toBeDistinct()
  ctx.blobServerOnRequestSpy.mockClear()

  // it does not wait for the cache.set so we have to manually wait here until the blob storage got populated
  await new Promise<void>((resolve) => setTimeout(resolve, 100))

  const post3 = await invokeFunction(ctx, { url: '/static-fetch-1' })
  const post3Date = load(post3.body)('[data-testid="date-now"]').text()
  const post3Quote = load(post3.body)('[data-testid="quote"]').text()
  expect(post3.statusCode).toBe(200)
  expect(load(post3.body)('h1').text()).toBe('Hello, Static Fetch 1')
  expect(post3.headers, 'a cache hit on the revalidated and regenerated page').toEqual(
    expect.objectContaining({
      'cache-status': expect.stringMatching(/"Next.js"; hit/),
      'netlify-cdn-cache-control': nextVersionSatisfies('>=15.0.0-canary.187')
        ? expect.stringMatching(/(max-age|s-maxage)=31536000, durable/)
        : 's-maxage=31536000, stale-while-revalidate=31536000, durable',
    }),
  )
  expect(post3Date).toBe(post2Date)
  expect(post3Quote).toBe(post2Quote)

  expect(
    getBlobServerGets(ctx, isTagManifest),
    `expected tag manifests to be retrieved at most once per tag`,
  ).toBeDistinct()
  ctx.blobServerOnRequestSpy.mockClear()

  const revalidate2 = await invokeFunction(ctx, { url: '/api/on-demand-revalidate/tag' })
  expect(revalidate2.statusCode).toBe(200)
  expect(JSON.parse(revalidate2.body)).toEqual({ revalidated: true, now: expect.any(String) })

  // it does not wait for the revalidation
  await new Promise<void>((resolve) => setTimeout(resolve, 100))

  ctx.blobServerOnRequestSpy.mockClear()

  const post4 = await invokeFunction(ctx, { url: '/static-fetch-1' })
  const post4Date = load(post4.body)('[data-testid="date-now"]').text()
  const post4Quote = load(post4.body)('[data-testid="quote"]').text()
  expect(post4.statusCode).toBe(200)
  expect(load(post4.body)('h1').text()).toBe('Hello, Static Fetch 1')
  expect(post4.headers, 'a cache miss on the on demand revalidated page').toEqual(
    expect.objectContaining({
      'cache-status': '"Next.js"; fwd=miss',
      'netlify-cdn-cache-control': nextVersionSatisfies('>=15.0.0-canary.187')
        ? expect.stringMatching(/(max-age|s-maxage)=31536000, durable/)
        : 's-maxage=31536000, stale-while-revalidate=31536000, durable',
    }),
  )
  expect(post4Date).not.toBe(post3Date)
  expect(post4Quote).not.toBe(post3Quote)

  expect(
    getBlobServerGets(ctx, isTagManifest),
    `expected tag manifests to be retrieved at most once per tag`,
  ).toBeDistinct()
  ctx.blobServerOnRequestSpy.mockClear()

  expect(
    markerGets(),
    'this process wrote the marker when revalidating, so it should not read it afterwards',
  ).toBe(1)
})

test<FixtureTestContext>('should read the tag revalidation marker only once per process after another process revalidated a tag', async (ctx) => {
  await createFixture('server-components', ctx)
  await runPlugin(ctx)

  const markerGets = trackBlobServerGetsForKey(ctx, TAG_REVALIDATION_MARKER_KEY)

  await invokeFunction(ctx, { url: '/static-fetch-1' })
  expect(markerGets(), 'no revalidation happened yet, so the marker is read').toBe(1)

  // revalidate in a separate process, so this process can only learn about the marker by reading it
  const revalidate = await invokeSandboxedFunction(ctx, { url: '/api/on-demand-revalidate/tag' })
  expect(revalidate.statusCode).toBe(200)
  await new Promise<void>((resolve) => setTimeout(resolve, 100))
  const markerGetsBeforeRequestsAfterRevalidation = markerGets()

  const post2 = await invokeFunction(ctx, { url: '/static-fetch-1' })
  expect(post2.headers['cache-status'], 'a cache miss on the on demand revalidated page').toBe(
    '"Next.js"; fwd=miss',
  )
  await new Promise<void>((resolve) => setTimeout(resolve, 100))
  await invokeFunction(ctx, { url: '/static-fetch-1' })
  await invokeFunction(ctx, { url: '/static-fetch-1' })

  expect(
    markerGets() - markerGetsBeforeRequestsAfterRevalidation,
    'the marker is read once, after that the process knows it exists',
  ).toBe(1)
})

// https://github.com/opennextjs/opennextjs-netlify/issues/3536
test.skipIf(!nextVersionSatisfies('>=16.0.0-alpha.0'))<FixtureTestContext>(
  'CDN SWR background revalidation regenerates tag-stale page with long revalidate',
  async (ctx) => {
    await createFixture('server-components', ctx)
    await runPlugin(ctx)

    const url = '/static-fetch-long-revalidate'

    // prerendered entries with revalidate are seeded as stale, so first request regenerates the page
    await invokeFunction(ctx, { url })
    await new Promise<void>((resolve) => setTimeout(resolve, 100))

    const post1 = await invokeFunction(ctx, { url })
    const post1Date = load(post1.body)('[data-testid="date-now"]').text()
    expect(post1.statusCode).toBe(200)
    expect(post1.headers['cache-status']).toMatch(/"Next.js"; hit$/)

    const revalidate = await invokeFunction(ctx, {
      url: '/api/on-demand-revalidate/tag?tag=long-revalidate&profile=max',
    })
    expect(revalidate.statusCode).toBe(200)
    await new Promise<void>((resolve) => setTimeout(resolve, 100))

    const post2 = await invokeFunction(ctx, {
      url,
      headers: { 'netlify-invocation-source': 'background-revalidation' },
    })
    const post2Date = load(post2.body)('[data-testid="date-now"]').text()
    expect(post2.statusCode).toBe(200)
    expect(
      post2.headers['cache-status'],
      'background revalidation does not reuse stale-by-tags entry',
    ).toBe('"Next.js"; fwd=miss')
    expect(post2Date).not.toBe(post1Date)

    await new Promise<void>((resolve) => setTimeout(resolve, 100))

    const post3 = await invokeFunction(ctx, { url })
    expect(post3.statusCode).toBe(200)
    expect(post3.headers['cache-status']).toMatch(/"Next.js"; hit$/)
    expect(load(post3.body)('[data-testid="date-now"]').text()).toBe(post2Date)
  },
)

test.skipIf(!nextVersionSatisfies('>=16.0.0-alpha.0'))<FixtureTestContext>(
  'revalidateTag with expiration serves stale responses that are not cached on CDN until expiration',
  async (ctx) => {
    await createFixture('server-components', ctx)
    await runPlugin(ctx)

    const url = '/static-fetch-1'
    const permanentCdnCacheControl = /(max-age|s-maxage)=31536000, durable/

    const fresh = await invokeFunction(ctx, { url })
    const freshDate = load(fresh.body)('[data-testid="date-now"]').text()
    expect(fresh.statusCode).toBe(200)
    expect(fresh.headers['cache-status']).toMatch(/"Next.js"; hit$/)
    expect(fresh.headers['netlify-cdn-cache-control']).toMatch(permanentCdnCacheControl)

    // 1. revalidate with expiration far in the future: entries are stale, but can still be served
    const revalidateBeforeExpiration = await invokeFunction(ctx, {
      url: '/api/on-demand-revalidate/tag?tag=collection&expire=60',
    })
    expect(revalidateBeforeExpiration.statusCode).toBe(200)
    await new Promise<void>((resolve) => setTimeout(resolve, 100))

    const stale = await invokeFunction(ctx, { url })
    expect(stale.statusCode).toBe(200)
    expect(stale.headers['cache-status']).toBe('"Next.js"; hit; fwd=stale')
    expect(
      stale.headers['netlify-cdn-cache-control'],
      'stale response must not be cached on CDN',
    ).toBe('public, max-age=0, must-revalidate, durable')
    expect(load(stale.body)('[data-testid="date-now"]').text()).toBe(freshDate)

    // the stale request regenerated the page in the background
    await new Promise<void>((resolve) => setTimeout(resolve, 100))
    const regenerated = await invokeFunction(ctx, { url })
    const regeneratedDate = load(regenerated.body)('[data-testid="date-now"]').text()
    expect(regenerated.statusCode).toBe(200)
    expect(regenerated.headers['cache-status']).toMatch(/"Next.js"; hit$/)
    expect(regenerated.headers['netlify-cdn-cache-control']).toMatch(permanentCdnCacheControl)
    expect(regeneratedDate).not.toBe(freshDate)

    // 2. revalidate with a short expiration and wait for it to pass: stale entries can't be served
    const revalidateWithShortExpiration = await invokeFunction(ctx, {
      url: '/api/on-demand-revalidate/tag?tag=collection&expire=1',
    })
    expect(revalidateWithShortExpiration.statusCode).toBe(200)
    await new Promise<void>((resolve) => setTimeout(resolve, 1500))

    const expired = await invokeFunction(ctx, { url })
    expect(expired.statusCode).toBe(200)
    expect(expired.headers['cache-status']).toBe('"Next.js"; fwd=miss')
    expect(expired.headers['netlify-cdn-cache-control']).toMatch(permanentCdnCacheControl)
    expect(load(expired.body)('[data-testid="date-now"]').text()).not.toBe(regeneratedDate)
  },
)
