import { directory } from './access.ts'
import { createServer } from './api.ts'

const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || 8080)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')
process.umask(0o077)
const server = await createServer(directory(), process.env.PUBLIC_ORIGIN, undefined, process.env.TEMP_HTTP_ORIGIN)
try {
  const address = await server.listen({ host, port })
  console.info('AA Ledger listening on', address)
} catch (error) {
  await server.close()
  throw error
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, async () => { await server.close() })
