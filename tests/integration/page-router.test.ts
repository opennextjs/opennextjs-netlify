import { load } from 'cheerio'
import { getLogger } from 'lambda-local'
import { HttpResponse, http, passthrough } from 'msw'
import { setupServer } from 'msw/node'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { platform } from 'node:process'
import { v4 } from 'uuid'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { type FixtureTestContext } from '../utils/contexts.js'
import { createFixture, invokeFunction, runPlugin } from '../utils/fixture.js'
import {
  encodeBlobKeyForRoute,
  generateRandomObjectID,
  getPageHtml,
  isAdapterMode,
  pageBlobKey,
  startMockBlobStore,
  trackBlobServerGetsForKey,
} from '../utils/helpers.js'
import { TAG_REVALIDATION_MARKER_KEY } from '../../src/run/handlers/tags-handler.cjs'
import { hasDefaultTurbopackBuilds, nextVersionSatisfies } from '../utils/next-version-helpers.mjs'

// Disable the verbose logging of the lambda-local runtime
getLogger().level = 'alert'
let server: ReturnType<typeof setupServer>

beforeAll(() => {
  // Enable API mocking before tests.
  // mock just api.netlify.com/api/v1/purge
  // and passthrough everything else
  server = setupServer(
    http.post('https://api.netlify.com/api/v1/purge', () => {
      return HttpResponse.json({})
    }),
    http.all(/.*/, () => passthrough()),
  )

  server.listen()
})

beforeEach<FixtureTestContext>(async (ctx) => {
  // set for each test a new deployID and siteID
  ctx.deployID = generateRandomObjectID()
  ctx.siteID = v4()
  vi.stubEnv('SITE_ID', ctx.siteID)
  vi.stubEnv('DEPLOY_ID', ctx.deployID)
  vi.stubEnv('NETLIFY_PURGE_API_TOKEN', 'fake-token')
  // hide debug logs in tests
  vi.spyOn(console, 'debug').mockImplementation(() => {})

  await startMockBlobStore(ctx)
})

afterEach(() => {
  server.resetHandlers()
})

afterAll(() => {
  // Disable API mocking after the tests are done.
  server.close()
})

test<FixtureTestContext>('Should add pathname to cache-tags for pages route', async (ctx) => {
  await createFixture('page-router', ctx)
  await runPlugin(ctx)

  const staticFetch1 = await invokeFunction(ctx, { url: '/static/revalidate-manual' })

  expect(staticFetch1.headers?.['netlify-cache-tag']).toBe('_N_T_/static/revalidate-manual')
})

test<FixtureTestContext>('Should revalidate path with On-demand Revalidation', async (ctx) => {
  await createFixture('page-router', ctx)
  await runPlugin(ctx)

  const markerGets = trackBlobServerGetsForKey(ctx, TAG_REVALIDATION_MARKER_KEY)

  const staticPageInitial = await invokeFunction(ctx, { url: '/static/revalidate-manual' })
  const dateCacheInitial = load(staticPageInitial.body)('[data-testid="date-now"]').text()

  expect(staticPageInitial.statusCode).toBe(200)
  expect(staticPageInitial.headers?.['cache-status']).toMatch(/"Next.js"; hit/)
  const blobDataInitial = await ctx.blobStore.get(
    isAdapterMode
      ? pageBlobKey('/static/revalidate-manual')
      : encodeBlobKeyForRoute({ route: '/static/revalidate-manual', kind: 'PAGES' }),
    {
      type: 'json',
    },
  )
  const blobDateInitial = load(getPageHtml(blobDataInitial, '/static/revalidate-manual')).html(
    '[data-testid="date-now"]',
  )

  const revalidate = await invokeFunction(ctx, { url: '/api/revalidate' })
  expect(revalidate.statusCode).toBe(200)

  await new Promise<void>((resolve) => setTimeout(resolve, 100))

  const blobDataRevalidated = await ctx.blobStore.get(
    isAdapterMode
      ? pageBlobKey('/static/revalidate-manual')
      : encodeBlobKeyForRoute({ route: '/static/revalidate-manual', kind: 'PAGES' }),
    {
      type: 'json',
    },
  )

  const blobDateRevalidated = load(
    getPageHtml(blobDataRevalidated, '/static/revalidate-manual'),
  ).html('[data-testid="date-now"]')

  // TODO: Blob data is updated on revalidate but page still producing previous data
  expect(blobDateInitial).not.toBe(blobDateRevalidated)

  const staticPageRevalidated = await invokeFunction(ctx, { url: '/static/revalidate-manual' })
  expect(staticPageRevalidated.headers?.['cache-status']).toMatch(/"Next.js"; hit/)
  const dateCacheRevalidated = load(staticPageRevalidated.body)('[data-testid="date-now"]').text()

  expect(dateCacheInitial).not.toBe(dateCacheRevalidated)

  // Next.js <14.0.2 passes no kind hint to the cache handler, so we have to prefetch the marker
  // because we don't know what we will get back
  if (nextVersionSatisfies('>=14.0.2')) {
    expect(
      markerGets(),
      'pages router entries never check tags, so the tag revalidation marker should never be read',
    ).toBe(0)
  }
})

test.skipIf(platform === 'win32')<FixtureTestContext>(
  'Should set permanent "netlify-cdn-cache-control" header on fully static pages"',
  async (ctx) => {
    await createFixture('page-router', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, {
      url: '/static/fully-static',
    })

    expect(response.headers?.['netlify-cdn-cache-control']).toBe(
      // adapter mode: served as a deploy file, which the CDN keeps until the next deploy
      isAdapterMode ? undefined : 'max-age=31536000, durable',
    )
    expect(response.headers?.['cache-control']).toBe('public, max-age=0, must-revalidate')
  },
)

test<FixtureTestContext>('Should set cache tags when getStaticProps returns a redirect', async (ctx) => {
  await createFixture('page-router', ctx)
  await runPlugin(ctx)

  const response = await invokeFunction(ctx, {
    url: '/products/redirect',
  })

  expect(response.statusCode).toBe(307)
  expect(response.headers?.['location']).toBe('/products/redirected')

  expect(response.headers?.['netlify-cache-tag']).toBe('_N_T_/products/redirect')
  expect(response.headers?.['netlify-cdn-cache-control']).toMatch(
    /(max-age|s-maxage)=31536000,( stale-while-revalidate=31536000,)? durable/,
  )
  expect(response.headers?.['cache-control']).toBe('public, max-age=0, must-revalidate')
})

test<FixtureTestContext>('Should serve correct locale-aware custom 404 pages', async (ctx) => {
  await createFixture('page-router-base-path-i18n', ctx)
  await runPlugin(ctx)

  const responseImplicitDefaultLocale = await invokeFunction(ctx, {
    url: '/base/path/not-existing-page',
  })

  expect(
    responseImplicitDefaultLocale.statusCode,
    'Response for not existing route if locale is not explicitly used in pathname (after basePath) should have 404 status',
  ).toBe(404)
  expect(
    load(responseImplicitDefaultLocale.body)('[data-testid="locale"]').text(),
    'Served 404 page content should use default locale if locale is not explicitly used in pathname (after basePath)',
  ).toBe('en')

  const responseExplicitDefaultLocale = await invokeFunction(ctx, {
    url: '/base/path/en/not-existing-page',
  })

  expect(
    responseExplicitDefaultLocale.statusCode,
    'Response for not existing route if default locale is explicitly used in pathname (after basePath) should have 404 status',
  ).toBe(404)
  expect(
    load(responseExplicitDefaultLocale.body)('[data-testid="locale"]').text(),
    'Served 404 page content should use default locale if default locale is explicitly used in pathname (after basePath)',
  ).toBe('en')

  const responseNonDefaultLocale = await invokeFunction(ctx, {
    url: '/base/path/fr/not-existing-page',
  })

  expect(
    responseNonDefaultLocale.statusCode,
    'Response for not existing route if non-default locale is explicitly used in pathname (after basePath) should have 404 status',
  ).toBe(404)
  expect(
    load(responseNonDefaultLocale.body)('[data-testid="locale"]').text(),
    'Served 404 page content should use non-default locale if non-default locale is explicitly used in pathname (after basePath)',
  ).toBe('fr')
})

test<FixtureTestContext>('Should serve prerendered i18n pages (basePath) from the response cache as a hit', async (ctx) => {
  // Regression test for route-scoped cache keys with i18n: Next scopes the key by the
  // locale-stripped source route, so seeding must strip the locale too or these all miss.
  await createFixture('page-router-base-path-i18n', ctx)
  await runPlugin(ctx)

  const cases = [
    // static page (no `srcRoute` in the prerender manifest)
    { url: '/base/path/static/revalidate-manual', label: 'static, implicit default locale' },
    { url: '/base/path/en/static/revalidate-manual', label: 'static, explicit default locale' },
    { url: '/base/path/de/static/revalidate-manual', label: 'static, non-default locale' },
    // dynamic page (`srcRoute` is `/products/[slug]`, already locale-stripped)
    { url: '/base/path/products/prerendered', label: 'dynamic, implicit default locale' },
    { url: '/base/path/de/products/prerendered', label: 'dynamic, non-default locale' },
  ]

  for (const { url, label } of cases) {
    const response = await invokeFunction(ctx, { url })
    expect(response.statusCode, label).toBe(200)
    expect(response.headers?.['cache-status'], `${label} should be a Next.js cache hit`).toMatch(
      /"Next.js"; hit/,
    )
  }
})

// These tests describe how the 404 caching should work, but unfortunately it doesn't work like
// this in v5 and a fix would represent a breaking change so we are skipping them for now, but
// leaving them here for future reference when considering the next major version
describe.skip('404 caching', () => {
  describe('404 without getStaticProps', () => {
    test<FixtureTestContext>('not matching dynamic paths should be cached permanently', async (ctx) => {
      await createFixture('page-router', ctx)
      await runPlugin(ctx)

      const notExistingPage = await invokeFunction(ctx, {
        url: '/not-existing-page',
      })

      expect(notExistingPage.statusCode).toBe(404)

      expect(
        notExistingPage.headers['netlify-cdn-cache-control'],
        'should be cached permanently',
      ).toBe('s-maxage=31536000, stale-while-revalidate=31536000, durable')
    })
    test<FixtureTestContext>('matching dynamic path with revalidate should be cached for revalidate time', async (ctx) => {
      await createFixture('page-router', ctx)
      await runPlugin(ctx)

      const notExistingPage = await invokeFunction(ctx, {
        url: '/products/not-found-with-revalidate',
      })

      expect(notExistingPage.statusCode).toBe(404)

      expect(
        notExistingPage.headers['netlify-cdn-cache-control'],
        'should be cached for revalidate time',
      ).toBe('s-maxage=600, stale-while-revalidate=31536000, durable')
    })
  })

  describe('404 with getStaticProps without revalidate', () => {
    test<FixtureTestContext>('not matching dynamic paths should be cached permanently', async (ctx) => {
      await createFixture('page-router-base-path-i18n', ctx)
      await runPlugin(ctx)

      const notExistingPage = await invokeFunction(ctx, {
        url: '/base/path/not-existing-page',
      })

      expect(notExistingPage.statusCode).toBe(404)

      expect(
        notExistingPage.headers['netlify-cdn-cache-control'],
        'should be cached permanently',
      ).toBe('s-maxage=31536000, stale-while-revalidate=31536000, durable')
    })
    test<FixtureTestContext>('matching dynamic path with revalidate should be cached for revalidate time', async (ctx) => {
      await createFixture('page-router-base-path-i18n', ctx)
      await runPlugin(ctx)

      const notExistingPage = await invokeFunction(ctx, {
        url: '/base/path/products/not-found-with-revalidate',
      })

      expect(notExistingPage.statusCode).toBe(404)

      expect(
        notExistingPage.headers['netlify-cdn-cache-control'],
        'should be cached for revalidate time',
      ).toBe('s-maxage=600, stale-while-revalidate=31536000, durable')
    })
  })

  describe('404 with getStaticProps with revalidate', () => {
    test<FixtureTestContext>('not matching dynamic paths should be cached for 404 page revalidate', async (ctx) => {
      await createFixture('page-router-404-get-static-props-with-revalidate', ctx)
      await runPlugin(ctx)

      // ignoring initial stale case
      await invokeFunction(ctx, {
        url: 'not-existing-page',
      })

      await new Promise((res) => setTimeout(res, 100))

      const notExistingPage = await invokeFunction(ctx, {
        url: 'not-existing-page',
      })

      expect(notExistingPage.statusCode).toBe(404)

      expect(
        notExistingPage.headers['netlify-cdn-cache-control'],
        'should be cached for 404 page revalidate',
      ).toBe('s-maxage=300, stale-while-revalidate=31536000, durable')
    })

    test<FixtureTestContext>('matching dynamic path with revalidate should be cached for revalidate time', async (ctx) => {
      await createFixture('page-router-404-get-static-props-with-revalidate', ctx)
      await runPlugin(ctx)

      // ignoring initial stale case
      await invokeFunction(ctx, {
        url: 'products/not-found-with-revalidate',
      })
      await new Promise((res) => setTimeout(res, 100))

      const notExistingPage = await invokeFunction(ctx, {
        url: 'products/not-found-with-revalidate',
      })

      expect(notExistingPage.statusCode).toBe(404)

      expect(
        notExistingPage.headers['netlify-cdn-cache-control'],
        'should be cached for revalidate time',
      ).toBe('s-maxage=600, stale-while-revalidate=31536000, durable')
    })
  })
})

// This is a temporary fix to ensure that the 404 page itself is cached correctly when requested
// directly. This is a workaround for a specific customer and should be removed once the 404 caching
// is fixed in the next major version.
describe('404 page caching', () => {
  beforeAll(() => {
    process.env.CACHE_404_PAGE = 'true'
  })

  afterAll(() => {
    delete process.env.CACHE_404_PAGE
  })

  test<FixtureTestContext>('404 without getStaticProps', async (ctx) => {
    await createFixture('page-router', ctx)
    await runPlugin(ctx)

    const notExistingPage = await invokeFunction(ctx, {
      url: '/404',
    })

    expect(notExistingPage.statusCode).toBe(404)

    expect(
      notExistingPage.headers['netlify-cdn-cache-control'],
      'should be cached permanently',
    ).toBe(
      // adapter mode: served as a deploy file, which the CDN keeps until the next deploy
      isAdapterMode ? undefined : 's-maxage=31536000, stale-while-revalidate=31536000, durable',
    )
  })

  test<FixtureTestContext>('404 with getStaticProps without revalidate', async (ctx) => {
    await createFixture('page-router-base-path-i18n', ctx)
    await runPlugin(ctx)

    const notExistingPage = await invokeFunction(ctx, {
      url: '/base/404',
    })

    expect(notExistingPage.statusCode).toBe(404)

    expect(
      notExistingPage.headers['netlify-cdn-cache-control'],
      'should be cached permanently',
    ).toBe(
      // adapter mode: the prerendered 404's own cache-control, no CACHE_404_PAGE heuristic
      isAdapterMode
        ? 's-maxage=31536000, durable'
        : 's-maxage=31536000, stale-while-revalidate=31536000, durable',
    )
  })

  test<FixtureTestContext>('404 with getStaticProps with revalidate', async (ctx) => {
    await createFixture('page-router-404-get-static-props-with-revalidate', ctx)
    await runPlugin(ctx)

    // ignoring initial stale case
    await invokeFunction(ctx, {
      url: '/404',
    })

    await new Promise((res) => setTimeout(res, 100))

    const notExistingPage = await invokeFunction(ctx, {
      url: '/404',
    })

    expect(notExistingPage.statusCode).toBe(404)

    expect(
      notExistingPage.headers['netlify-cdn-cache-control'],
      'should be cached for 404 page revalidate',
    ).toBe(
      // adapter mode: the prerendered 404's own cache-control (Next's expire), no CACHE_404_PAGE
      // heuristic
      isAdapterMode
        ? 's-maxage=300, stale-while-revalidate=31535700, durable'
        : 's-maxage=300, stale-while-revalidate=31536000, durable',
    )
  })
})

// The CDN only reads `netlify-cdn-cache-control` and `netlify-cache-tag` and strips them from the
// response, so these tests check them on the server handler response instead.
describe('CDN cache headers', () => {
  const expectedPermanentCdnCacheControl = nextVersionSatisfies('>=15.0.0-canary.187')
    ? /(max-age|s-maxage)=31536000, durable/
    : 's-maxage=31536000, stale-while-revalidate=31536000, durable'

  // the CDN lowercases cache tags, so we compare them lowercased as well
  const getCacheTag = (headers: Record<string, string>) =>
    headers['netlify-cache-tag']?.toLowerCase()

  const getBuildId = (ctx: FixtureTestContext) =>
    readFile(join(ctx.cwd, '.next', 'BUILD_ID'), 'utf-8').then((buildId) => buildId.trim())

  test<FixtureTestContext>('ISR pages and their data routes are cached permanently and tagged with their path', async (ctx) => {
    await createFixture('page-router', ctx)
    await runPlugin(ctx)
    const buildId = await getBuildId(ctx)

    for (const pagePath of [
      '/static/revalidate-manual',
      '/products/prerendered',
      '/products/not-prerendered',
      '/products/事前レンダリング,test',
      '/fallback-true/prerendered',
    ]) {
      const expectedCacheTag = `_n_t_${encodeURI(pagePath).toLowerCase()}`

      const html = await invokeFunction(ctx, { url: encodeURI(pagePath) })
      expect(html.statusCode, pagePath).toBe(200)
      expect(getCacheTag(html.headers), pagePath).toBe(expectedCacheTag)
      expect(html.headers['netlify-cdn-cache-control'], pagePath).toMatch(
        expectedPermanentCdnCacheControl,
      )

      const json = await invokeFunction(ctx, {
        url: `/_next/data/${buildId}${encodeURI(pagePath)}.json`,
      })
      expect(json.statusCode, `${pagePath} (data)`).toBe(200)
      expect(getCacheTag(json.headers), `${pagePath} (data)`).toBe(expectedCacheTag)
      expect(json.headers['netlify-cdn-cache-control'], `${pagePath} (data)`).toMatch(
        expectedPermanentCdnCacheControl,
      )
    }
  })

  // adapter mode serves the stored fallback shell itself, instead of Next rendering it
  const uncachedFallbackCdnCacheControl = isAdapterMode
    ? 'public, max-age=0, must-revalidate'
    : nextVersionSatisfies('>=15.4.0-canary.95')
      ? 'private, no-cache, no-store, max-age=0, must-revalidate, durable'
      : undefined

  test<FixtureTestContext>('fallback: true page served while the page is generated is not cached', async (ctx) => {
    await createFixture('page-router', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, { url: '/fallback-true/not-prerendered' })
    expect(response.statusCode).toBe(200)
    expect(load(response.body)('[data-testid="loading"]').text()).toBe('Loading...')
    expect(response.headers['netlify-cdn-cache-control']).toBe(uncachedFallbackCdnCacheControl)
  })

  test<FixtureTestContext>('page with revalidate is cached for its revalidate time and can be served stale', async (ctx) => {
    await createFixture('page-router', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, { url: `/revalidate-60/${Date.now()}` })
    expect(response.statusCode).toBe(200)
    expect(response.headers['netlify-cdn-cache-control']).toMatch(
      /(max-age|s-maxage)=60, stale-while-revalidate=[0-9]+, durable/,
    )
  })

  test<FixtureTestContext>('non-existing page (no matching route)', async (ctx) => {
    await createFixture('page-router', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, { url: '/non-existing' })
    expect(response.statusCode).toBe(404)
    if (isAdapterMode) {
      // adapter mode deliberately caches 404 pages that are build output (see `finalize.ts`)
      expect(response.headers['netlify-cdn-cache-control']).toBe('max-age=31536000, durable')
      return
    }
    // https://github.com/vercel/next.js/pull/69802 made changes to returned cache-control header,
    // after that (14.2.10 and canary.147) 404 pages would have `private` directive, before that it
    // would not
    const shouldHavePrivateDirective = nextVersionSatisfies('^14.2.10 || >=15.0.0-canary.147')
    expect(response.headers['netlify-cdn-cache-control']).toBe(
      `${shouldHavePrivateDirective ? 'private, ' : ''}no-cache, no-store, max-age=0, must-revalidate, durable`,
    )
  })

  test<FixtureTestContext>('page returning notFound: true from getStaticProps is cached permanently', async (ctx) => {
    await createFixture('page-router', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, { url: '/static/not-found' })
    expect(response.statusCode).toBe(404)
    expect(response.headers['netlify-cdn-cache-control']).toMatch(expectedPermanentCdnCacheControl)
  })

  // regression test for https://github.com/opennextjs/opennextjs-netlify/pull/2810
  test<FixtureTestContext>('API route calling res.revalidate() on page returning notFound: true is not cached', async (ctx) => {
    await createFixture('page-router', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, { url: '/api/revalidate?path=/static/not-found' })
    expect(response.statusCode).toBe(200)
    expect(response.headers['netlify-cdn-cache-control'] ?? '').not.toMatch(/(s-maxage|max-age)/)
  })

  describe('i18n with basePath', () => {
    test<FixtureTestContext>('ISR pages and their data routes are tagged with their localized path', async (ctx) => {
      await createFixture('page-router-base-path-i18n', ctx)
      await runPlugin(ctx)
      const buildId = await getBuildId(ctx)

      for (const pagePath of [
        '/static/revalidate-manual',
        '/products/prerendered',
        '/products/事前レンダリング,test',
        '/fallback-true/prerendered',
      ]) {
        for (const { label, url, locale } of [
          { label: 'implicit default locale', url: `/base/path${pagePath}`, locale: 'en' },
          { label: 'explicit default locale', url: `/base/path/en${pagePath}`, locale: 'en' },
          { label: 'non-default locale', url: `/base/path/de${pagePath}`, locale: 'de' },
          {
            label: 'data, default locale',
            url: `/base/path/_next/data/${buildId}/en${pagePath}.json`,
            locale: 'en',
          },
          {
            label: 'data, non-default locale',
            url: `/base/path/_next/data/${buildId}/de${pagePath}.json`,
            locale: 'de',
          },
        ]) {
          const message = `${pagePath} (${label})`
          const response = await invokeFunction(ctx, { url: encodeURI(url) })
          expect(response.statusCode, message).toBe(200)
          expect(getCacheTag(response.headers), message).toBe(
            `_n_t_/${locale}${encodeURI(pagePath).toLowerCase()}`,
          )
          expect(response.headers['netlify-cdn-cache-control'], message).toMatch(
            expectedPermanentCdnCacheControl,
          )
        }
      }
    })

    // each locale variant gets a fresh fixture, as serving the fallback regenerates the page in the
    // background and a later request would get the generated page instead
    for (const { label, url } of [
      { label: 'implicit default locale', url: '/base/path/fallback-true/not-prerendered' },
      { label: 'explicit default locale', url: '/base/path/en/fallback-true/not-prerendered' },
    ]) {
      test<FixtureTestContext>(`fallback: true page served while the page is generated is not cached (${label})`, async (ctx) => {
        await createFixture('page-router-base-path-i18n', ctx)
        await runPlugin(ctx)

        const response = await invokeFunction(ctx, { url })
        expect(response.statusCode).toBe(200)
        expect(load(response.body)('[data-testid="loading"]').text()).toBe('Loading...')
        expect(response.headers['netlify-cdn-cache-control']).toBe(uncachedFallbackCdnCacheControl)
      })
    }

    test<FixtureTestContext>('non-existing page (no matching route)', async (ctx) => {
      await createFixture('page-router-base-path-i18n', ctx)
      await runPlugin(ctx)

      const response = await invokeFunction(ctx, { url: '/base/path/non-existing' })
      expect(response.statusCode).toBe(404)
      expect(response.headers['netlify-cdn-cache-control']).toMatch(
        isAdapterMode
          ? /^(s-maxage|max-age)=31536000, durable$/
          : /no-cache, no-store, max-age=0, must-revalidate, durable/,
      )
    })

    test<FixtureTestContext>('page returning notFound: true from getStaticProps is cached permanently', async (ctx) => {
      // Prior to v14.2.4 notFound pages are not cacheable
      // https://github.com/vercel/next.js/pull/66674
      if (!nextVersionSatisfies('>=14.2.4')) {
        ctx.skip()
      }
      await createFixture('page-router-base-path-i18n', ctx)
      await runPlugin(ctx)

      const buildId = await getBuildId(ctx)

      for (const { label, url, locale } of [
        { label: 'implicit default locale', url: '/base/path/static/not-found', locale: 'en' },
        { label: 'explicit default locale', url: '/base/path/en/static/not-found', locale: 'en' },
        { label: 'non-default locale', url: '/base/path/fr/static/not-found', locale: 'fr' },
        {
          label: 'data, default locale',
          url: `/base/path/_next/data/${buildId}/en/static/not-found.json`,
          locale: 'en',
        },
        {
          label: 'data, non-default locale',
          url: `/base/path/_next/data/${buildId}/fr/static/not-found.json`,
          locale: 'fr',
        },
      ]) {
        const response = await invokeFunction(ctx, { url })
        expect(response.statusCode, label).toBe(404)
        expect(getCacheTag(response.headers), label).toBe(`_n_t_/${locale}/static/not-found`)
        expect(response.headers['netlify-cdn-cache-control'], label).toMatch(
          expectedPermanentCdnCacheControl,
        )
      }
    })

    test<FixtureTestContext>('page returning notFound: true with revalidate is cached for its revalidate time', async (ctx) => {
      // Prior to v14.2.4 notFound pages are not cacheable
      // https://github.com/vercel/next.js/pull/66674
      if (!nextVersionSatisfies('>=14.2.4')) {
        ctx.skip()
      }
      await createFixture('page-router-base-path-i18n', ctx)
      await runPlugin(ctx)

      for (const { url, locale } of [
        { url: '/base/path/products/not-found-with-revalidate', locale: 'en' },
        { url: '/base/path/fr/products/not-found-with-revalidate', locale: 'fr' },
      ]) {
        const response = await invokeFunction(ctx, { url })
        expect(response.statusCode, url).toBe(404)
        expect(getCacheTag(response.headers), url).toBe(
          `_n_t_/${locale}/products/not-found-with-revalidate`,
        )
        expect(response.headers['netlify-cdn-cache-control'], url).toMatch(
          /(max-age|s-maxage)=600,( stale-while-revalidate=[0-9]+,)? durable/,
        )
      }
    })

    test<FixtureTestContext>('getStaticProps redirect with revalidate is cached for its revalidate time and tagged with its localized path', async (ctx) => {
      await createFixture('page-router-base-path-i18n', ctx)
      await runPlugin(ctx)
      const buildId = await getBuildId(ctx)

      for (const { label, url, locale, isPageData } of [
        {
          label: 'implicit default locale',
          url: '/base/path/products/redirect-with-revalidate',
          locale: 'en',
          isPageData: false,
        },
        {
          label: 'explicit default locale',
          url: '/base/path/en/products/redirect-with-revalidate',
          locale: 'en',
          isPageData: false,
        },
        {
          label: 'non-default locale',
          url: '/base/path/fr/products/redirect-with-revalidate',
          locale: 'fr',
          isPageData: false,
        },
        {
          label: 'data, default locale',
          url: `/base/path/_next/data/${buildId}/en/products/redirect-with-revalidate.json`,
          locale: 'en',
          isPageData: true,
        },
        {
          label: 'data, non-default locale',
          url: `/base/path/_next/data/${buildId}/fr/products/redirect-with-revalidate.json`,
          locale: 'fr',
          isPageData: true,
        },
      ]) {
        const response = await invokeFunction(ctx, { url })
        if (isPageData) {
          // page data routes return 200 with redirect information in the body
          expect(response.statusCode, label).toBe(200)
          expect(JSON.parse(response.body).pageProps.__N_REDIRECT, label).toMatch(
            /\/products\/redirected$/,
          )
        } else {
          expect(response.statusCode, label).toBe(307)
          expect(response.headers.location, label).toMatch(/\/products\/redirected$/)
        }
        expect(getCacheTag(response.headers), label).toBe(
          `_n_t_/${locale}/products/redirect-with-revalidate`,
        )
        expect(response.headers['netlify-cdn-cache-control'], label).toMatch(
          /(max-age|s-maxage)=600,( stale-while-revalidate=[0-9]+,)? durable/,
        )
      }
    })
  })
})

test<FixtureTestContext>('Should prerender pages under /index', async (ctx) => {
  await createFixture('page-router', ctx)
  await runPlugin(ctx)

  const blob = await ctx.blobStore.get(
    isAdapterMode
      ? pageBlobKey('/index/account')
      : encodeBlobKeyForRoute({ route: '/index/account', kind: 'PAGES' }),
    { type: 'json' },
  )
  expect(load(getPageHtml(blob, '/index/account'))('[data-testid="title"]').text()).toBe(
    'Prerendered page under /index',
  )
  const pageData = isAdapterMode
    ? JSON.parse(
        Buffer.from(
          blob.variants[
            Object.keys(blob.variants).find((pathname) => pathname.endsWith('.json')) as string
          ].body,
          'base64',
        ).toString('utf-8'),
      )
    : blob.value.pageData
  expect(pageData).toMatchObject({
    pageProps: { title: 'Prerendered page under /index' },
  })

  const response = await invokeFunction(ctx, { url: '/index/account' })
  expect(response.statusCode).toBe(200)
  // with webpack Next.js adds one /index too many to the cache key (`next start` misses it too)
  if (hasDefaultTurbopackBuilds()) {
    expect(response.headers?.['cache-status']).toMatch(/"Next.js"; hit/)
    expect(response.headers?.['netlify-cache-tag']).toBe('_N_T_/index/account')
  }
  expect(load(response.body)('[data-testid="title"]').text()).toBe('Prerendered page under /index')
})
