// Runs the built dist inside workerd. Bindings arrive per request as the second
// `fetch` argument; there is no ambient `process.env` without `nodejs_compat`.
import {
  bufferRequestInPlace,
  defineMiddleware,
  getEnv,
  isContext,
  pipeline,
  runtimeName,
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

const stack = pipeline([probe()], async (_req, ctx) =>
  Response.json({
    runtime: runtimeName,
    atModuleLoad,
    env: getEnv('WM_RUNTIME_TEST') ?? null,
    upstreamKeys: ctx.probe.upstreamKeys,
    handlerKeys: Object.keys(ctx),
    isCtx: ctx.probe.isCtx,
  }),
)

const peek = defineMiddleware<'peek', void, Record<never, never>, string>({
  key: 'peek',
  run: () => async (req) => ({ peek: await req.text() }),
})
const peekStack = pipeline(
  [peek()],
  async (_req, ctx) => new Response(ctx.peek),
)

export default {
  async fetch(req: Request, env: unknown) {
    if (new URL(req.url).pathname !== '/in-place') return stack(req, env)
    // A bridge that keeps the same Request: the stack reads the body, then the
    // route reads it again from the same object.
    bufferRequestInPlace(req)
    const peeked = await (await peekStack(req, env)).text()
    return Response.json({ peeked, route: await req.json() })
  },
}
