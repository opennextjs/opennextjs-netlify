import { assertEquals } from 'https://deno.land/std@0.175.0/testing/asserts.ts'
import { denormalizePagePath, normalizePagePath } from './page-path.ts'

Deno.test('normalizePagePath', async (t) => {
  await t.step('maps routes to where Next.js writes their files', () => {
    assertEquals(normalizePagePath('/'), '/index')
    assertEquals(normalizePagePath('/about'), '/about')
    assertEquals(normalizePagePath('blog/post'), '/blog/post')
    assertEquals(normalizePagePath('/indexed'), '/indexed')
  })

  await t.step('adds an index segment to pages starting with /index', () => {
    assertEquals(normalizePagePath('/index'), '/index/index')
    assertEquals(normalizePagePath('/index/account'), '/index/index/account')
  })

  await t.step('leaves dynamic routes alone', () => {
    assertEquals(normalizePagePath('/index/[slug]'), '/index/[slug]')
    assertEquals(normalizePagePath('/[...slug]'), '/[...slug]')
  })
})

Deno.test('denormalizePagePath', async (t) => {
  await t.step('strips one leading index segment', () => {
    assertEquals(denormalizePagePath('/index'), '/')
    assertEquals(denormalizePagePath('/index/secret'), '/secret')
    assertEquals(denormalizePagePath('/index/index/account'), '/index/account')
  })

  await t.step('leaves other pages and dynamic routes alone', () => {
    assertEquals(denormalizePagePath('/about'), '/about')
    assertEquals(denormalizePagePath('/indexed'), '/indexed')
    assertEquals(denormalizePagePath('/index/[slug]'), '/index/[slug]')
  })

  await t.step('reverses normalizePagePath', () => {
    for (const page of ['/', '/about', '/index', '/index/account', '/index/[slug]']) {
      assertEquals(denormalizePagePath(normalizePagePath(page)), page)
    }
  })
})
