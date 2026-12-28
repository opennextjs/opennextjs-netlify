import os from 'node:os'

import { assertEquals } from 'https://deno.land/std@0.175.0/testing/asserts.ts'

Deno.test({
  name: 'node:os functions packages call while they load do not throw without sys permission',
  permissions: { env: true, read: true, sys: false },
  async fn() {
    // the shim is a fragment whose relative import only resolves where it's inlined
    const shim = await Deno.readTextFile(new URL('./node.js', import.meta.url))
    const source = shim.replace(/^import \{ registerCJSModules \}.*$/m, '')
    await import(`data:text/javascript,${encodeURIComponent(source)}`)

    assertEquals(os.homedir(), '/')
    assertEquals(os.hostname(), 'localhost')
    assertEquals(os.cpus(), [])
    assertEquals(os.networkInterfaces(), {})
  },
})
