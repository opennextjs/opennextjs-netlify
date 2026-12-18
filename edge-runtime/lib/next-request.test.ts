import { assertEquals, assertStrictEquals } from 'https://deno.land/std@0.175.0/testing/asserts.ts'
import { canonicalizeDataRequest } from './next-request.ts'

Deno.test('canonicalizeDataRequest', async (t) => {
  await t.step('rewrites a nested data url and keeps the rest of the request', async () => {
    const request = new Request(
      'https://example.com/_next/data/build-id/_next/data/build-id/page.json.json?a=1',
      { method: 'POST', headers: { 'x-nextjs-data': '1', 'next-action': 'abc' }, body: 'payload' },
    )
    const result = canonicalizeDataRequest(request)

    assertEquals(result.url, 'https://example.com/_next/data/build-id/page.json?a=1')
    assertEquals(result.method, 'POST')
    assertEquals(result.headers.get('next-action'), 'abc')
    assertEquals(await result.text(), 'payload')
  })

  await t.step('moves the base path in front of the data url', () => {
    const request = new Request('https://example.com/_next/data/build-id/base/page.json')
    assertEquals(
      canonicalizeDataRequest(request, '/base').url,
      'https://example.com/base/_next/data/build-id/page.json',
    )
  })

  await t.step('returns other requests unchanged', () => {
    const request = new Request('https://example.com/_next/data/build-id/page.json')
    assertStrictEquals(canonicalizeDataRequest(request, '/base'), request)
  })
})
