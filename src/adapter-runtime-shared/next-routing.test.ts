import { describe, expect, test } from 'vitest'

import { matchesHas, setRoutingHeader } from './next-routing.js'

function matches(has: Parameters<typeof matchesHas>[0], headers: Record<string, string>) {
  const url = new URL('https://example.com/page')
  return matchesHas(has, new Request(url, { headers }), url)
}

describe('matchesHas', () => {
  test.each(['Discordbot', 'discordbot', 'Mozilla/5.0 (compatible; DISCORDBOT/2.0)'])(
    'matches the htmlLimitedBots condition in any case: %s',
    (userAgent) => {
      const has = {
        type: 'header',
        key: 'user-agent',
        value: '.*(?:Discordbot|Bingbot).*',
      } as const
      expect(matches(has, { 'user-agent': userAgent })).toBe(true)
      expect(matches(has, { 'user-agent': 'Mozilla/5.0' })).toBe(false)
    },
  )

  test('matches other headers case-sensitively', () => {
    const has = { type: 'header', key: 'x-kind', value: 'Action' } as const
    expect(matches(has, { 'x-kind': 'Action' })).toBe(true)
    expect(matches(has, { 'x-kind': 'action' })).toBe(false)
  })
})

describe('setRoutingHeader', () => {
  const preload = '</font.woff2>; rel=preload; as="font"'
  const alternates = '</ru>; rel="alternate", </en>; rel="alternate"'

  test("keeps the page's Link header after the one from routing", () => {
    const headers = new Headers({ link: preload })
    setRoutingHeader(headers, 'Link', alternates)
    expect(headers.get('link')).toBe(`${alternates}, ${preload}`)
  })

  test('adds a Link header once when applied again', () => {
    const headers = new Headers({ link: preload })
    setRoutingHeader(headers, 'link', alternates)
    setRoutingHeader(headers, 'link', alternates)
    expect(headers.get('link')).toBe(`${alternates}, ${preload}`)
  })

  test('replaces other headers', () => {
    const headers = new Headers({ 'x-test': 'page' })
    setRoutingHeader(headers, 'x-test', 'routing')
    expect(headers.get('x-test')).toBe('routing')
  })
})
