import { Buffer } from 'node:buffer'

import { describe, expect, test } from 'vitest'

import { getStoredBody } from './stored-body.js'

const respond = (method: string, status: number, body: string) =>
  new Response(getStoredBody(method, { status, body: Buffer.from(body).toString('base64') }), {
    status,
  })

describe('getStoredBody', () => {
  test('a prerendered 204 is served without a body', async () => {
    const response = respond('GET', 204, '')
    expect(response.status).toBe(204)
    expect(response.body).toBeNull()
  })

  test('only a GET gets the stored body', async () => {
    expect(await respond('GET', 200, 'stored').text()).toBe('stored')
    expect(await respond('HEAD', 200, 'stored').text()).toBe('')
  })
})
