import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://scromble:scromble@localhost:5432/scromble',
  },
  // Migrations are append-only (CLAUDE.md). Never regenerate one that has run.
  strict: true,
})
