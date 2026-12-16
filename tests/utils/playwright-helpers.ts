import {
  test as base,
  PlaywrightWorkerArgs,
  WorkerFixture,
  Page,
  Response,
  expect,
} from '@playwright/test'
import { Fixture, fixtureFactories } from './create-e2e-fixture'

const makeE2EFixture = (
  createFixture: () => Promise<Fixture>,
): [WorkerFixture<Fixture, PlaywrightWorkerArgs>, { scope: 'worker' }] => [
  async ({}, use) => {
    const fixture = await createFixture()
    await use(fixture)
    await fixture.cleanup() // TODO: replace false with info about test results
  },
  { scope: 'worker' },
]

// React hydration failures: minified production codes (418 hydration failed, 423 root switched to
// client rendering, 425 text content mismatch) and their development-mode messages
const HYDRATION_ERROR =
  /Minified React error #(418|423|425)\b|Hydration failed|error while hydrating|didn't match the client/i

export const test = base.extend<
  {
    ensureNoHydrationErrors: void
    ensureStaticAssetsHaveImmutableCacheControl: void
    takeScreenshot: void
    pollUntilHeadersMatch: (
      url: string,
      options: Parameters<Page['goto']>[1] & {
        headersToMatch: Record<string, RegExp | Array<RegExp>>
        headersNotMatchedMessage?: string
      },
    ) => ReturnType<Page['goto']>
  },
  {
    [Property in keyof typeof fixtureFactories]: Fixture
  }
>({
  ...Object.fromEntries(
    Object.entries(fixtureFactories).map(([key, f]) => [key, makeE2EFixture(f)]),
  ),
  pollUntilHeadersMatch: async ({ page }, use) => {
    await use(async (url, options) => {
      const start = Date.now()
      const timeout = options.timeout || 10000
      const { headersToMatch, headersNotMatchedMessage, ...gotoOptions } = options
      let response: Awaited<ReturnType<Page['goto']>>

      pollLoop: do {
        response = await page.goto(url, gotoOptions)

        for (const [header, expected] of Object.entries(headersToMatch)) {
          const actual = response?.headers()[header]

          if (!actual) {
            await new Promise((r) => setTimeout(r, 100))
            continue pollLoop
          }

          const headerMatches = Array.isArray(expected) ? expected : [expected]

          for (const match of headerMatches) {
            if (!match.test(actual)) {
              await new Promise((r) => setTimeout(r, 100))
              continue pollLoop
            }
          }
        }

        return response
      } while (Date.now() - start <= timeout)

      // if we didn't return a matching response - we will fail with regular assertions
      for (const [header, expected] of Object.entries(headersToMatch)) {
        const actual = response?.headers()[header]

        const headerMatches = Array.isArray(expected) ? expected : [expected]
        for (const match of headerMatches) {
          expect(actual, headersNotMatchedMessage).toMatch(match)
        }
      }

      return response
    })
  },
  takeScreenshot: [
    async ({ page }, use, testInfo) => {
      await use()

      if (testInfo.status !== testInfo.expectedStatus) {
        const screenshotPath = testInfo.outputPath(`failure.png`)
        // Add it to the report to see the failure immediately
        testInfo.attachments.push({
          name: 'failure',
          path: screenshotPath,
          contentType: 'image/png',
        })
        await page.screenshot({ path: screenshotPath, timeout: 5000 })
      }
    },
    { auto: true },
  ],
  ensureNoHydrationErrors: [
    async ({ context }, use) => {
      const errors: string[] = []

      context.on('weberror', (webError) => {
        const message = webError.error().message
        if (HYDRATION_ERROR.test(message)) {
          errors.push(`${webError.page()?.url()}: ${message}`)
        }
      })
      context.on('console', (consoleMessage) => {
        if (consoleMessage.type() === 'error' && HYDRATION_ERROR.test(consoleMessage.text())) {
          errors.push(`${consoleMessage.page()?.url()}: ${consoleMessage.text()}`)
        }
      })

      await use()

      expect(errors, 'React hydration errors were reported in the browser').toEqual([])
    },
    { auto: true },
  ],
  ensureStaticAssetsHaveImmutableCacheControl: [
    async ({ page }, use) => {
      page.on('response', (response) => {
        if (response.url().includes('/_next/static/')) {
          expect(
            response.headers()['cache-control'],
            `_next/static asset (${response.url()}) should have immutable cache control`,
          ).toContain('public,max-age=31536000,immutable')
        }
      })

      await use()
    },
    { auto: true },
  ],
})

const normalizeETag = (etag: string | undefined) => etag?.trim().replace(/^W\//, '')

/**
 * With browser cache enabled (like for regular users), repeat navigations to pages with
 * `cache-control: public, max-age=0, must-revalidate` are conditional requests (`If-None-Match`).
 * If the CDN determines that browser's copy is still current, it answers with `304 Not Modified`
 * and browser reuses its cached body. Playwright still reports such response as `200`, with
 * headers from browser cache updated with headers from the 304. A 304 is produced by the CDN
 * Edge itself, so `cache-status` only contains "Netlify Edge" entry and headers set by upstream
 * (Durable cache, Next.js) are not part of it.
 *
 * Use this to relax assertions on upstream headers for such responses - content assertions
 * should still be used to verify that user sees expected content.
 */
export async function isNotModifiedRevalidation(response: Response | null): Promise<boolean> {
  if (!response) {
    return false
  }
  const ifNoneMatch = normalizeETag((await response.request().allHeaders())['if-none-match'])
  const etag = normalizeETag((await response.allHeaders())['etag'])
  return Boolean(ifNoneMatch && etag && ifNoneMatch === etag)
}

/**
 * Repeats the request that produced a navigation response, outside of the browser cache, so the
 * response comes from the CDN and its `cache-status` shows where it was served from (repeat
 * browser navigations can be conditional requests answered with a 304, see
 * `isNotModifiedRevalidation`). The browser's `accept-encoding` is sent because the CDN cache
 * varies on it.
 */
export async function refetchWithoutBrowserCache(response: Response | null) {
  if (!response) {
    throw new Error('No response to refetch')
  }
  const acceptEncoding = (await response.request().allHeaders())['accept-encoding']
  const refetchedResponse = await fetch(response.url(), {
    headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {},
  })
  await refetchedResponse.body?.cancel()
  return refetchedResponse
}
