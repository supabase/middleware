import { describe, expect, it } from 'vitest'

import {
  bufferRequest,
  bufferRequestInPlace,
  getEnv,
  isContext,
  runtimeName,
  seedContext,
} from './runtime.js'
import { defineMiddleware } from './define-middleware.js'
import { pipeline } from './pipeline.js'

describe('importable env access (getEnv)', () => {
  it('detects the test runner as node (std-env)', () => {
    expect(runtimeName).toBe('node')
  })

  it('reads string bindings from the captured platform env first (Workers arg 2)', () => {
    seedContext({ API_KEY: 'abc', NUM: 1 })
    expect(getEnv('API_KEY')).toBe('abc')
    expect(getEnv('NUM')).toBeUndefined() // non-string binding is never coerced
    expect(getEnv('MISSING')).toBeUndefined()
  })

  it('falls back to the host env for keys not in the platform env', () => {
    const { env } = (
      globalThis as unknown as {
        process: { env: Record<string, string | undefined> }
      }
    ).process
    env.__WM_TEST__ = 'present'
    try {
      seedContext({ OTHER: 'x' })
      expect(getEnv('__WM_TEST__')).toBe('present')
      // A platform binding with the same key shadows the host env.
      seedContext({ __WM_TEST__: 'shadow' })
      expect(getEnv('__WM_TEST__')).toBe('shadow')
    } finally {
      delete env.__WM_TEST__
      seedContext({}) // clear the stash so other tests see a clean slate
    }
  })

  it('is undefined-safe with no platform env and no matching host var', () => {
    seedContext({})
    expect(getEnv('__WM_MISSING__')).toBeUndefined()
  })
})

describe('context marker (entry detection)', () => {
  it('recognizes seeded contexts; platform objects and non-objects are not contexts', () => {
    expect(isContext(seedContext())).toBe(true)
    expect(isContext({ SECRET: 's' })).toBe(false)
    expect(isContext(undefined)).toBe(false)
    expect(isContext(null)).toBe(false)
  })

  it('the marker survives object spread, so it flows through every ctx merge', () => {
    const ctx = seedContext()
    expect(isContext({ ...ctx, contributed: 1 })).toBe(true)
  })

  it('does not surface in Object.keys — ctx holds only middleware contributions', () => {
    expect(Object.keys(seedContext())).toEqual([])
  })
})

describe('bufferRequest (host entry points)', () => {
  const post = () =>
    new Request('http://localhost/', { method: 'POST', body: '{"a":1}' })

  const peek = defineMiddleware<'peek', void, Record<never, never>, string>({
    key: 'peek',
    run: () => async (req) => ({ peek: await req.text() }),
  })

  // `ctx: object` because a bare hand-rolled entry is a widened entry: it folds
  // an index signature onto the accumulated context (see `Widened`).
  const readTwice = async (req: Request, ctx: object) =>
    Response.json({
      peek: (ctx as { peek: string }).peek,
      handler: await req.text(),
    })

  it('lets a middleware and the handler each read the body', async () => {
    const app = pipeline([peek()], readTwice)
    const res = await app(post())
    expect(await res.json()).toEqual({ peek: '{"a":1}', handler: '{"a":1}' })
  })

  it('a host entry that seeds without buffering hands down a single-use body', async () => {
    // A hand-rolled entry that calls `seedContext` but not `bufferRequest` is a
    // valid upstream for every layer below it, and all of them then share one
    // single-use stream — so whichever reads first locks out the rest.
    const unbuffered =
      (handler: (req: Request, ctx: object) => Promise<Response>) =>
      (req: Request, arg?: unknown) =>
        handler(req, isContext(arg) ? arg : seedContext(arg))

    const app = pipeline([unbuffered, peek()], readTwice)
    await expect(app(post())).rejects.toThrow(/already been read/)
  })

  it('buffering alongside seeding fixes it', async () => {
    const buffered =
      (handler: (req: Request, ctx: object) => Promise<Response>) =>
      (req: Request, arg?: unknown) =>
        handler(
          isContext(arg) || !req.body ? req : bufferRequest(req),
          isContext(arg) ? arg : seedContext(arg),
        )

    const app = pipeline([buffered, peek()], readTwice)
    const res = await app(post())
    expect(await res.json()).toEqual({ peek: '{"a":1}', handler: '{"a":1}' })
  })

  it('gives each reader its own bytes: writing into one read leaves later reads intact', async () => {
    // e.g. zeroing a secret in place after verifying a signature over it
    const scrub = defineMiddleware<'scrub', void, Record<never, never>, true>({
      key: 'scrub',
      run: () => async (req) => {
        new Uint8Array(await req.arrayBuffer()).fill(0)
        return { scrub: true }
      },
    })

    const app = pipeline(
      [scrub()],
      async (req) => new Response(await req.text()),
    )
    const res = await app(post())
    expect(await res.text()).toBe('{"a":1}')
  })

  it('gives each reader its own buffer: detaching one read leaves later reads intact', async () => {
    // e.g. transferring the bytes to a worker
    const hand = defineMiddleware<'hand', void, Record<never, never>, true>({
      key: 'hand',
      run: () => async (req) => {
        const buf = await req.arrayBuffer()
        structuredClone(buf, { transfer: [buf] })
        return { hand: true }
      },
    })

    const app = pipeline(
      [hand()],
      async (req) => new Response(await req.text()),
    )
    const res = await app(post())
    expect(await res.text()).toBe('{"a":1}')
  })

  it('blob() carries the content-type, as a native Request does', async () => {
    const init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    }
    const native = await new Request('http://localhost/', init).blob()
    const buffered = await bufferRequest(
      new Request('http://localhost/', init),
    ).blob()
    expect(native.type).toBe('application/json')
    expect(buffered.type).toBe(native.type)
  })
})

describe('bufferRequestInPlace (frameworks that keep the same Request)', () => {
  const post = (init: RequestInit = {}) =>
    new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
      ...init,
    })

  it('returns the same request, readable more than once in every form', async () => {
    const req = post()
    expect(bufferRequestInPlace(req)).toBe(req)

    expect(await req.text()).toBe('{"a":1}')
    expect(await req.json()).toEqual({ a: 1 })
    expect(new TextDecoder().decode(await req.arrayBuffer())).toBe('{"a":1}')
    // `bytes` is newer than the TypeScript floor's lib, hence the cast.
    const bytes = await (
      req as unknown as { bytes(): Promise<Uint8Array> }
    ).bytes()
    expect(new TextDecoder().decode(bytes)).toBe('{"a":1}')
    const blob = await req.blob()
    expect(blob.type).toBe('application/json')
    expect(await blob.text()).toBe('{"a":1}')
    expect(req instanceof Request).toBe(true)
    expect(Object.keys(req)).toEqual([])
  })

  it('lets a stack and the route read the body of the same object', async () => {
    // A framework bridge: the stack sees the request, and the route then reads
    // the very same object, with no way to hand it a replacement.
    const req = post()
    const peek = defineMiddleware<'peek', void, Record<never, never>, string>({
      key: 'peek',
      run: () => async (r) => ({ peek: await r.text() }),
    })
    const stack = pipeline([peek()], async (_r, ctx) => new Response(ctx.peek))

    bufferRequestInPlace(req)
    expect(await (await stack(req)).text()).toBe('{"a":1}')
    expect(await req.json()).toEqual({ a: 1 })
  })

  it('without it, the route finds the body already read', async () => {
    const req = post()
    await req.text()
    await expect(req.json()).rejects.toThrow()
  })

  it('parses a form body from the cache', async () => {
    const req = new Request('http://localhost/', {
      method: 'POST',
      body: new URLSearchParams({ a: '1' }),
    })
    bufferRequestInPlace(req)
    await req.text()
    expect((await req.formData()).get('a')).toBe('1')
  })

  it('gives each reader its own bytes', async () => {
    const req = bufferRequestInPlace(post())
    new Uint8Array(await req.arrayBuffer()).fill(0)
    expect(await req.text()).toBe('{"a":1}')
  })

  it('clone() is another handle over the same cache', async () => {
    const req = bufferRequestInPlace(post())
    expect(await req.text()).toBe('{"a":1}')
    const copy = req.clone()
    expect(copy instanceof Request).toBe(true)
    expect(await copy.text()).toBe('{"a":1}')
    expect(copy.headers.get('content-type')).toBe('application/json')
  })

  it('is a no-op without a body, after the body was used, and when repeated', async () => {
    const get = new Request('http://localhost/')
    expect(bufferRequestInPlace(get)).toBe(get)
    expect(Object.getOwnPropertyNames(get)).toEqual([])

    const used = post()
    await used.text()
    bufferRequestInPlace(used)
    expect(Object.getOwnPropertyNames(used)).toEqual([])

    const twice = post()
    bufferRequestInPlace(twice)
    const text = twice.text
    bufferRequestInPlace(twice)
    expect(twice.text).toBe(text)
  })
})
