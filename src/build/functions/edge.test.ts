import { describe, expect, test } from 'vitest'

import type { PluginContext } from '../plugin-context.js'

import {
  addIndexedDataRouteMatchers,
  augmentMatchers,
  getCaseInsensitiveLocaleRegExpSource,
  getNonCanonicalDataUrlPatterns,
} from './edge.js'

// matchers produced by Next.js for `matcher: ['/admin/:path*', '/api/:path*']` with i18n enabled
const i18nMatchers = [
  {
    regexp:
      '^(?:\\/(_next\\/data\\/[^/]{1,}))?(?:\\/((?!_next\\/)[^/.]{1,}))\\/admin(?:\\/((?:[^\\/#\\?]+?)(?:\\/(?:[^\\/#\\?]+?))*))?(\\.json|\\.rsc|\\.segments\\/.+\\.segment\\.rsc)?[\\/#\\?]?$',
    originalSource: '/admin/:path*',
  },
  {
    regexp:
      '^(?:\\/(_next\\/data\\/[^/]{1,}))?(?:\\/((?!_next\\/)[^/.]{1,}))\\/api(?:\\/((?:[^\\/#\\?]+?)(?:\\/(?:[^\\/#\\?]+?))*))?(\\.json|\\.rsc|\\.segments\\/.+\\.segment\\.rsc)?[\\/#\\?]?$',
    originalSource: '/api/:path*',
  },
]

const createContext = (locales: string[]) =>
  ({
    buildConfig: { i18n: { locales, defaultLocale: locales[0] } },
  }) as unknown as PluginContext

const matchesAny = (patterns: string[], path: string) =>
  patterns.some((pattern) => new RegExp(pattern).test(path))

describe('getCaseInsensitiveLocaleRegExpSource', () => {
  test('creates case-insensitive character classes for letters', () => {
    expect(getCaseInsensitiveLocaleRegExpSource('en')).toBe('[eE][nN]')
    expect(getCaseInsensitiveLocaleRegExpSource('en-US')).toBe('[eE][nN]-[uU][sS]')
    expect(getCaseInsensitiveLocaleRegExpSource('zh_Hant.1')).toBe('[zZ][hH]_[hH][aA][nN][tT]\\.1')
  })
})

describe('augmentMatchers', () => {
  test('matches configured locales case-insensitively', () => {
    const patterns = augmentMatchers(i18nMatchers, createContext(['en', 'fr', 'en-US'])).map(
      (matcher) => matcher.regexp,
    )

    for (const path of [
      '/admin/secret',
      '/en/admin/secret',
      '/EN/admin/secret',
      '/Fr/admin/secret',
      '/en-US/admin/secret',
      '/en-us/admin/secret',
      '/EN-US/admin/secret',
      '/api/secret',
      '/en/api/secret',
      '/EN/api/secret',
      '/_next/data/build-id/en/admin/secret.json',
      '/_next/data/build-id/EN/admin/secret.json',
      '/_next/data/build-id/en-us/admin/secret.json',
    ]) {
      expect(matchesAny(patterns, path), `should match ${path}`).toBe(true)
    }

    for (const path of ['/de/admin/secret', '/foo/admin/secret', '/secret', '/en/secret']) {
      expect(matchesAny(patterns, path), `should not match ${path}`).toBe(false)
    }
  })
})

describe('getNonCanonicalDataUrlPatterns', () => {
  const matchers = [
    {
      regexp:
        '^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/admin(?:\\/((?:[^\\/#\\?]+?)(?:\\/(?:[^\\/#\\?]+?))*))?(\\.json)?[\\/#\\?]?$',
    },
  ]
  test('selects nested data urls', () => {
    const patterns = getNonCanonicalDataUrlPatterns(matchers)
    expect(matchesAny(patterns, '/_next/data/build-id/_next/data/build-id/admin.json.json')).toBe(
      true,
    )
    expect(matchesAny(patterns, '/_next/data/build-id/admin.json')).toBe(false)
    expect(matchesAny(patterns, '/admin')).toBe(false)
  })

  test('selects data urls outside the base path', () => {
    const patterns = getNonCanonicalDataUrlPatterns(matchers, '/base')
    expect(matchesAny(patterns, '/_next/data/build-id/base/admin.json')).toBe(true)
    expect(
      matchesAny(patterns, '/base/_next/data/build-id/_next/data/build-id/admin.json.json'),
    ).toBe(true)
    expect(matchesAny(patterns, '/_next/data/build-id/basement/admin.json')).toBe(false)
    expect(matchesAny(patterns, '/base/_next/data/build-id/admin.json')).toBe(false)
  })

  test('adds nothing for matchers that never match data urls', () => {
    expect(getNonCanonicalDataUrlPatterns([{ regexp: '^\\/custom$' }], '/base')).toEqual([])
  })
})

describe('addIndexedDataRouteMatchers', () => {
  // matchers produced by Next.js for `matcher: ['/secret', '/index/profile', '/blog/:slug']`
  const matchers = [
    {
      regexp:
        '^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/secret(\\.json|\\.rsc|\\.segments\\/.+\\.segment\\.rsc)?[\\/#\\?]?$',
      originalSource: '/secret',
    },
    {
      regexp:
        '^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/index\\/profile(\\.json|\\.rsc|\\.segments\\/.+\\.segment\\.rsc)?[\\/#\\?]?$',
      originalSource: '/index/profile',
      has: [{ type: 'header' as const, key: 'x-test' }],
    },
    {
      regexp:
        '^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/blog(?:\\/([^\\/#\\?]+?))(\\.json|\\.rsc|\\.segments\\/.+\\.segment\\.rsc)?[\\/#\\?]?$',
      originalSource: '/blog/:slug',
    },
  ]
  const patterns = addIndexedDataRouteMatchers(matchers).map((matcher) => matcher.regexp)

  test('matches data urls with the extra index segment Next.js strips', () => {
    for (const path of [
      '/secret',
      '/_next/data/build-id/secret.json',
      '/_next/data/build-id/index/secret.json',
      '/index/profile',
      '/_next/data/build-id/index/index/profile.json',
      '/_next/data/build-id/blog/post.json',
      '/_next/data/build-id/index/blog/post.json',
    ]) {
      expect(matchesAny(patterns, path), `should match ${path}`).toBe(true)
    }
  })

  test('does not match unrelated paths', () => {
    for (const path of [
      '/index/secret',
      '/other',
      '/_next/data/build-id/index/other.json',
      '/_next/data/build-id/index/index/secret.json',
    ]) {
      expect(matchesAny(patterns, path), `should not match ${path}`).toBe(false)
    }
  })

  test('keeps the original matchers and their conditions', () => {
    const result = addIndexedDataRouteMatchers(matchers)
    expect(result).toHaveLength(6)
    expect(result.filter((matcher) => matcher.originalSource === '/index/profile')).toEqual([
      matchers[1],
      expect.objectContaining({ has: matchers[1].has }),
    ])
  })

  test('leaves matchers without the data route prefix alone', () => {
    const custom = [{ regexp: '^\\/custom$' }]
    expect(addIndexedDataRouteMatchers(custom)).toEqual(custom)
  })
})

describe('addIndexedDataRouteMatchers with i18n', () => {
  const patterns = augmentMatchers(
    addIndexedDataRouteMatchers(i18nMatchers),
    createContext(['en', 'fr']),
  ).map((matcher) => matcher.regexp)

  test('matches data urls with the index segment before the locale', () => {
    for (const path of [
      '/_next/data/build-id/en/admin/secret.json',
      '/_next/data/build-id/index/en/admin/secret.json',
      '/_next/data/build-id/index/EN/admin/secret.json',
      '/_next/data/build-id/index/fr/api/secret.json',
      '/_next/data/build-id/index/admin/secret.json',
    ]) {
      expect(matchesAny(patterns, path), `should match ${path}`).toBe(true)
    }
  })

  test('does not match other locales or pages', () => {
    for (const path of [
      '/_next/data/build-id/index/de/admin/secret.json',
      '/_next/data/build-id/en/index/admin/secret.json',
      '/_next/data/build-id/index/en/secret.json',
    ]) {
      expect(matchesAny(patterns, path), `should not match ${path}`).toBe(false)
    }
  })
})

describe('addIndexedDataRouteMatchers with basePath', () => {
  // matcher produced by Next.js for `/secret` with `basePath: '/base'`
  const patterns = addIndexedDataRouteMatchers([
    {
      regexp:
        '^\\/base(?:\\/(_next\\/data\\/[^/]{1,}))?\\/secret(\\.json|\\.rsc|\\.segments\\/.+\\.segment\\.rsc)?[\\/#\\?]?$',
      originalSource: '/secret',
    },
  ]).map((matcher) => matcher.regexp)

  test('matches data urls with the extra index segment after the base path', () => {
    for (const path of [
      '/base/secret',
      '/base/_next/data/build-id/secret.json',
      '/base/_next/data/build-id/index/secret.json',
    ]) {
      expect(matchesAny(patterns, path), `should match ${path}`).toBe(true)
    }
  })

  test('does not match without the base path', () => {
    for (const path of ['/_next/data/build-id/index/secret.json', '/base/index/secret']) {
      expect(matchesAny(patterns, path), `should not match ${path}`).toBe(false)
    }
  })
})
