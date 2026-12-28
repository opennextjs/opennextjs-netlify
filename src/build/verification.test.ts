import { describe, expect, test, vi } from 'vitest'

import type { PluginContext } from './plugin-context.js'
import { verifyNoGoOutputs } from './verification.js'

function verify(outputs: object | null) {
  const failBuild = vi.fn()
  verifyNoGoOutputs({
    adapterOutput: outputs && { outputs },
    failBuild,
  } as unknown as PluginContext)
  return failBuild
}

describe('verifyNoGoOutputs', () => {
  test('fails the build and names the Go routes and Proxy', () => {
    const failBuild = verify({
      appRoutes: [
        { pathname: '/api/go', runtime: 'go' },
        { pathname: '/api/js', runtime: 'nodejs' },
      ],
      middleware: { runtime: 'go' },
    })
    expect(failBuild).toHaveBeenCalledOnce()
    const [[message]] = failBuild.mock.calls
    expect(message).toContain('- /api/go (route.go)')
    expect(message).toContain('- Proxy (proxy.go)')
    expect(message).not.toContain('/api/js')
  })

  test('accepts JavaScript outputs and builds without the adapter', () => {
    const appRoutes = [
      { pathname: '/api/js', runtime: 'nodejs' },
      { pathname: '/api/edge', runtime: 'edge' },
    ]
    expect(verify({ appRoutes, middleware: { runtime: 'edge' } })).not.toHaveBeenCalled()
    expect(verify({ appRoutes })).not.toHaveBeenCalled()
    expect(verify(null)).not.toHaveBeenCalled()
  })
})
