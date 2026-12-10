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

it('hands waitUntil work to the Workers ExecutionContext', async () => {
  const first = await SELF.fetch('http://example.com/background')
  expect(await first.json()).toEqual({ ran: false, attached: true })
  const second = await SELF.fetch('http://example.com/background')
  expect(await second.json()).toEqual({ ran: true, attached: true })
})
