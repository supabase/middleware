import { SELF } from 'cloudflare:test'
import { expect, it } from 'vitest'

it('the built engine serves a pipeline inside workerd', async () => {
  const res = await SELF.fetch('http://example.com/')
  expect(await res.json()).toEqual({
    runtime: 'workerd',
    atModuleLoad: null,
    env: 'from-binding',
    upstreamKeys: [],
    handlerKeys: ['probe'],
    isCtx: true,
  })
})

it('bufferRequestInPlace makes a workerd Request body readable twice', async () => {
  const res = await SELF.fetch('http://example.com/in-place', {
    method: 'POST',
    body: '{"a":1}',
  })
  expect(await res.json()).toEqual({ peeked: '{"a":1}', route: { a: 1 } })
})
