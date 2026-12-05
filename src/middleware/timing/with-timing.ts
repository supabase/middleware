/**
 * Timing middleware: adds the handler's own entries to `Server-Timing`.
 *
 * The platform hops in front of a function each add their own time to the
 * response's `Server-Timing` header. `withTiming` adds the entries only the
 * function can see: how long the middleware pipeline took before the handler
 * started, and the time spent in named calls such as database queries.
 *
 * Like `withCors`, it is a response-seam middleware: it starts the clock before
 * the `yield` and writes the header after it.
 */

import { defineMiddleware } from '../../core/index.js'
import type { Middleware } from '../../core/index.js'

/**
 * Per-instance configuration for {@link withTiming}.
 *
 * @category Middleware
 */
export interface WithTimingConfig {
  /**
   * The `Server-Timing` name for the time from `withTiming` to
   * `ctx.timing.mark()`: the middleware that ran before the handler.
   *
   * @defaultValue `'mw'`
   */
  pipelineMetric?: string
}

/**
 * Shape contributed at `ctx.timing`.
 *
 * @category Middleware
 */
export interface TimingContribution {
  /**
   * Ends the pipeline entry. Call it first thing in the handler. Only the first
   * call counts; without one, the pipeline entry is left out.
   */
  mark(): void

  /**
   * Times `fn` under `name` and returns its result. Calls that share a name are
   * summed into one entry with a call count, so `measure('db', …)` around every
   * query adds a single `db` entry. Concurrent calls each add their own
   * duration, so the sum can exceed the wall time.
   *
   * @throws TypeError when `name` is not a valid `Server-Timing` metric name.
   */
  measure<T>(name: string, fn: () => T | Promise<T>): Promise<T>
}

// `Server-Timing` metric names are HTTP tokens (RFC 9110 §5.6.2).
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

function assertMetricName(name: string): void {
  if (!TOKEN.test(name)) {
    throw new TypeError(`Invalid Server-Timing metric name: ${name}`)
  }
}

const ms = (dur: number): string => dur.toFixed(1)

/**
 * Timing middleware. Put it first, so the pipeline entry covers the rest of the
 * middleware.
 *
 * @example
 * ```ts
 * import { pipeline } from '@supabase/middleware'
 * import { withTiming } from '@supabase/middleware/timing'
 *
 * export default {
 *   fetch: pipeline([withTiming(), withAuth()], async (_req, ctx) => {
 *     ctx.timing.mark()
 *     const rows = await ctx.timing.measure('db', () => sql`select 1`)
 *     return Response.json(rows)
 *   }),
 * }
 * // Server-Timing: mw;dur=3.2, db;dur=8.4;desc="1 call"
 * ```
 *
 * @category Middleware
 */
export const withTiming: Middleware<
  'timing',
  WithTimingConfig | undefined,
  Record<never, never>,
  TimingContribution
> = defineMiddleware<
  'timing',
  WithTimingConfig | undefined,
  Record<never, never>,
  TimingContribution
>({
  key: 'timing',
  run: (config) => {
    const pipelineMetric = config?.pipelineMetric ?? 'mw'
    assertMetricName(pipelineMetric)

    return async function* () {
      const startedAt = performance.now()
      let pipelineDur: number | undefined
      const measured = new Map<string, { dur: number; calls: number }>()

      const timing: TimingContribution = {
        mark() {
          pipelineDur ??= performance.now() - startedAt
        },
        async measure(name, fn) {
          assertMetricName(name)
          const start = performance.now()
          try {
            return await fn()
          } finally {
            const entry = measured.get(name) ?? { dur: 0, calls: 0 }
            entry.dur += performance.now() - start
            entry.calls += 1
            measured.set(name, entry)
          }
        },
      }

      const response = yield { timing }

      const entries: string[] = []
      if (pipelineDur !== undefined) {
        entries.push(`${pipelineMetric};dur=${ms(pipelineDur)}`)
      }
      for (const [name, { dur, calls }] of measured) {
        const desc = calls === 1 ? '1 call' : `${calls} calls`
        entries.push(`${name};dur=${ms(dur)};desc="${desc}"`)
      }
      if (entries.length === 0) return response

      // The constructor can't rebuild `Response.error()` (status 0) or an
      // informational/upgrade status such as a WebSocket 101.
      if (response.status < 200 || response.status > 599) return response

      // Copy the headers so an immutable response (e.g. from `fetch`) is
      // handled; the body passes through without buffering.
      const headers = new Headers(response.headers)
      headers.append('Server-Timing', entries.join(', '))
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
  },
})
