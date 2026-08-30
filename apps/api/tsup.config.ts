import { defineConfig } from 'tsup'

/**
 * @scromble/shared is published only as TypeScript source, so the runtime image gets it
 * bundled in rather than needing a separate build step and a dist/ to resolve against.
 * Everything from node_modules stays external.
 */
export default defineConfig({
  entry: ['src/index.ts', 'src/db/migrate.ts', 'src/db/seed.ts', 'src/cli/admin.ts'],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: [/^@scromble\//],
})
