import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/playwright-report/**', '**/test-results/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // Wire payloads are Zod-validated at the edge; `any` is how untyped data sneaks past that.
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    // The service worker is plain JS served as-is, and runs in a worker rather than a
    // page — so `self` and the registration API are its globals, not the DOM's.
    files: ['apps/web/public/*.js'],
    languageOptions: {
      globals: { self: 'readonly', clients: 'readonly' },
    },
  },
)
