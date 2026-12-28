import { expect, test } from 'vitest'

import type { PluginContextAdapter } from '../plugin-context.js'

import { isGroupEntry } from './prerendered.js'

type PrerenderOutput = Parameters<typeof isGroupEntry>[0]

const ctx = {
  adapterOutput: {
    routing: { rsc: { suffix: '.rsc', prefetchSegmentSuffix: '.segment.rsc' } },
  },
} as unknown as PluginContextAdapter

test.each<[pathname: string, routeType: PrerenderOutput['routeType'], expected: boolean]>([
  ['/blog', 'page', true],
  ['/blog.rsc', 'page', false],
  ['/blog/[slug].rsc', 'fallback', false],
  ['/blog.segments/_tree.segment.rsc', undefined, false],
  ['/_next/data/build-id/en/blog.json', undefined, false],
  ['/en/blog', undefined, true],
  ['/feed.rsc', 'route', true],
])('isGroupEntry: %s (routeType: %s) -> %s', (pathname, routeType, expected) => {
  expect(isGroupEntry({ pathname, routeType } as PrerenderOutput, ctx)).toBe(expected)
})
