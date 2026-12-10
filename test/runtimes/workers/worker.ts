// Runs the built dist inside workerd. Bindings arrive per request as the second
// `fetch` argument; there is no ambient `process.env` without `nodejs_compat`.
import {
  defineMiddleware,
  getEnv,
  isContext,
  pipeline,
  runtimeName,
  waitUntil,
} from '@supabase/middleware'

// On Workers, `getEnv` has nothing to read before the first request.
const atModuleLoad = getEnv('WM_RUNTIME_TEST') ?? null

const probe = defineMiddleware<
  'probe',
  void,
  Record<never, never>,
  { upstreamKeys: string[]; isCtx: boolean }
>({
  key: 'probe',
  run: () => async (_req, ctx) => ({
    probe: { upstreamKeys: Object.keys(ctx), isCtx: isContext(ctx) },
  }),
})

// Set by a waitUntil promise that settles after the response is built, to show
// the execution context reached the handler.
let backgroundRan = false

export default {
  fetch: pipeline([probe()], async (req, ctx) => {
    if (new URL(req.url).pathname === '/background') {
      const ran = backgroundRan
      waitUntil(
        ctx,
        Promise.resolve().then(() => {
          backgroundRan = true
        }),
      )
      // The real ExecutionContext rides the seeded context behind this symbol.
      const attached =
        Symbol.for('@supabase/middleware:execution-context') in ctx
      return Response.json({ ran, attached })
    }
    return Response.json({
      runtime: runtimeName,
      atModuleLoad,
      env: getEnv('WM_RUNTIME_TEST') ?? null,
      upstreamKeys: ctx.probe.upstreamKeys,
      handlerKeys: Object.keys(ctx),
      isCtx: ctx.probe.isCtx,
    })
  }),
}
