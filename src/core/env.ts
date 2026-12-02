/**
 * Portable environment access: {@link getEnv}.
 *
 * This lives in its own module, apart from the composition primitives, because
 * it reads `process.env` by a computed key. Bundlers that track environment
 * reads see that as a read of every variable. Next.js, for one, drops
 * cross-deployment durability for a `"use cache"` function whose module graph
 * contains such a read, because it can no longer list the variables the entry
 * depends on. Keeping the read here means only a graph that imports `getEnv`
 * carries it; `pipeline`, `defineMiddleware` and the built-in middleware do not.
 *
 * @packageDocumentation
 */

import { getPlatformBinding } from './runtime.js'

/**
 * The `process` global where one exists (Node, Bun, Deno 2, Workers with
 * `nodejs_compat`). Declared here so the package needs no Node typings.
 */
declare const process:
  | { readonly env?: Record<string, string | undefined> }
  | undefined

/**
 * Resolve an environment value the same way regardless of host, so middleware
 * never branch on `Deno` vs `process` vs a Workers bindings object.
 *
 * Resolution order:
 * 1. the platform object captured at the entry call (Workers bindings),
 * 2. `process.env` where a `process` global exists (Node, Bun, Deno 2,
 *    Workers with `nodejs_compat`),
 * 3. `Deno.env.get` on Deno hosts without a populated `process.env`.
 *
 * On Workers, bindings are per-request, so this returns `undefined` at module
 * top level until the first request has been handled.
 *
 * The key is computed, so a bundler cannot tell which variable is read. In
 * Next.js 16.5 and later, a `"use cache"` function whose module graph imports
 * `getEnv` is not durable across deployments. Code that needs durable entries
 * can read a known variable by its literal name instead
 * (`process.env.SUPABASE_URL`), which Next.js tracks as a cache key input.
 *
 * @category Environment
 */
export function getEnv(key: string): string | undefined {
  const bound = getPlatformBinding(key)
  if (bound !== undefined) return bound
  if (typeof process !== 'undefined' && process.env) {
    const fromProcess = process.env[key]
    if (fromProcess !== undefined) return fromProcess
  }
  const deno = (
    globalThis as { Deno?: { env?: { get(k: string): string | undefined } } }
  ).Deno
  return deno?.env?.get(key)
}
