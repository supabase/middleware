import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { withTiming, type FetchHandler } from './index.js'
import { defineMiddleware, pipeline } from '../../core/index.js'

const _anchored = withTiming(async (_req, ctx) => {
  ctx.timing.mark()
  return new Response('ok')
}) satisfies FetchHandler
void _anchored

// A clock the tests move by hand, so durations are exact.
let now = 0
const advance = (ms: number) => {
  now += ms
}

beforeEach(() => {
  now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => {
  vi.restoreAllMocks()
})

const req = () => new Request('http://localhost/')

// Stands in for auth or client setup: middleware that takes time before the
// handler runs.
const withSlowSetup = defineMiddleware<
  'setup',
  number,
  Record<never, never>,
  true
>({
  key: 'setup',
  run: (ms) => async () => {
    advance(ms)
    return { setup: true }
  },
})

describe('withTiming', () => {
  it('times the middleware before the handler and each named call', async () => {
    const handler = pipeline(
      [withTiming(), withSlowSetup(3.25)],
      async (_req, ctx) => {
        ctx.timing.mark()
        await ctx.timing.measure('db', () => advance(5))
        await ctx.timing.measure('db', () => advance(2))
        await ctx.timing.measure('storage', () => advance(1))
        return Response.json({ ok: true })
      },
    )

    const res = await handler(req())
    expect(res.headers.get('Server-Timing')).toBe(
      'mw;dur=3.3, db;dur=7.0;desc="2 calls", storage;dur=1.0;desc="1 call"',
    )
    expect(await res.json()).toEqual({ ok: true })
  })

  it('counts only the first mark', async () => {
    const handler = pipeline(
      [withTiming(), withSlowSetup(2)],
      async (_req, ctx) => {
        ctx.timing.mark()
        advance(10)
        ctx.timing.mark()
        return new Response('ok')
      },
    )

    const res = await handler(req())
    expect(res.headers.get('Server-Timing')).toBe('mw;dur=2.0')
  })

  it('names the pipeline entry from config', async () => {
    const handler = withTiming(
      { pipelineMetric: 'setup' },
      async (_req, ctx) => {
        ctx.timing.mark()
        return new Response('ok')
      },
    )

    const res = await handler(req())
    expect(res.headers.get('Server-Timing')).toBe('setup;dur=0.0')
  })

  it('appends to entries the handler already set', async () => {
    const handler = withTiming(async (_req, ctx) => {
      ctx.timing.mark()
      return new Response('ok', { headers: { 'Server-Timing': 'app;dur=1' } })
    })

    const res = await handler(req())
    expect(res.headers.get('Server-Timing')).toBe('app;dur=1, mw;dur=0.0')
  })

  it('passes the response through untouched when nothing was recorded', async () => {
    const original = new Response('ok', { status: 201 })
    const res = await withTiming(async () => original)(req())

    expect(res).toBe(original)
    expect(res.headers.get('Server-Timing')).toBeNull()
  })

  it('returns the result of a measured call', async () => {
    const handler = withTiming(async (_req, ctx) => {
      const rows = await ctx.timing.measure('db', async () => [{ id: 1 }])
      return Response.json(rows)
    })

    expect(await (await handler(req())).json()).toEqual([{ id: 1 }])
  })

  it('records a measured call that throws, then rethrows', async () => {
    const handler = withTiming(async (_req, ctx) => {
      try {
        await ctx.timing.measure('db', () => {
          advance(4)
          throw new Error('connection refused')
        })
      } catch {
        return new Response('db down', { status: 503 })
      }
      return new Response('unreachable')
    })

    const res = await handler(req())
    expect(res.status).toBe(503)
    expect(res.headers.get('Server-Timing')).toBe('db;dur=4.0;desc="1 call"')
  })

  it('rejects a metric name that is not an HTTP token', async () => {
    expect(() =>
      withTiming({ pipelineMetric: 'two words' }, async () => new Response()),
    ).toThrow(TypeError)

    const handler = withTiming(async (_req, ctx) => {
      await ctx.timing.measure('db;dur=0', () => undefined)
      return new Response('unreachable')
    })
    await expect(handler(req())).rejects.toThrow(TypeError)
  })

  it('preserves status, headers and a streaming body', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('chunk'))
        controller.close()
      },
    })
    const handler = withTiming(async (_req, ctx) => {
      ctx.timing.mark()
      return new Response(body, {
        status: 202,
        statusText: 'Accepted',
        headers: { 'content-type': 'text/plain' },
      })
    })

    const res = await handler(req())
    expect(res.status).toBe(202)
    expect(res.statusText).toBe('Accepted')
    expect(res.headers.get('content-type')).toBe('text/plain')
    expect(res.body).toBe(body)
    expect(await res.text()).toBe('chunk')
  })

  it('passes through a response the constructor cannot rebuild', async () => {
    const error = Response.error()
    const handler = withTiming(async (_req, ctx) => {
      ctx.timing.mark()
      return error
    })

    expect(await handler(req())).toBe(error)
  })

  it('keeps no state between requests', async () => {
    const handler = withTiming(async (_req, ctx) => {
      await ctx.timing.measure('db', () => advance(1))
      return new Response('ok')
    })

    await handler(req())
    const res = await handler(req())
    expect(res.headers.get('Server-Timing')).toBe('db;dur=1.0;desc="1 call"')
  })
})
