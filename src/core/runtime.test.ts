import { describe, expect, it, vi } from 'vitest'

import {
  bufferRequest,
  getEnv,
  isContext,
  runtimeName,
  seedContext,
  waitUntil,
} from './runtime.js'
import { defineMiddleware } from './define-middleware.js'
import { defineComposite } from './define-composite.js'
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
})

describe('waitUntil', () => {
  const withA = defineMiddleware<'a', void, Record<never, never>, number>({
    key: 'a',
    run: () => async (_req, ctx) => {
      waitUntil(ctx, Promise.resolve('from-middleware'))
      return { a: 1 }
    },
  })
  const withB = defineMiddleware<'b', void, Record<never, never>, number>({
    key: 'b',
    run: () => async () => ({ b: 2 }),
  })

  type Fetch = (req: Request, ...args: unknown[]) => Promise<Response>

  it("hands promises from every layer to the host's execution context", async () => {
    const promises: Promise<unknown>[] = []
    const executionContext = {
      waitUntil(promise: Promise<unknown>) {
        // Called as a method, so a host that needs `this` (workerd) works.
        expect(this).toBe(executionContext)
        promises.push(promise)
      },
    }
    const app = pipeline(
      [withA(), defineComposite({ build: () => [withB()] as const })()],
      async (_req, ctx) => {
        waitUntil(ctx, Promise.resolve('from-handler'))
        return Response.json(Object.keys(ctx))
      },
    ) as Fetch

    const res = await app(
      new Request('http://localhost/'),
      {},
      executionContext,
    )

    expect(await res.json()).toEqual(['a', 'b'])
    expect(await Promise.all(promises)).toEqual([
      'from-middleware',
      'from-handler',
    ])
  })

  it('keeps execution contexts apart across concurrent requests', async () => {
    const seen: string[] = []
    const app = pipeline([withB()], async (req, ctx) => {
      await new Promise((resolve) => setTimeout(resolve, 0))
      waitUntil(ctx, Promise.resolve(new URL(req.url).pathname))
      return new Response()
    }) as Fetch
    const contextFor = (name: string) => ({
      waitUntil: (promise: Promise<unknown>) => {
        void promise.then((value) => seen.push(`${name}:${String(value)}`))
      },
    })

    await Promise.all([
      app(new Request('http://localhost/one'), {}, contextFor('one')),
      app(new Request('http://localhost/two'), {}, contextFor('two')),
    ])
    await Promise.resolve()

    expect(seen.sort()).toEqual(['one:/one', 'two:/two'])
  })

  it('runs the promise unattached and logs a rejection without an execution context', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const failure = new Error('flush failed')
      const app = pipeline([withB()], async (_req, ctx) => {
        waitUntil(ctx, Promise.reject(failure))
        return new Response('ok')
      }) as Fetch

      const res = await app(new Request('http://localhost/'))
      expect(await res.text()).toBe('ok')

      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(error).toHaveBeenCalledWith(
        'middleware: a waitUntil promise rejected',
        failure,
      )
    } finally {
      error.mockRestore()
    }
  })

  it('takes a second argument with a waitUntil method as the execution context', async () => {
    // The shape of the Next.js `proxy(request, event)` event: no bindings,
    // `waitUntil` on the prototype, and string fields of its own.
    class FetchEvent {
      sourcePage = '/proxy'
      promises: Promise<unknown>[] = []
      waitUntil(promise: Promise<unknown>) {
        this.promises.push(promise)
      }
    }
    const event = new FetchEvent()
    const app = pipeline([withA()], async (_req, ctx) => {
      waitUntil(ctx, Promise.resolve('from-handler'))
      return Response.json(Object.keys(ctx))
    }) as Fetch

    seedContext({ BOUND: 'kept' })
    try {
      const res = await app(new Request('http://localhost/'), event)

      expect(await res.json()).toEqual(['a'])
      expect(await Promise.all(event.promises)).toEqual([
        'from-middleware',
        'from-handler',
      ])
      // The event is not the platform env: its fields are not readable through
      // getEnv, and bindings captured earlier are still there.
      expect(getEnv('sourcePage')).toBeUndefined()
      expect(getEnv('BOUND')).toBe('kept')
    } finally {
      seedContext({})
    }
  })

  it('prefers the third argument when both carry waitUntil', async () => {
    const second = { waitUntil: vi.fn(), BOUND: 'binding' }
    const third = { waitUntil: vi.fn() }
    const promise = Promise.resolve()

    try {
      waitUntil(seedContext(second, third), promise)

      expect(third.waitUntil).toHaveBeenCalledWith(promise)
      expect(second.waitUntil).not.toHaveBeenCalled()
      // With a real execution context in third position the second argument
      // is the bindings object, as before.
      expect(getEnv('BOUND')).toBe('binding')
    } finally {
      seedContext({})
    }
  })

  it('still captures a second argument without waitUntil as the platform env', async () => {
    try {
      const ctx = seedContext({ BOUND: 'binding', waitUntil: 'not a function' })

      expect(getEnv('BOUND')).toBe('binding')
      expect(() => waitUntil(ctx, Promise.resolve())).not.toThrow()
    } finally {
      seedContext({})
    }
  })

  it('ignores a third argument without a waitUntil method', async () => {
    const ctx = seedContext(undefined, { passThroughOnException() {} })
    expect(Object.keys(ctx)).toEqual([])
    expect(() => waitUntil(ctx, Promise.resolve())).not.toThrow()
  })
})
