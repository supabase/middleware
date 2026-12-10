import { describe, expect, it } from 'vitest'

// Vite's `import.meta.glob`, typed here because the package has no Vite or
// Node typings in scope.
declare global {
  interface ImportMeta {
    glob(
      pattern: string[],
      options: { query: '?raw'; import: 'default'; eager: true },
    ): Record<string, string>
  }
}

/** Every package source except tests, keyed by its path relative to this file. */
const sources = import.meta.glob(['../**/*.ts', '!../**/*.test.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
})

/** Strip comments, so docs that name a pattern do not match. */
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

describe('environment reads stay in env.ts', () => {
  // Bundlers that track environment reads (Next.js durable "use cache"
  // entries) treat a computed `process.env` read as a read of every variable,
  // and drop durability for any graph that contains one. Only a graph that
  // imports `getEnv` should carry it.
  const others = Object.entries(sources).filter(([path]) => path !== './env.ts')

  it('finds the package sources', () => {
    expect(Object.keys(sources)).toContain('./env.ts')
    expect(others.length).toBeGreaterThan(5)
  })

  it.each(others)(
    '%s reads no process.env and loads no std-env code',
    (_path, source) => {
      const stripped = code(source)
      expect(stripped).not.toMatch(/process\s*\??\.\s*env/)
      expect(stripped).not.toMatch(/import\s*\{[^}]*\}\s*from\s*'std-env'/)
      expect(stripped).not.toMatch(/import\s*\*\s*as\s+\w+\s+from\s*'std-env'/)
    },
  )

  it('env.ts holds the one computed read', () => {
    expect(code(sources['./env.ts'] ?? '')).toMatch(/process\.env\[key\]/)
  })
})
