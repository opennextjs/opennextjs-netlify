import { expect, test } from 'vitest'

import { getClientAssetToken } from './client-asset-token.js'

const getToken = (config: object) =>
  getClientAssetToken(config as Parameters<typeof getClientAssetToken>[0])

test('is the deployment id', () => {
  expect(getToken({ deploymentId: 'abc' })).toBe('abc')
})

test.each([
  {},
  { deploymentId: '' },
  { deploymentId: 'abc', supportsImmutableAssets: true },
  { deploymentId: 'abc', experimental: { useSkewCookie: true } },
])('is empty for %o', (config) => {
  expect(getToken(config)).toBe('')
})
