import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import { getGoRequestPath, getMatchedPathHeader, invokeGoOutput } from './go-server.js'

// stands in for the executable Next compiles: an HTTP server on PORT
const SERVER = `#!${process.execPath}
require('node:http').createServer(async (req, res) => {
  if (req.url === '/crash') process.exit(2)
  if (req.url === '/empty') return res.writeHead(204, { allow: 'GET' }).end()
  if (req.url === '/unread') return res.writeHead(413).end('too large')
  if (req.url === '/stream') {
    res.write('first')
    req.socket.once('close', () => console.log('client gone'))
    return
  }
  let body = ''
  for await (const chunk of req) body += chunk
  res.writeHead(201, [['set-cookie', 'a=1'], ['set-cookie', 'b=2']].flat())
  res.end(JSON.stringify({ pid: process.pid, method: req.method, url: req.url, headers: req.headers, body }))
}).listen(Number(process.env.PORT), '127.0.0.1')
`

describe('invokeGoOutput', () => {
  let dir: string
  let executable: string

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'go-server-'))
    executable = join(dir, 'server.cjs')
    await writeFile(executable, SERVER)
    await chmod(executable, 0o755)
  })

  afterAll(async () => {
    await rm(dir, { recursive: true })
  })

  const invoke = (path: string, init?: RequestInit) =>
    invokeGoOutput({
      executable,
      routeId: '/users/[id]',
      path,
      request: new Request('https://example.com/requested', init),
    })

  test('forwards the request to the handler routing selected', async () => {
    const response = await invoke('/users/a%2Fb?x=1', {
      method: 'POST',
      body: 'hello',
      headers: { 'x-matched-path': '/admin', connection: 'close', 'x-custom': 'yes' },
    })
    expect(response.status).toBe(201)
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    const { headers, ...received } = await response.json()
    expect(received).toMatchObject({ method: 'POST', url: '/users/a%2Fb?x=1', body: 'hello' })
    expect(headers).toMatchObject({ 'x-matched-path': '/users/%5Bid%5D', 'x-custom': 'yes' })
    expect(headers.connection).not.toBe('close')
  })

  test('answers without a body, and without reading the request', async () => {
    const empty = await invoke('/empty', { method: 'OPTIONS' })
    expect(empty.status).toBe(204)
    expect(empty.headers.get('allow')).toBe('GET')
    const unread = await invoke('/unread', { method: 'POST', body: 'x'.repeat(1024 * 1024) })
    expect(unread.status).toBe(413)
    expect(await unread.text()).toBe('too large')
  })

  test('streams, and tells the handler when the client is gone', async () => {
    const log = vi.spyOn(console, 'log').mockReturnValue()
    const response = await invoke('/stream')
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    const { value } = await reader.read()
    expect(new TextDecoder().decode(value)).toBe('first')
    await reader.cancel()
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('client gone'))
    log.mockRestore()
  })

  test('uses one process, and starts another when it crashed', async () => {
    const getPid = async () => {
      const response = await invoke('/pid')
      const { pid } = await response.json()
      return pid
    }
    const [first, second] = await Promise.all([getPid(), getPid()])
    expect(first).toBe(second)
    await expect(invoke('/crash')).rejects.toThrow()
    await vi.waitFor(async () => expect(await getPid()).not.toBe(first))
  })

  test('fails when the executable does not start', async () => {
    const missing = { executable: join(dir, 'missing'), routeId: '/', path: '/' }
    const request = new Request('https://example.com/')
    await expect(invokeGoOutput({ ...missing, request })).rejects.toThrow('ENOENT')
  })
})

test.each([
  ['/docs/?a=1', '/alias?a=1', '/docs?a=1'],
  ['/docs/a%2Fb', '/alias', '/docs/a%2Fb'],
  // `trailingSlash: true`
  ['/docs/', '/docs/', '/docs/'],
  ['/', '/alias', '/'],
])(
  'getGoRequestPath gives %s requested as %s to the handler as %s',
  (destination, requested, path) => {
    const origin = 'https://example.com'
    expect(getGoRequestPath(new URL(destination, origin), new URL(requested, origin))).toBe(path)
  },
)

test('getMatchedPathHeader escapes what a header or the lookup could misread', () => {
  expect(getMatchedPathHeader('/')).toBe('/')
  expect(getMatchedPathHeader('/café/[...slug]')).toBe('/caf%C3%A9/%5B...slug%5D')
  expect(getMatchedPathHeader('/a 100%')).toBe('/a%20100%25')
})
