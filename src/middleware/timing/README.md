# `@supabase/middleware/timing`

Adds the handler's own entries to the response's `Server-Timing` header: how long the middleware before the handler took, and the time spent in named calls such as database queries.

> Like [`cors`](../cors/README.md), this is a response-seam middleware: it starts the clock before the `yield` and writes the header after it. Read [`with-timing.ts`](./with-timing.ts) alongside the [core README](../../core/README.md#response-seam-generator-middleware).

```ts
import { pipeline } from '@supabase/middleware'
import { withTiming } from '@supabase/middleware/timing'

export default {
  fetch: pipeline(
    [withTiming(), withAuth(), withDbClient()],
    async (_req, ctx) => {
      ctx.timing.mark()
      const user = await ctx.timing.measure('db', () => ctx.db.getUser())
      const posts = await ctx.timing.measure('db', () =>
        ctx.db.listPosts(user.id),
      )
      return Response.json({ user, posts })
    },
  ),
}
// Server-Timing: mw;dur=3.2, db;dur=8.4;desc="2 calls"
```

Put `withTiming` first, so the pipeline entry covers the rest of the middleware.

## Config

| Field            | Type      | Description                                                                      |
| ---------------- | --------- | -------------------------------------------------------------------------------- |
| `pipelineMetric` | `string?` | `Server-Timing` name for the time from `withTiming` to `mark()`. Default `'mw'`. |

The config is optional: `withTiming()` works.

## `ctx.timing`

| Member              | Description                                                                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mark()`            | Ends the pipeline entry. Call it first thing in the handler. Only the first call counts.                                                                  |
| `measure(name, fn)` | Times `fn` under `name` and returns its result. Calls that share a name are summed into one entry with a call count, and a call that throws still counts. |

## Behavior notes

- **Entries are appended** to any `Server-Timing` the response already carries, so the handler and other hops can add their own.
- **Calls that share a name become one entry,** so the header stays bounded however many queries run. Use distinct names (`db-read`, `db-write`) to keep calls apart. Concurrent calls each add their own duration, so the sum can exceed the wall time.
- **Missing pieces are left out.** Without `mark()` there is no pipeline entry; with nothing recorded, the response passes through untouched.
- **Durations use `performance.now()`**, a monotonic clock, so they're unaffected by clock skew between hosts. Values are in milliseconds, to one decimal place.
- **Names must be HTTP tokens** (letters, digits and symbols such as `-`, `_` and `.`; no spaces, `;`, `,` or `=`). A bad `pipelineMetric` throws when the stack is built; a bad `measure` name throws when it's called.
- **Only time before the response counts.** The header is written when the handler returns, so a `measure` that finishes later (inside a streaming body, say) isn't reported.
- The response is rebuilt with copied headers, so an immutable response (e.g. one returned from `fetch`) is handled and a streaming body passes through untouched.

## See also

- [Core README: the response seam](../../core/README.md#response-seam-generator-middleware)
- [Authoring guide: the response seam](../../../docs/authoring-guide.md#variant-the-response-seam)
