import { expect, Response } from '@playwright/test'
import { hasNodeMiddlewareSupport, nextVersionSatisfies } from '../utils/next-version-helpers.mjs'
import { test } from '../utils/playwright-helpers.js'
import { getImageSize } from 'next/dist/server/image-optimizer.js'
import type { Fixture } from '../utils/create-e2e-fixture.js'

type ExtendedWindow = Window & {
  didReload?: boolean
}

type ExtendedFixtures = {
  edgeOrNodeMiddleware: Fixture
  edgeOrNodeMiddlewarePages: Fixture
  edgeOrNodeMiddlewareI18n: Fixture
  edgeOrNodeMiddlewareI18nExcludedPaths: Fixture
  edgeOrNodeMiddlewareI18nIncludedPaths: Fixture
  edgeOrNodeMiddlewareIncludedPaths: Fixture
  edgeOrNodeMiddlewareStaticAssetMatcher: Fixture
}

for (const { expectedRuntime, isNodeMiddleware, label, testWithSwitchableMiddlewareRuntime } of [
  {
    expectedRuntime: 'edge-runtime',
    isNodeMiddleware: false,
    label: 'Edge runtime middleware',
    testWithSwitchableMiddlewareRuntime: test.extend<{}, ExtendedFixtures>({
      edgeOrNodeMiddleware: [
        async ({ middleware }, use) => {
          await use(middleware)
        },
        {
          scope: 'worker',
        },
      ],
      edgeOrNodeMiddlewarePages: [
        async ({ middlewarePages }, use) => {
          await use(middlewarePages)
        },
        {
          scope: 'worker',
        },
      ],
      edgeOrNodeMiddlewareI18n: [
        async ({ middlewareI18n }, use) => {
          await use(middlewareI18n)
        },
        {
          scope: 'worker',
        },
      ],
      edgeOrNodeMiddlewareI18nExcludedPaths: [
        async ({ middlewareI18nExcludedPaths }, use) => {
          await use(middlewareI18nExcludedPaths)
        },
        {
          scope: 'worker',
        },
      ],
      edgeOrNodeMiddlewareI18nIncludedPaths: [
        async ({ middlewareI18nIncludedPaths }, use) => {
          await use(middlewareI18nIncludedPaths)
        },
        {
          scope: 'worker',
        },
      ],
      edgeOrNodeMiddlewareIncludedPaths: [
        async ({ middlewareIncludedPaths }, use) => {
          await use(middlewareIncludedPaths)
        },
        {
          scope: 'worker',
        },
      ],
      edgeOrNodeMiddlewareStaticAssetMatcher: [
        async ({ middlewareStaticAssetMatcher }, use) => {
          await use(middlewareStaticAssetMatcher)
        },
        {
          scope: 'worker',
        },
      ],
    }),
  },
  hasNodeMiddlewareSupport()
    ? {
        expectedRuntime: 'node',
        isNodeMiddleware: true,
        label: 'Node.js runtime middleware',
        testWithSwitchableMiddlewareRuntime: test.extend<{}, ExtendedFixtures>({
          edgeOrNodeMiddleware: [
            async ({ middlewareNode }, use) => {
              await use(middlewareNode)
            },
            {
              scope: 'worker',
            },
          ],
          edgeOrNodeMiddlewarePages: [
            async ({ middlewarePagesNode }, use) => {
              await use(middlewarePagesNode)
            },
            {
              scope: 'worker',
            },
          ],
          edgeOrNodeMiddlewareI18n: [
            async ({ middlewareI18nNode }, use) => {
              await use(middlewareI18nNode)
            },
            {
              scope: 'worker',
            },
          ],
          edgeOrNodeMiddlewareI18nExcludedPaths: [
            async ({ middlewareI18nExcludedPathsNode }, use) => {
              await use(middlewareI18nExcludedPathsNode)
            },
            {
              scope: 'worker',
            },
          ],
          edgeOrNodeMiddlewareI18nIncludedPaths: [
            async ({ middlewareI18nIncludedPathsNode }, use) => {
              await use(middlewareI18nIncludedPathsNode)
            },
            {
              scope: 'worker',
            },
          ],
          edgeOrNodeMiddlewareIncludedPaths: [
            async ({ middlewareIncludedPathsNode }, use) => {
              await use(middlewareIncludedPathsNode)
            },
            {
              scope: 'worker',
            },
          ],
          edgeOrNodeMiddlewareStaticAssetMatcher: [
            async ({ middlewareStaticAssetMatcherNode }, use) => {
              await use(middlewareStaticAssetMatcherNode)
            },
            {
              scope: 'worker',
            },
          ],
        }),
      }
    : undefined,
].filter(function isDefined<T>(argument: T | undefined): argument is T {
  return typeof argument !== 'undefined'
})) {
  const test = testWithSwitchableMiddlewareRuntime

  test.describe(label, () => {
    test('Runs middleware', async ({ page, edgeOrNodeMiddleware }) => {
      const res = await page.goto(`${edgeOrNodeMiddleware.url}/test/redirect`)

      await expect(page).toHaveTitle('Simple Next App')

      const h1 = page.locator('h1')
      await expect(h1).toHaveText('Other')
    })

    test('Does not run middleware at the origin', async ({ page, edgeOrNodeMiddleware }) => {
      const res = await page.goto(`${edgeOrNodeMiddleware.url}/test/next`)

      expect(await res?.headerValue('x-deno')).toBeTruthy()
      expect(await res?.headerValue('x-node')).toBeNull()

      await expect(page).toHaveTitle('Simple Next App')

      const h1 = page.locator('h1')
      await expect(h1).toHaveText('Message from middleware: hello')

      expect(await res?.headerValue('x-runtime')).toEqual(expectedRuntime)
    })

    test('does not run middleware again for rewrite target', async ({
      page,
      edgeOrNodeMiddleware,
    }) => {
      const direct = await page.goto(`${edgeOrNodeMiddleware.url}/test/rewrite-target`)
      expect(await direct?.headerValue('x-added-rewrite-target')).toBeTruthy()

      const rewritten = await page.goto(`${edgeOrNodeMiddleware.url}/test/rewrite-loop-detect`)

      expect(await rewritten?.headerValue('x-added-rewrite-target')).toBeNull()
      const h1 = page.locator('h1')
      await expect(h1).toHaveText('Hello rewrite')

      expect(await direct?.headerValue('x-runtime')).toEqual(expectedRuntime)
    })

    test('client navigation through a Route Handler redirect to a page behind a middleware rewrite keeps the public URL', async ({
      page,
      edgeOrNodeMiddleware,
    }) => {
      // Link -> RSC fetch of the Route Handler (307 from redirect()) -> browser follows to
      // /test/public-prefix/target with RSC headers but no `_rsc` -> middleware rewrites it to
      // /test/internal-prefix/abc123/target -> Next.js (>=16.3) answers with a 307 adding `_rsc`.
      // That Location must be the public URL, otherwise the internal path ends up in the address bar
      // (and the direct-access guard in middleware turns the follow-up into a 404).
      await page.goto(`${edgeOrNodeMiddleware.url}/link-to-route-handler-redirect`)

      await page.click('text=Route Handler redirect')

      await expect(page.locator('h1')).toHaveText('Internal prefix target')
      await expect(page.getByTestId('details')).toHaveText('code=abc123 ref=xyz')
      await expect(page).toHaveURL(`${edgeOrNodeMiddleware.url}/test/public-prefix/target?ref=xyz`)

      const reload = await page.reload()
      expect(reload?.status()).toBe(200)
      await expect(page.locator('h1')).toHaveText('Internal prefix target')
    })

    test('Supports CJS dependencies in Edge Middleware', async ({ page, edgeOrNodeMiddleware }) => {
      const res = await page.goto(`${edgeOrNodeMiddleware.url}/test/next`)

      expect(await res?.headerValue('x-cjs-module-works')).toEqual('true')
      expect(await res?.headerValue('x-runtime')).toEqual(expectedRuntime)
    })

    if (expectedRuntime !== 'node' && nextVersionSatisfies('>=14.0.0')) {
      // adaptation of https://github.com/vercel/next.js/blob/8aa9a52c36f338320d55bd2ec292ffb0b8c7cb35/test/e2e/app-dir/metadata-edge/index.test.ts#L24C5-L31C7
      test('it should render OpenGraph image meta tag correctly', async ({
        page,
        middlewareOg,
      }) => {
        await page.goto(`${middlewareOg.url}/`)
        const ogURL = await page.locator('meta[property="og:image"]').getAttribute('content')
        expect(ogURL).toBeTruthy()
        const ogResponse = await fetch(new URL(new URL(ogURL!).pathname, middlewareOg.url))
        const imageBuffer = await ogResponse.arrayBuffer()
        const size = await getImageSize(Buffer.from(imageBuffer), 'png')
        expect([size.width, size.height]).toEqual([1200, 630])
      })
    }

    test.describe('json data', () => {
      const testConfigs = [
        {
          describeLabel: 'NextResponse.next() -> getServerSideProps page',
          selector: 'NextResponse.next()#getServerSideProps',
          jsonPathMatcher: '/link/next-getserversideprops.json',
        },
        {
          describeLabel: 'NextResponse.next() -> getStaticProps page',
          selector: 'NextResponse.next()#getStaticProps',
          jsonPathMatcher: '/link/next-getstaticprops.json',
        },
        {
          describeLabel: 'NextResponse.next() -> fully static page',
          selector: 'NextResponse.next()#fullyStatic',
          jsonPathMatcher: '/link/next-fullystatic.json',
        },
        {
          describeLabel: 'NextResponse.rewrite() -> getServerSideProps page',
          selector: 'NextResponse.rewrite()#getServerSideProps',
          jsonPathMatcher: '/link/rewrite-me-getserversideprops.json',
        },
        {
          describeLabel: 'NextResponse.rewrite() -> getStaticProps page',
          selector: 'NextResponse.rewrite()#getStaticProps',
          jsonPathMatcher: '/link/rewrite-me-getstaticprops.json',
        },
      ]

      // Linking to static pages reloads on rewrite for versions below 14
      if (nextVersionSatisfies('>=14.0.0')) {
        testConfigs.push({
          describeLabel: 'NextResponse.rewrite() -> fully static page',
          selector: 'NextResponse.rewrite()#fullyStatic',
          jsonPathMatcher: '/link/rewrite-me-fullystatic.json',
        })
      }

      test.describe('no 18n', () => {
        test.describe('without middleware matcher', () => {
          for (const testConfig of testConfigs) {
            test.describe(testConfig.describeLabel, () => {
              test('json data fetch', async ({ edgeOrNodeMiddlewarePages, page }) => {
                const dataFetchPromise = new Promise<Response>((resolve) => {
                  page.on('response', (response) => {
                    if (response.url().includes(testConfig.jsonPathMatcher)) {
                      resolve(response)
                    }
                  })
                })

                const pageResponse = await page.goto(`${edgeOrNodeMiddlewarePages.url}/link`)
                expect(await pageResponse?.headerValue('x-runtime')).toEqual(expectedRuntime)

                await page.hover(`[data-link="${testConfig.selector}"]`)

                const dataResponse = await dataFetchPromise

                expect(dataResponse.ok()).toBe(true)
                expect(dataResponse.headers()['x-hello-from-middleware-res']).toBe('hello')
              })

              test('navigation', async ({ edgeOrNodeMiddlewarePages, page }) => {
                const pageResponse = await page.goto(`${edgeOrNodeMiddlewarePages.url}/link`)
                expect(await pageResponse?.headerValue('x-runtime')).toEqual(expectedRuntime)

                // wait for hydration to finish before doing client navigation
                await expect(page.getByTestId('hydration')).toHaveText('hydrated', {
                  timeout: 10_000,
                })

                await page.evaluate(() => {
                  // set some value to window to check later if browser did reload and lost this state
                  ;(window as ExtendedWindow).didReload = false
                })

                await page.click(`[data-link="${testConfig.selector}"]`)

                // wait for page to be rendered
                await page.waitForSelector(`[data-page="${testConfig.selector}"]`)

                // check if browser navigation worked by checking if state was preserved
                const browserNavigationWorked =
                  (await page.evaluate(() => {
                    return (window as ExtendedWindow).didReload
                  })) === false

                // we expect client navigation to work without browser reload
                expect(browserNavigationWorked).toBe(true)
              })
            })
          }
        })

        test.describe('with matcher for specific path', () => {
          const testConfig = {
            selector: 'test',
            expectedPathname: '/test',
            jsonPathMatcher: '/test.json',
          }

          test('json data prefetch', async ({ edgeOrNodeMiddlewareIncludedPaths, page }) => {
            const dataFetchPromise = new Promise<Response>((resolve) => {
              page.on('response', (response) => {
                if (response.url().includes(testConfig.jsonPathMatcher)) {
                  resolve(response)
                }
              })
            })

            const pageResponse = await page.goto(`${edgeOrNodeMiddlewareIncludedPaths.url}/link`)
            expect(await pageResponse?.headerValue('x-runtime')).toEqual(expectedRuntime)

            await page.hover(`[data-link="${testConfig.selector}"]`)

            const dataResponse = await dataFetchPromise

            expect(dataResponse.ok()).toBe(true)
            expect(dataResponse.headers()['x-hello-from-middleware-res']).toBe('hello')
            expect(dataResponse.headers()['x-pathname']).toBe(testConfig.expectedPathname)
            expect(dataResponse.headers()['x-runtime']).toBe(expectedRuntime)
            expect(dataResponse.headers()['x-locale']).toEqual('')
          })

          test('direct json data fetch', async ({ edgeOrNodeMiddlewareIncludedPaths }) => {
            const url = `${edgeOrNodeMiddlewareIncludedPaths.url}/_next/data/build-id${testConfig.jsonPathMatcher}`
            const response = await fetch(url, {
              headers: {
                'x-nextjs-data': '1',
              },
            })

            expect(response.headers.get('x-hello-from-middleware-res')).toBe('hello')
            expect(response.headers.get('x-pathname')).toBe(testConfig.expectedPathname)
            expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
            expect(response.headers.get('x-locale')).toEqual('')
          })
        })
      })

      test.describe('with 18n', () => {
        for (const { localeLabel, pageWithLinksPathname, localePrefix, expectedLocale } of [
          {
            localeLabel: 'implicit default locale',
            pageWithLinksPathname: '/link',
            localePrefix: '',
            expectedLocale: 'en',
          },
          {
            localeLabel: 'explicit default locale',
            pageWithLinksPathname: '/en/link',
            localePrefix: '/en',
            expectedLocale: 'en',
          },
          {
            localeLabel: 'explicit non-default locale',
            pageWithLinksPathname: '/fr/link',
            localePrefix: '/fr',
            expectedLocale: 'fr',
          },
        ]) {
          test.describe(localeLabel, () => {
            test.describe('without middleware matcher', () => {
              for (const testConfig of testConfigs) {
                test.describe(testConfig.describeLabel, () => {
                  test('json data fetch', async ({ edgeOrNodeMiddlewareI18n, page }) => {
                    const dataFetchPromise = new Promise<Response>((resolve) => {
                      page.on('response', (response) => {
                        if (response.url().includes(testConfig.jsonPathMatcher)) {
                          resolve(response)
                        }
                      })
                    })

                    const pageResponse = await page.goto(
                      `${edgeOrNodeMiddlewareI18n.url}${pageWithLinksPathname}`,
                    )
                    expect(await pageResponse?.headerValue('x-runtime')).toEqual(expectedRuntime)

                    await page.hover(`[data-link="${testConfig.selector}"]`)

                    const dataResponse = await dataFetchPromise

                    expect(dataResponse.ok()).toBe(true)
                    expect(dataResponse.headers()['x-hello-from-middleware-res']).toBe('hello')
                  })

                  test('navigation', async ({ edgeOrNodeMiddlewareI18n, page }) => {
                    const pageResponse = await page.goto(
                      `${edgeOrNodeMiddlewareI18n.url}${pageWithLinksPathname}`,
                    )
                    expect(await pageResponse?.headerValue('x-runtime')).toEqual(expectedRuntime)

                    // wait for hydration to finish before doing client navigation
                    await expect(page.getByTestId('hydration')).toHaveText('hydrated', {
                      timeout: 10_000,
                    })

                    await page.evaluate(() => {
                      // set some value to window to check later if browser did reload and lost this state
                      ;(window as ExtendedWindow).didReload = false
                    })

                    await page.click(`[data-link="${testConfig.selector}"]`)

                    // wait for page to be rendered
                    await page.waitForSelector(`[data-page="${testConfig.selector}"]`)

                    // check if browser navigation worked by checking if state was preserved
                    const browserNavigationWorked =
                      (await page.evaluate(() => {
                        return (window as ExtendedWindow).didReload
                      })) === false

                    // we expect client navigation to work without browser reload
                    expect(browserNavigationWorked).toBe(true)
                  })
                })
              }
            })
            test.describe('with matcher for specific path', () => {
              const testConfig = {
                selector: 'test',
                expectedPathname: '/test',
                jsonPathMatcher: '/test.json',
              }

              test('json data prefetch', async ({
                edgeOrNodeMiddlewareI18nIncludedPaths,
                page,
              }) => {
                const dataFetchPromise = new Promise<Response>((resolve) => {
                  page.on('response', (response) => {
                    if (response.url().includes(testConfig.jsonPathMatcher)) {
                      resolve(response)
                    }
                  })
                })

                const pageResponse = await page.goto(
                  `${edgeOrNodeMiddlewareI18nIncludedPaths.url}${pageWithLinksPathname}`,
                )
                expect(await pageResponse?.headerValue('x-runtime')).toEqual(expectedRuntime)

                await page.hover(`[data-link="${testConfig.selector}"]`)

                const dataResponse = await dataFetchPromise

                expect(dataResponse.ok()).toBe(true)
                expect(dataResponse.headers()['x-hello-from-middleware-res']).toBe('hello')
                expect(dataResponse.headers()['x-pathname']).toBe(testConfig.expectedPathname)
                expect(dataResponse.headers()['x-runtime']).toBe(expectedRuntime)
                expect(dataResponse.headers()['x-locale']).toBe(expectedLocale)
              })

              test('direct json data fetch', async ({ edgeOrNodeMiddlewareI18nIncludedPaths }) => {
                const url = `${edgeOrNodeMiddlewareI18nIncludedPaths.url}/_next/data/build-id${localePrefix}${testConfig.jsonPathMatcher}`
                const response = await fetch(url, {
                  headers: {
                    'x-nextjs-data': '1',
                  },
                })

                expect(response.headers.get('x-hello-from-middleware-res')).toBe('hello')
                expect(response.headers.get('x-pathname')).toBe(testConfig.expectedPathname)
                expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
                expect(response.headers.get('x-locale')).toBe(expectedLocale)
              })
            })
          })
        }
      })
    })

    // those tests use `fetch` instead of `page.goto` intentionally to avoid potential client rendering
    // hiding any potential edge/server issues
    test.describe('Middleware with i18n and excluded paths', () => {
      const DEFAULT_LOCALE = 'en'

      /** helper function to extract JSON data from page rendering data with `<pre>{JSON.stringify(data)}</pre>` */
      function extractDataFromHtml(html: string): Record<string, any> {
        const match = html.match(/<pre>(?<rawInput>[^<]+)<\/pre>/)
        if (!match || !match.groups?.rawInput) {
          console.error('<pre> not found in html input', {
            html,
          })
          throw new Error('Failed to extract data from HTML')
        }

        const { rawInput } = match.groups
        const unescapedInput = rawInput.replaceAll('&quot;', '"')
        try {
          return JSON.parse(unescapedInput)
        } catch (originalError) {
          console.error('Failed to parse JSON', {
            originalError,
            rawInput,
            unescapedInput,
          })
        }
        throw new Error('Failed to extract data from HTML')
      }

      // those tests hit paths ending with `/json` which has special handling in middleware
      // to return JSON response from middleware itself
      test.describe('Middleware response path', () => {
        test('should match on non-localized not excluded page path', async ({
          edgeOrNodeMiddlewareI18nExcludedPaths,
        }) => {
          const response = await fetch(`${edgeOrNodeMiddlewareI18nExcludedPaths.url}/json`)

          expect(response.headers.get('x-test-used-middleware')).toBe('true')
          expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
          expect(response.status).toBe(200)

          const { nextUrlPathname, nextUrlLocale } = await response.json()

          expect(nextUrlPathname).toBe('/json')
          expect(nextUrlLocale).toBe(DEFAULT_LOCALE)
        })

        test('should match on localized not excluded page path', async ({
          edgeOrNodeMiddlewareI18nExcludedPaths,
        }) => {
          const response = await fetch(`${edgeOrNodeMiddlewareI18nExcludedPaths.url}/fr/json`)

          expect(response.headers.get('x-test-used-middleware')).toBe('true')
          expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
          expect(response.status).toBe(200)

          const { nextUrlPathname, nextUrlLocale } = await response.json()

          expect(nextUrlPathname).toBe('/json')
          expect(nextUrlLocale).toBe('fr')
        })
      })

      // those tests hit paths that don't end with `/json` while still satisfying middleware matcher
      // so middleware should pass them through to origin
      test.describe('Middleware passthrough', () => {
        test('should match on non-localized not excluded page path', async ({
          edgeOrNodeMiddlewareI18nExcludedPaths,
        }) => {
          const response = await fetch(`${edgeOrNodeMiddlewareI18nExcludedPaths.url}/html`)

          expect(response.headers.get('x-test-used-middleware')).toBe('true')
          expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
          expect(response.status).toBe(200)
          expect(response.headers.get('content-type')).toMatch(/text\/html/)

          const html = await response.text()
          const { locale, params } = extractDataFromHtml(html)

          expect(params).toMatchObject({ catchall: ['html'] })
          expect(locale).toBe(DEFAULT_LOCALE)
        })

        test('should match on localized not excluded page path', async ({
          edgeOrNodeMiddlewareI18nExcludedPaths,
        }) => {
          const response = await fetch(`${edgeOrNodeMiddlewareI18nExcludedPaths.url}/fr/html`)

          expect(response.headers.get('x-test-used-middleware')).toBe('true')
          expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
          expect(response.status).toBe(200)
          expect(response.headers.get('content-type')).toMatch(/text\/html/)

          const html = await response.text()
          const { locale, params } = extractDataFromHtml(html)

          expect(params).toMatchObject({ catchall: ['html'] })
          expect(locale).toBe('fr')
        })
      })

      // those tests hit paths that don't satisfy middleware matcher, so should go directly to origin
      // without going through middleware
      test.describe('Middleware skipping (paths not satisfying middleware matcher)', () => {
        test('should NOT match on non-localized excluded API path', async ({
          edgeOrNodeMiddlewareI18nExcludedPaths,
        }) => {
          const response = await fetch(`${edgeOrNodeMiddlewareI18nExcludedPaths.url}/api/html`)

          expect(response.headers.get('x-test-used-middleware')).not.toBe('true')
          expect(response.status).toBe(200)

          const { params } = await response.json()

          expect(params).toMatchObject({ catchall: ['html'] })
        })

        test('should NOT match on non-localized excluded page path', async ({
          edgeOrNodeMiddlewareI18nExcludedPaths,
        }) => {
          const response = await fetch(`${edgeOrNodeMiddlewareI18nExcludedPaths.url}/excluded`)

          expect(response.headers.get('x-test-used-middleware')).not.toBe('true')
          expect(response.status).toBe(200)
          expect(response.headers.get('content-type')).toMatch(/text\/html/)

          const html = await response.text()
          const { locale, params } = extractDataFromHtml(html)

          expect(params).toMatchObject({ catchall: ['excluded'] })
          expect(locale).toBe(DEFAULT_LOCALE)
        })

        test('should NOT match on localized excluded page path', async ({
          edgeOrNodeMiddlewareI18nExcludedPaths,
        }) => {
          const response = await fetch(`${edgeOrNodeMiddlewareI18nExcludedPaths.url}/fr/excluded`)

          expect(response.headers.get('x-test-used-middleware')).not.toBe('true')
          expect(response.status).toBe(200)
          expect(response.headers.get('content-type')).toMatch(/text\/html/)

          const html = await response.text()
          const { locale, params } = extractDataFromHtml(html)

          expect(params).toMatchObject({ catchall: ['excluded'] })
          expect(locale).toBe('fr')
        })
      })
    })

    test('requests with different encoding than matcher match anyway', async ({
      edgeOrNodeMiddlewareStaticAssetMatcher,
    }) => {
      const response = await fetch(
        `${edgeOrNodeMiddlewareStaticAssetMatcher.url}/hello%2Fworld.txt`,
      )

      // middleware was not skipped
      expect(await response.text()).toBe('hello from middleware')
      expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
    })

    // These tests check on a deployed site that after an RSC prefetch of a URL, the CDN still serves HTML
    // for a regular navigation to it, and that the HTML response is served from the CDN cache.
    // That the responses are cacheable and vary on RSC request headers is asserted in
    // tests/integration/middleware.test.ts ("RSC cache poisoning").
    test.describe('RSC cache poisoning', () => {
      test('Middleware rewrite', async ({ page, edgeOrNodeMiddleware }) => {
        const prefetchResponsePromise = new Promise<Response>((resolve) => {
          page.on('response', (response) => {
            if (
              (response.url().includes('/test/rewrite-to-cached-page') ||
                response.url().includes('/caching-rewrite-target')) &&
              response.status() === 200
            ) {
              resolve(response)
            }
          })
        })
        await page.goto(`${edgeOrNodeMiddleware.url}/link-to-rewrite-to-cached-page`)

        // ensure prefetch
        await page.hover('text=NextResponse.rewrite')

        // wait for prefetch request to finish
        const prefetchResponse = await prefetchResponsePromise

        // ensure prefetch respond with RSC data
        expect(prefetchResponse.headers()['content-type']).toMatch(/text\/x-component/)

        const htmlResponse = await page.goto(
          `${edgeOrNodeMiddleware.url}/test/rewrite-to-cached-page`,
        )

        // ensure we get HTML response
        expect(htmlResponse?.headers()['content-type']).toMatch(/text\/html/)

        // navigate again to check the HTML response was cached and is still served for regular navigation
        const cachedHtmlResponse = await page.goto(
          `${edgeOrNodeMiddleware.url}/test/rewrite-to-cached-page`,
        )
        expect(cachedHtmlResponse?.headers()['content-type']).toMatch(/text\/html/)
        expect(cachedHtmlResponse?.headers()['cache-status']).toMatch(
          /"Netlify (Edge|Durable)"; hit/m,
        )
      })

      test('Middleware redirect', async ({ page, edgeOrNodeMiddleware }) => {
        const prefetchResponsePromise = new Promise<Response>((resolve) => {
          page.on('response', (response) => {
            if (response.url().includes('/caching-redirect-target') && response.status() === 200) {
              resolve(response)
            }
          })
        })
        await page.goto(`${edgeOrNodeMiddleware.url}/link-to-redirect-to-cached-page`)

        // ensure prefetch
        await page.hover('text=NextResponse.redirect')

        // wait for prefetch request to finish
        const prefetchResponse = await prefetchResponsePromise

        // ensure prefetch respond with RSC data
        expect(prefetchResponse.headers()['content-type']).toMatch(/text\/x-component/)

        const htmlResponse = await page.goto(
          `${edgeOrNodeMiddleware.url}/test/redirect-to-cached-page`,
        )

        // ensure we get HTML response
        expect(htmlResponse?.headers()['content-type']).toMatch(/text\/html/)

        // navigate again to check the HTML response was cached and is still served for regular navigation
        const cachedHtmlResponse = await page.goto(
          `${edgeOrNodeMiddleware.url}/test/redirect-to-cached-page`,
        )
        expect(cachedHtmlResponse?.headers()['content-type']).toMatch(/text\/html/)
        expect(cachedHtmlResponse?.headers()['cache-status']).toMatch(
          /"Netlify (Edge|Durable)"; hit/m,
        )
      })
    })

    if (isNodeMiddleware) {
      // Node.js Middleware specific tests to test features not available in Edge Runtime
      test.describe('Node.js Middleware specific', () => {
        test.describe('npm package manager', () => {
          test('node:crypto module', async ({ middlewareNodeRuntimeSpecific }) => {
            const response = await fetch(`${middlewareNodeRuntimeSpecific.url}/test/crypto`)
            expect(response.status).toBe(200)
            const body = await response.json()
            expect(
              body.random,
              'random should have 16 random bytes generated with `randomBytes` function from node:crypto in hex format',
            ).toMatch(/[0-9a-f]{32}/)
          })

          test('node:http(s) module', async ({ middlewareNodeRuntimeSpecific }) => {
            const response = await fetch(`${middlewareNodeRuntimeSpecific.url}/test/http`)
            expect(response.status).toBe(200)
            const body = await response.json()
            expect(
              body.proxiedWithHttpRequest,
              'proxiedWithHttpRequest should be the result of `http.request` from node:http fetching static asset',
            ).toStrictEqual({ hello: 'world' })
          })

          test('node:path module', async ({ middlewareNodeRuntimeSpecific }) => {
            const response = await fetch(`${middlewareNodeRuntimeSpecific.url}/test/path`)
            expect(response.status).toBe(200)
            const body = await response.json()
            expect(
              body.joined,
              'joined should be the result of `join` function from node:path',
            ).toBe('a/b')
          })
        })

        test.describe('pnpm package manager', () => {
          test('node:crypto module', async ({ middlewareNodeRuntimeSpecificPnpm }) => {
            const response = await fetch(`${middlewareNodeRuntimeSpecificPnpm.url}/test/crypto`)
            expect(response.status).toBe(200)
            const body = await response.json()
            expect(
              body.random,
              'random should have 16 random bytes generated with `randomBytes` function from node:crypto in hex format',
            ).toMatch(/[0-9a-f]{32}/)
          })

          test('node:http(s) module', async ({ middlewareNodeRuntimeSpecificPnpm }) => {
            const response = await fetch(`${middlewareNodeRuntimeSpecificPnpm.url}/test/http`)
            expect(response.status).toBe(200)
            const body = await response.json()
            expect(
              body.proxiedWithHttpRequest,
              'proxiedWithHttpRequest should be the result of `http.request` from node:http fetching static asset',
            ).toStrictEqual({ hello: 'world' })
          })

          test('node:path module', async ({ middlewareNodeRuntimeSpecificPnpm }) => {
            const response = await fetch(`${middlewareNodeRuntimeSpecificPnpm.url}/test/path`)
            expect(response.status).toBe(200)
            const body = await response.json()
            expect(
              body.joined,
              'joined should be the result of `join` function from node:path',
            ).toBe('a/b')
          })
        })
      })
    }
  })
}

// this test is using pinned next version that doesn't support node middleware
test("requests with x-middleware-subrequest don't skip middleware (GHSA-f82v-jwr5-mffw)", async ({
  middlewareSubrequestVuln,
}) => {
  const response = await fetch(`${middlewareSubrequestVuln.url}`, {
    headers: {
      'x-middleware-subrequest': 'middleware:middleware:middleware:middleware:middleware',
    },
  })

  // middleware was not skipped
  expect(response.headers.get('x-test-used-middleware')).toBe('true')

  // ensure we are testing version before the fix for self hosted
  expect(response.headers.get('x-test-used-next-version')).toBe('15.1.11')
})
