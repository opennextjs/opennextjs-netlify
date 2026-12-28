import { makeRe } from 'picomatch'
import { expect, test } from 'vitest'

import { getImageRequestError, type ImageRules } from './image-request.js'

const rules: ImageRules = {
  paths: ['/_next/image'],
  widths: [64, 640],
  qualities: [75],
  localPatterns: [{ pathname: makeRe('/allowed/**', { dot: true }).source, search: '' }],
}

const check = (query: string, override: Partial<ImageRules> = {}) =>
  getImageRequestError(new URL(`https://example.com/_next/image?${query}`), {
    ...rules,
    ...override,
  })

test.each([
  'url=/allowed/a.jpg&w=640&q=75',
  'url=%2Fallowed%2Fnested%2Fa.jpg&w=64&q=75',
  // the Image CDN has the remote patterns
  'url=https%3A%2F%2Fexample.org%2Fa.jpg&w=640&q=75',
])('allows %s', (query) => {
  expect(check(query)).toBeUndefined()
})

test.each([
  ['w=640&q=75', '"url" parameter is required'],
  ['url=/allowed/a.jpg&url=/allowed/b.jpg&w=640&q=75', '"url" parameter cannot be an array'],
  ['url=/allowed/a.jpg&w=641&q=75', '"w" parameter (width) of 641 is not allowed'],
  ['url=/allowed/a.jpg&w=640&q=26', '"q" parameter (quality) of 26 is not allowed'],
  ['url=/allowed/a.jpg&w=640&q=high', '"q" parameter (quality) must be an integer'],
  ['url=/blocked/a.jpg&w=640&q=75', '"url" parameter is not allowed'],
  ['url=/allowed/../blocked/a.jpg&w=640&q=75', '"url" parameter is not allowed'],
  ['url=/allowed/a.jpg%3Fv%3D1&w=640&q=75', '"url" parameter is not allowed'],
  ['url=//example.org/a.jpg&w=640&q=75', 'cannot be a protocol-relative URL'],
])('refuses %s', (query, error) => {
  expect(check(query)).toContain(error)
})

test('without qualities or localPatterns any quality and local image is allowed', () => {
  const open = { qualities: undefined, localPatterns: undefined }
  expect(check('url=/blocked/a.jpg&w=640&q=26', open)).toBeUndefined()
})
