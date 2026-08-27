import { buildApp, buildPagesApp } from './app.js'
import { loadEnv } from './lib/env.js'

const env = loadEnv()

const api = buildApp(env)
const pages = buildPagesApp(env)

async function shutdown(signal: string): Promise<void> {
  api.log.info({ signal }, 'shutting down')
  await Promise.allSettled([api.close(), pages.close()])
  process.exit(0)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(signal))
}

try {
  await api.listen({ host: env.HOST, port: env.API_PORT })
  await pages.listen({ host: env.HOST, port: env.PAGES_PORT })
} catch (err) {
  api.log.fatal({ err }, 'failed to start')
  process.exit(1)
}
