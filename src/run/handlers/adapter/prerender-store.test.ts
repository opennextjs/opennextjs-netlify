import { Buffer } from 'node:buffer'

import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { PrerenderGroupBlob } from '../../../shared/blob-types.cjs'

import type { PrerenderGroup, PrerenderOutput } from './manifest.js'
import { servePrerenderGroup } from './prerender-store.js'
import { FetchSink, type Outcome, type ResponseSink } from './sink.js'
import type { ProduceRequest } from './types.js'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  invokeHandler: vi.fn(),
  isAnyTagStaleOrExpired: vi.fn(),
}))

vi.mock('./manifest.js', () => ({
  basePath: '',
  manifest: { config: {} },
  computeOutputsById: new Map([['page', { router: 'app' }]]),
}))
vi.mock('./invoke.js', () => ({ invokeHandler: mocks.invokeHandler }))
vi.mock('./ppr.js', () => ({ resumePrerender: vi.fn() }))
vi.mock('../../storage/storage.cjs', () => ({
  getMemoizedKeyValueStoreBackedByRegionalBlobStore: () => ({ get: mocks.get, set: mocks.set }),
}))
vi.mock('../tags-handler.cjs', () => ({
  isAnyTagStaleOrExpired: mocks.isAnyTagStaleOrExpired,
  purgeEdgeCache: vi.fn(),
  toCdnCacheTag: (tag: string) => tag,
}))

const entry = { pathname: '/page', parentOutputId: 'page' } as unknown as PrerenderOutput
const group = { entry, members: [entry] } as unknown as Required<PrerenderGroup>

const storedPage: PrerenderGroupBlob = {
  lastModified: Date.now() - 1000,
  revalidate: false,
  expire: undefined,
  tags: ['_N_T_/page'],
  variants: {
    '/page': { status: 200, headers: {}, body: Buffer.from('previous').toString('base64') },
  },
}

async function serve() {
  const sink = new FetchSink()
  const args = {
    request: new Request('https://example.com/page'),
    requestContext: { trackBackgroundWork: vi.fn() },
    resolution: {},
  } as unknown as ProduceRequest
  await servePrerenderGroup({ variant: entry, group }, args, sink)
  const response = await sink.response
  return { status: response.status, body: await response.text(), described: sink.described }
}

function renderResult(response: Response | 'failed') {
  mocks.invokeHandler.mockImplementation(
    async (_output: unknown, _args: unknown, sink: ResponseSink): Promise<Outcome> =>
      response === 'failed' ? 'failed' : sink.send(response, { kind: 'next' }),
  )
}

describe('servePrerenderGroup with an expired page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.get.mockResolvedValue(storedPage)
    mocks.isAnyTagStaleOrExpired.mockResolvedValue({ stale: true, expired: true })
  })

  test('keeps the previous page, as stale, when it fails to regenerate', async () => {
    renderResult('failed')
    const { status, body, described } = await serve()
    expect({ status, body }).toEqual({ status: 200, body: 'previous' })
    expect(described).toMatchObject({ kind: 'stored', cache: { nextCache: 'STALE' } })
    expect(mocks.set).not.toHaveBeenCalled()
  })

  test('answers 500 when there is no previous page', async () => {
    mocks.get.mockResolvedValue(null)
    renderResult('failed')
    expect(await serve()).toMatchObject({ status: 500 })
  })

  test.each([200, 404])('serves and stores a regenerated %i', async (status) => {
    renderResult(new Response('new', { status, headers: { 'cache-control': 's-maxage=31536000' } }))
    expect(await serve()).toMatchObject({ status, body: 'new' })
    expect(mocks.set).toHaveBeenCalledOnce()
  })
})
