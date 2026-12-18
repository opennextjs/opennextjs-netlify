import { assertEquals } from 'https://deno.land/std@0.175.0/testing/asserts.ts'
import {
  addLocale,
  canonicalizeDataUrl,
  isDataPath,
  normalizeDataUrl,
  relativizeURL,
  rewriteDataPath,
} from './util.ts'

Deno.test('addLocale', async (t) => {
  await t.step('adds the locale to a path without one', () => {
    assertEquals(addLocale('/admin/secret', 'en'), '/en/admin/secret')
  })

  await t.step('adds the locale to an api path', () => {
    assertEquals(addLocale('/api/secret', 'en'), '/en/api/secret')
  })

  await t.step('keeps a locale in any letter case', () => {
    assertEquals(addLocale('/EN/admin/secret', 'en'), '/EN/admin/secret')
    assertEquals(addLocale('/en-us/admin/secret', 'en-US'), '/en-us/admin/secret')
  })

  await t.step('does not add the locale to a _next path', () => {
    assertEquals(addLocale('/_next/static/chunk.js', 'en'), '/_next/static/chunk.js')
  })
})

Deno.test('rewriteDataPath', async (t) => {
  await t.step('should rewrite a data url', async () => {
    const dataUrl = '/_next/data/build-id/rewrite-me.json'
    const newRoute = '/target'
    const result = rewriteDataPath({ dataUrl, newRoute })
    assertEquals(result, '/_next/data/build-id/target.json')
  })

  await t.step('should rewrite a data url with a base path', async () => {
    const dataUrl = '/baseDir/_next/data/build-id/rewrite-me.json'
    const newRoute = '/target'
    const result = rewriteDataPath({ dataUrl, newRoute, basePath: '/baseDir' })
    assertEquals(result, '/baseDir/_next/data/build-id/target.json')
  })

  await t.step('should rewrite from an index data url', async () => {
    const dataUrl = '/_next/data/build-id/index.json'
    const newRoute = '/target'
    const result = rewriteDataPath({ dataUrl, newRoute })
    assertEquals(result, '/_next/data/build-id/target.json')
  })

  await t.step('should rewrite to an index data url', async () => {
    const dataUrl = '/_next/data/build-id/rewrite-me.json'
    const newRoute = '/'
    const result = rewriteDataPath({ dataUrl, newRoute })
    assertEquals(result, '/_next/data/build-id/index.json')
  })

  await t.step('should rewrite to a route with a trailing slash', async () => {
    const dataUrl = '/_next/data/build-id/rewrite-me.json'
    const newRoute = '/target/'
    const result = rewriteDataPath({ dataUrl, newRoute })
    assertEquals(result, '/_next/data/build-id/target.json')
  })

  await t.step('should not replace a build id that starts with the route', async () => {
    const dataUrl = '/_next/data/abc123/a.json'
    const newRoute = '/target'
    const result = rewriteDataPath({ dataUrl, newRoute })
    assertEquals(result, '/_next/data/abc123/target.json')
  })

  await t.step(
    'should not replace a build id that starts with the route under a base path',
    async () => {
      const dataUrl = '/baseDir/_next/data/abc123/a.json'
      const newRoute = '/target'
      const result = rewriteDataPath({ dataUrl, newRoute, basePath: '/baseDir' })
      assertEquals(result, '/baseDir/_next/data/abc123/target.json')
    },
  )

  await t.step('should rewrite a locale index data url', async () => {
    const dataUrl = '/_next/data/build-id/en.json'
    const newRoute = '/en/target'
    const result = rewriteDataPath({ dataUrl, newRoute })
    assertEquals(result, '/_next/data/build-id/en/target.json')
  })
})

Deno.test('relativizeURL', async (t) => {
  await t.step('should relativize a URL when origin matches', async () => {
    const url = 'https://example.com/pathname'
    const base = 'https://example.com/'
    const result = relativizeURL(url, base)
    assertEquals(result, '/pathname')
  })

  await t.step('should NOT relativize a URL when origin does not match', async () => {
    const url = 'https://example.com/pathname'
    const base = 'https://not-example.com/'
    const result = relativizeURL(url, base)
    assertEquals(result, 'https://example.com/pathname')
  })

  await t.step('accepts relative URL strings and produce relative URL as output', async () => {
    const url = '/pathname'
    const base = 'https://example.com/'
    const result = relativizeURL(url, base)
    assertEquals(result, '/pathname')
  })
})

Deno.test('isDataPath', async (t) => {
  await t.step('matches data URLs', () => {
    assertEquals(isDataPath('/_next/data/build-id/en/page.json'), true)
    assertEquals(isDataPath('/_next/data/build-id/index.json'), true)
  })

  await t.step('matches data URLs under basePath', () => {
    assertEquals(isDataPath('/base/_next/data/build-id/page.json', '/base'), true)
  })

  await t.step('does not match page or static URLs', () => {
    assertEquals(isDataPath('/en/page'), false)
    assertEquals(isDataPath('/_next/static/chunks/main.js'), false)
    assertEquals(isDataPath('/_next/data/build-id/page'), false)
  })

  await t.step('does not match paths that only contain .json', () => {
    // middleware only parses /_next/data URLs ending in .json as data requests
    assertEquals(isDataPath('/_next/data/build-id/page.json/extra'), false)
  })
})

Deno.test('canonicalizeDataUrl', async (t) => {
  await t.step('unwraps nested data urls', () => {
    assertEquals(
      canonicalizeDataUrl('/_next/data/build-id/_next/data/build-id/page.json.json'),
      '/_next/data/build-id/page.json',
    )
    assertEquals(
      canonicalizeDataUrl('/_next/data/a/_next/data/a/_next/data/a/page.json.json.json'),
      '/_next/data/a/page.json',
    )
    assertEquals(
      canonicalizeDataUrl('/base/_next/data/build-id/_next/data/build-id/page.json.json', '/base'),
      '/base/_next/data/build-id/page.json',
    )
  })

  await t.step('moves the base path in front of the data url', () => {
    assertEquals(
      canonicalizeDataUrl('/_next/data/build-id/base/page.json', '/base'),
      '/base/_next/data/build-id/page.json',
    )
    assertEquals(
      canonicalizeDataUrl('/_next/data/build-id/base/_next/data/build-id/page.json.json', '/base'),
      '/base/_next/data/build-id/page.json',
    )
  })

  await t.step('leaves other paths alone', () => {
    for (const path of [
      '/_next/data/build-id/page.json',
      '/_next/data/build-id/_next/data/build-id/page',
      '/page',
      '/base/_next/data/build-id/page.json',
      '/_next/data/build-id/base/page',
    ]) {
      assertEquals(canonicalizeDataUrl(path, '/base'), path)
    }
    assertEquals(
      canonicalizeDataUrl('/_next/data/build-id/basement/page.json', '/base'),
      '/_next/data/build-id/basement/page.json',
    )
    assertEquals(
      canonicalizeDataUrl('/_next/data/build-id/base/page.json'),
      '/_next/data/build-id/base/page.json',
    )
  })
})

Deno.test('normalizeDataUrl', async (t) => {
  await t.step('normalizes a data url to its page', () => {
    assertEquals(normalizeDataUrl('/_next/data/build-id/secret.json'), '/secret')
    assertEquals(normalizeDataUrl('/_next/data/build-id/blog/post.json'), '/blog/post')
    assertEquals(normalizeDataUrl('/_next/data/build-id/index.json'), '/')
  })

  await t.step('strips exactly one leading index segment, like Next.js', () => {
    assertEquals(normalizeDataUrl('/_next/data/build-id/index/secret.json'), '/secret')
    assertEquals(
      normalizeDataUrl('/_next/data/build-id/index/index/profile.json'),
      '/index/profile',
    )
    assertEquals(normalizeDataUrl('/_next/data/build-id/index/index.json'), '/index')
  })

  await t.step('leaves non data urls alone', () => {
    assertEquals(normalizeDataUrl('/index/secret'), '/index/secret')
  })
})

Deno.test('rewriteDataPath with index routes', async (t) => {
  await t.step('rewrites to a page starting with /index', () => {
    const result = rewriteDataPath({
      dataUrl: '/_next/data/build-id/foo.json',
      newRoute: '/index/bar',
    })
    assertEquals(result, '/_next/data/build-id/index/index/bar.json')
  })

  await t.step('rewrites from a page starting with /index', () => {
    const result = rewriteDataPath({
      dataUrl: '/_next/data/build-id/index/index/profile.json',
      newRoute: '/other',
    })
    assertEquals(result, '/_next/data/build-id/other.json')
  })

  await t.step('rewrites an aliased data url', () => {
    const result = rewriteDataPath({
      dataUrl: '/_next/data/build-id/index/secret.json',
      newRoute: '/secret',
    })
    assertEquals(result, '/_next/data/build-id/secret.json')
  })
})
