import { describe, expect, test } from 'vitest'

import { matchesHas } from './next-routing.js'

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
