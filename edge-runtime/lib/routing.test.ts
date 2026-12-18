import { assertEquals } from 'https://deno.land/std@0.175.0/testing/asserts.ts'
import { localizeRequest } from './next-request.ts'
import { getMiddlewareRouteMatcher, searchParamsToUrlQuery } from './routing.ts'

const req = { headers: new Headers(), url: 'https://example.com/' }

Deno.test('getMiddlewareRouteMatcher', async (t) => {
  await t.step('matches encoded pathname with dynamic segment', () => {
    // matcher produced by Next.js for `/:tenant/dash/:path*`
    const matches = getMiddlewareRouteMatcher([
      {
        regexp:
          '^(?:\\/(_next\\/data\\/[^/]{1,}))?(?:\\/([^\\/#\\?]+?))\\/dash(?:\\/((?:[^\\/#\\?]+?)(?:\\/(?:[^\\/#\\?]+?))*))?(\\.json)?[\\/#\\?]?$',
      },
    ])

    assertEquals(matches('/acme/dash/secret', req, {}), true)
    // decoded pathname has an empty segment (`/acme//dash`), so only raw pathname matches
    assertEquals(matches('/acme%2F/dash/secret', req, {}), true)
    assertEquals(matches('/acme:%2F/dash/secret', req, {}), true)
    assertEquals(matches('/acme%3A%2F/dash/secret', req, {}), true)
    assertEquals(matches('/acme/secret', req, {}), false)
  })

  await t.step('matches decoded pathname', () => {
    // matcher produced by Next.js for `/café/:path*`
    const matches = getMiddlewareRouteMatcher([
      {
        regexp:
          '^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/café(?:\\/((?:[^\\/#\\?]+?)(?:\\/(?:[^\\/#\\?]+?))*))?(\\.json)?[\\/#\\?]?$',
      },
    ])

    assertEquals(matches('/caf%C3%A9/secret', req, {}), true)
    assertEquals(matches('/café/secret', req, {}), true)
    assertEquals(matches('/cafe/secret', req, {}), false)
  })
})

Deno.test('getMiddlewareRouteMatcher with repeated query keys', async (t) => {
  const regexp = (path: string) =>
    `^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/api\\/${path}(\\.json)?[\\/#\\?]?$`
  const matches = getMiddlewareRouteMatcher([
    { regexp: regexp('has'), has: [{ type: 'query', key: 'resource', value: 'private' }] },
    { regexp: regexp('missing'), missing: [{ type: 'query', key: 'resource', value: 'public' }] },
    { regexp: regexp('has-key'), has: [{ type: 'query', key: 'debug' }] },
    { regexp: regexp('missing-key'), missing: [{ type: 'query', key: 'debug' }] },
  ])
  const check = (path: string, search: string) => {
    const url = `https://example.com${path}?${search}`
    return matches(
      path,
      { headers: new Headers(), url },
      searchParamsToUrlQuery(new URL(url).searchParams),
    )
  }

  await t.step('has: matches when any value matches', () => {
    assertEquals(check('/api/has', 'resource=private'), true)
    assertEquals(check('/api/has', 'resource=private&resource=public'), true)
    assertEquals(check('/api/has', 'resource=public&resource=private'), true)
    assertEquals(check('/api/has', 'resource=public'), false)
    assertEquals(check('/api/has', 'resource=public&resource=other'), false)
  })

  await t.step('missing: only counts the key as present when every value matches', () => {
    assertEquals(check('/api/missing', 'resource=private'), true)
    assertEquals(check('/api/missing', 'resource=private&resource=public'), true)
    assertEquals(check('/api/missing', 'resource=public&resource=private'), true)
    assertEquals(check('/api/missing', 'resource=public'), false)
    assertEquals(check('/api/missing', 'resource=public&resource=public'), false)
  })

  await t.step('empty values never count as a match', () => {
    assertEquals(check('/api/has-key', 'debug=&debug='), false)
    assertEquals(check('/api/has-key', 'debug=&debug=1'), true)
    assertEquals(check('/api/missing-key', 'debug=&debug='), true)
    assertEquals(check('/api/missing-key', 'debug=&debug=1'), true)
    assertEquals(check('/api/missing-key', 'debug=1&debug=2'), false)
  })
})

Deno.test('getMiddlewareRouteMatcher with /index data urls', async (t) => {
  // matcher produced by Next.js for `/index/profile`, plus the variant added at build time
  const matches = getMiddlewareRouteMatcher([
    { regexp: '^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/index\\/profile(\\.json)?[\\/#\\?]?$' },
    { regexp: '^\\/(_next\\/data\\/[^/]{1,})\\/index\\/index\\/profile(\\.json)?[\\/#\\?]?$' },
  ])
  const check = (path: string) => {
    const { localizedUrl } = localizeRequest(new URL(`https://example.com${path}`))
    return matches(localizedUrl.pathname, req, {})
  }

  await t.step('matches the page and its data url', () => {
    assertEquals(check('/index/profile'), true)
    assertEquals(check('/_next/data/build-id/index/index/profile.json'), true)
  })

  await t.step('does not match a data url for another page', () => {
    assertEquals(check('/_next/data/build-id/index/profile.json'), false)
  })
})

Deno.test('getMiddlewareRouteMatcher with /index data urls and i18n', async (t) => {
  // matcher produced by Next.js for `/admin/:path*` with i18n enabled
  const matches = getMiddlewareRouteMatcher([
    {
      regexp:
        '^(?:\\/(_next\\/data\\/[^/]{1,}))?(?:\\/((?!_next\\/)[^/.]{1,}))\\/admin(?:\\/((?:[^\\/#\\?]+?)(?:\\/(?:[^\\/#\\?]+?))*))?(\\.json)?[\\/#\\?]?$',
    },
  ])
  const i18n = { locales: ['en', 'fr'], defaultLocale: 'en' }
  const localize = (path: string) =>
    localizeRequest(new URL(`https://example.com${path}`), { i18n })

  await t.step('rewrites to the canonical data url for the page and locale', () => {
    const { localizedUrl, locale } = localize('/_next/data/build-id/index/fr/admin/secret.json')
    assertEquals(localizedUrl.pathname, '/_next/data/build-id/fr/admin/secret.json')
    assertEquals(locale, 'fr')
    assertEquals(matches(localizedUrl.pathname, req, {}), true)
  })

  await t.step('does not match a data url for another page', () => {
    const { localizedUrl } = localize('/_next/data/build-id/en/index/admin/secret.json')
    assertEquals(localizedUrl.pathname, '/_next/data/build-id/en/index/admin/secret.json')
    assertEquals(matches(localizedUrl.pathname, req, {}), false)
  })
})

Deno.test('getMiddlewareRouteMatcher with /index data urls and basePath', () => {
  // matcher produced by Next.js for `/secret` with `basePath: '/base'`
  const matches = getMiddlewareRouteMatcher([
    { regexp: '^\\/base(?:\\/(_next\\/data\\/[^/]{1,}))?\\/secret(\\.json)?[\\/#\\?]?$' },
  ])
  const { localizedUrl } = localizeRequest(
    new URL('https://example.com/base/_next/data/build-id/index/secret.json'),
    { basePath: '/base' },
  )
  assertEquals(localizedUrl.pathname, '/base/_next/data/build-id/secret.json')
  assertEquals(matches(localizedUrl.pathname, req, {}), true)
})
