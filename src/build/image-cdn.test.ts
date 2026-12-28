import type { NetlifyPluginOptions } from '@netlify/build'
import type { NextConfigComplete } from 'next/dist/server/config-shared.js'
import { beforeEach, describe, expect, test, TestContext } from 'vitest'

import { generateRegexFromPattern, setImageConfig } from './image-cdn.js'
import { PluginContext, type RequiredServerFilesManifest } from './plugin-context.js'

type ImageCDNTestContext = TestContext & {
  pluginContext: PluginContext
}

describe('Image CDN', () => {
  beforeEach<ImageCDNTestContext>((ctx) => {
    ctx.pluginContext = new PluginContext({
      constants: { PUBLISH_DIR: '.next' },
      netlifyConfig: {
        redirects: [],
      },
    } as unknown as NetlifyPluginOptions)
  })

  test<ImageCDNTestContext>('adds redirect to Netlify Image CDN when default image loader is used', async (ctx) => {
    ctx.pluginContext._requiredServerFiles = {
      config: {
        images: {
          path: '/_next/image',
          loader: 'default',
        },
      } as NextConfigComplete,
    } as RequiredServerFilesManifest

    await setImageConfig(ctx.pluginContext)

    expect(
      ctx.pluginContext.netlifyConfig.redirects.filter(({ from }) => from === '/_next/image'),
    ).toEqual([
      {
        from: '/_next/image',
        // eslint-disable-next-line id-length
        query: { q: ':quality', url: ':url', w: ':width' },
        to: '/.netlify/images?url=:url&w=:width&q=:quality',
        status: 200,
      },
      {
        from: '/_next/image',
        to: '/.netlify/images',
        status: 200,
      },
    ])
  })

  test<ImageCDNTestContext>('does not add redirect to Netlify Image CDN when non-default loader is used', async (ctx) => {
    ctx.pluginContext._requiredServerFiles = {
      config: {
        images: {
          path: '/_next/image',
          loader: 'custom',
          loaderFile: './custom-loader.js',
        },
      } as NextConfigComplete,
    } as RequiredServerFilesManifest

    await setImageConfig(ctx.pluginContext)

    expect(ctx.pluginContext.netlifyConfig.redirects).not.toEqual(
      expect.arrayContaining([
        {
          from: '/_next/image',
          // eslint-disable-next-line id-length
          query: { q: ':quality', url: ':url', w: ':width' },
          to: '/.netlify/images?url=:url&w=:width&q=:quality',
          status: 200,
        },
      ]),
    )
  })

  test<ImageCDNTestContext>('handles custom images.path', async (ctx) => {
    ctx.pluginContext._requiredServerFiles = {
      config: {
        images: {
          // Next.js automatically adds basePath to images.path (when user does not set custom `images.path` in their config)
          // if user sets custom `images.path` - it will be used as-is (so user need to cover their basePath by themselves
          // if they want to have it in their custom image endpoint
          // see https://github.com/vercel/next.js/blob/bb105ef4fbfed9d96a93794eeaed956eda2116d8/packages/next/src/server/config.ts#L426-L432)
          // either way `images.path` we get is final config with everything combined so we want to use it as-is
          path: '/base/path/_custom/image/endpoint',
          loader: 'default',
        },
      } as NextConfigComplete,
    } as RequiredServerFilesManifest

    await setImageConfig(ctx.pluginContext)

    expect(ctx.pluginContext.netlifyConfig.redirects).toEqual(
      expect.arrayContaining([
        {
          from: '/base/path/_custom/image/endpoint',
          // eslint-disable-next-line id-length
          query: { q: ':quality', url: ':url', w: ':width' },
          to: '/.netlify/images?url=:url&w=:width&q=:quality',
          status: 200,
        },
      ]),
    )
  })

  test.each([
    [undefined, []],
    [{}, ['/base/_next/image', '/base/_next/image']],
  ])(
    'serves the default endpoint next to a custom images.path in adapter mode only (%o)',
    async (adapterOutput, expected) => {
      const ctx = new PluginContext({
        netlifyConfig: { redirects: [] },
      } as unknown as NetlifyPluginOptions)
      ctx._requiredServerFiles = {
        config: { basePath: '/base', images: { path: '/media/image', loader: 'default' } },
      } as unknown as RequiredServerFilesManifest
      Object.defineProperty(ctx, 'adapterOutput', { value: adapterOutput })

      await setImageConfig(ctx)

      const from = ctx.netlifyConfig.redirects.map((redirect) => redirect.from)
      expect(from.filter((path) => path?.endsWith('/_next/image'))).toEqual(expected)
      expect(from).toContain('/media/image')
    },
  )
})

const allows = (pattern: string, url: string, options?: { port?: string; search?: string }) =>
  new RegExp(generateRegexFromPattern(pattern, options)).test(url)

describe('generateRegexFromPattern', () => {
  test('allows urls on the pattern host', () => {
    expect(allows('https://**.example.com/**', 'https://a.example.com/x.png')).toBe(true)
    expect(allows('https://**.example.com/**', 'https://a.b.example.com/x.png?w=1')).toBe(true)
    expect(allows('http?(s)://example.com/**', 'http://example.com/x.png')).toBe(true)
  })

  test('refuses urls that only look like they are on the pattern host', () => {
    for (const url of [
      'https://evil.test#.example.com/x.png',
      'https://evil.test?.example.com/x.png',
      'https://evil.test\\.example.com/x.png',
      'https://user@evil.test@a.example.com/x.png',
      'https://evil.test/a.example.com/x.png',
    ]) {
      expect(allows('https://**.example.com/**', url), url).toBe(false)
    }
  })

  test('refuses other ports when the pattern sets an empty or specific port', () => {
    expect(
      allows('https://**.example.com/**', 'https://a.example.com:8443/x.png', { port: '' }),
    ).toBe(false)
    expect(allows('https://**.example.com/**', 'https://a.example.com/x.png', { port: '' })).toBe(
      true,
    )
    expect(
      allows('https://**.example.com:8443/**', 'https://a.example.com:8443/x.png', {
        port: '8443',
      }),
    ).toBe(true)
  })

  test('matches the query exactly when the pattern sets search', () => {
    const options = { search: '' }
    expect(allows('https://a.example.com/**', 'https://a.example.com/x.png', options)).toBe(true)
    expect(allows('https://a.example.com/**', 'https://a.example.com/x.png?sig=1', options)).toBe(
      false,
    )
    expect(
      allows('https://a.example.com/**', 'https://a.example.com/x.png?v=1', { search: '?v=1' }),
    ).toBe(true)
    expect(
      allows('https://a.example.com/**', 'https://a.example.com/x.png?v=2', { search: '?v=1' }),
    ).toBe(false)
  })

  test('refuses encoded dot segments in the path', () => {
    expect(
      allows(
        'https://example.com/account123/**',
        'https://example.com/account123/%2e%2e/account999/x.png',
      ),
    ).toBe(false)
    expect(
      allows('https://example.com/account123/**', 'https://example.com/account123/x.png'),
    ).toBe(true)
  })
})
