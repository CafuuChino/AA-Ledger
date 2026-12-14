import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import serveStatic from '@fastify/static'
import { join, resolve } from 'node:path'
import { Access, calendar, digest, secret } from './access.ts'
import { Store } from './store.ts'
import type { Change, Policy, State } from '../shared/types.ts'

interface RequestBody {
  token?: string; temporary?: boolean; id?: string; policy?: Policy; revision?: string
  change?: Change; source?: string; base64?: string; digest?: string; rebuildOwner?: string
}
function readSource(body: RequestBody) {
  if (body.source === 'upload') {
    if (typeof body.base64 !== 'string' || body.base64.length > 16 * 1024 * 1024) throw new Error('ZIP 文件过大或格式无效')
    return Buffer.from(body.base64, 'base64')
  }
  if (typeof body.source !== 'string' || !body.source) throw new Error('请选择需要校验的文件')
  return body.source
}
export function validateOrigin(value: string) {
  if (!value) return ''
  const url = new URL(value)
  if (url.origin !== value || url.protocol !== 'https:') throw new Error('PUBLIC_ORIGIN must be an HTTPS origin without a trailing slash')
  return url.origin
}
export async function createServer(root: string, publicOrigin = '', webRoot = resolve('dist'), httpOrigins = '') {
  const origin = validateOrigin(publicOrigin)
  const publicHost = origin && new URL(origin).host
  // Match each HTTP Host to its own Origin, including the external port after NAT.
  const plainOrigins = new Map<string, string>()
  for (const value of httpOrigins ? httpOrigins.split(',') : []) {
    const address = value.trim(), { host } = new URL(address)
    if (!publicHost || address !== `http://${host}` || host === publicHost) {
      throw new Error('TEMP_HTTP_ORIGIN requires PUBLIC_ORIGIN and comma-separated HTTP origins distinct from the HTTPS authority')
    }
    plainOrigins.set(host, address)
  }
  const access = await Access.load(root)
  const store = new Store(join(root, 'ledger'))
  const server = Fastify({ logger: false, bodyLimit: 20 * 1024 * 1024, requestTimeout: 60_000 })
  const secureCookie = { path: '/', sameSite: 'strict', httpOnly: true, secure: true } as const
  const plainCookie = { ...secureCookie, secure: false }
  await store.init()
  server.addHook('onClose', async () => store.close())
  await server.register(cookie)
  server.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff').header('X-Frame-Options', 'DENY')
      .header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")
    if (request.url === '/health') return
    const host = request.headers.host || ''
    const plainOrigin = plainOrigins.get(host)
    const address = plainOrigin || origin || `http://${host}`
    const allowed = publicHost ? host === publicHost || !!plainOrigin : /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
    if (!allowed || (request.headers.origin !== undefined && request.headers.origin !== address)) {
      return reply.code(403).send({ error: '请使用配置的账本地址访问' })
    }
    if (request.method === 'POST' && (request.headers['x-aa-request'] !== '1' || !request.headers['content-type']?.startsWith('application/json'))) {
      return reply.code(403).send({ error: '请求来源无效' })
    }
  })
  server.setErrorHandler((error, request, reply) => {
    const code = error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 400
    const isSystem = (error instanceof Error && 'syscall' in error) || code >= 500
    if (isSystem) console.error('Storage request failed:', error instanceof Error && 'code' in error ? error.code : 'server error')
    const message = isSystem ? '服务器无法完成操作，请检查存储状态' : code === 413 ? '文件大小超出限制' : (error instanceof Error ? error.message : '请求无效')
    reply.code(isSystem ? 500 : code).send({ error: message })
  })
  server.get('/health', () => ({ ok: true }))
  if (webRoot) await server.register(serveStatic, { root: webRoot, wildcard: true, cacheControl: false })
  const state = (): State => ({ ...store.snapshot(), policy: access.policy, today: calendar(access.policy.timezone) })
  let tail = Promise.resolve()
  server.route<{ Params: { '*': string }; Body: RequestBody }>({
    method: ['GET', 'POST'], url: '/api/*',
    handler: async (request, reply) => {
      // Check session and revision inside the same critical section as each mutation.
      const before = tail
      const { promise, resolve: release } = Promise.withResolvers<void>()
      tail = promise
      await before
      try {
        const path = request.params['*']
        const post = request.method === 'POST'
        const body = request.body ?? {}
        const plain = plainOrigins.has(request.headers.host || '')
        const cookieName = plain ? 'aa-http' : origin ? '__Host-aa' : 'aa-local'
        const cookieOptions = origin && !plain ? secureCookie : plainCookie
        const key = request.cookies[cookieName] ?? ''
        const session = access.current(key)
        if (post && (path === 'login' || (path === 'rotation/start' && session))) {
          const result = access.check(body.token, request.ip)
          if (result > 0) return reply.header('Retry-After', result).code(429).send({ error: '尝试次数过多，请稍后重试', retry: result })
          if (result < 0) return reply.code(400).send({ error: 'Token 无效，请检查是否复制完整' })
          if (path === 'login') {
            const temporary = body.temporary === true
            access.sessions.delete(key)
            const login = access.login(temporary, request.headers['user-agent'] || '')
            reply.setCookie(cookieName, login.key, temporary ? cookieOptions : { ...cookieOptions, maxAge: login.seconds })
            return reply.header('X-Session-Expiry', login.session.expires).send(state())
          }
          const candidate = secret()
          session!.pending = { hash: digest(candidate), until: Date.now() + 300_000 }
          return { candidate }
        }
        if (!session) return reply.code(401).send({ error: '请重新登录' })
        reply.header('X-Session-Expiry', session.expires)
        if (!post) {
          if (path === 'state') return state()
          if (path === 'sessions') return access.list(key)
          if (path.startsWith('download/')) {
            const file = path.slice('download/'.length)
            if (!['ledger.csv', 'contacts.csv', 'full.zip'].includes(file) && !store.snapshot().backups.some(b => b.name === file)) throw new Error('文件不存在')
            const data = await store.download(file)
            return reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file)}`)
              .type(file.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/zip').send(data)
          }
        } else {
          switch (path) {
            case 'logout':
              access.sessions.delete(key)
              reply.clearCookie(cookieName, cookieOptions)
              return { ok: true }
            case 'revoke':
              for (const [k, item] of access.sessions) {
                if (k !== key && (body.id === 'others' || body.id === item.id)) access.sessions.delete(k)
              }
              return access.list(key)
            case 'rotation/cancel':
              delete session.pending
              return { ok: true }
            case 'rotation/confirm':
              if (!session.pending || typeof body.token !== 'string' || session.pending.hash !== digest(body.token)) throw new Error('更换已过期，请重新验证')
              await access.rotate(session.pending.hash)
              reply.clearCookie(cookieName, cookieOptions)
              return { ok: true }
            case 'policy':
              if (!body.policy) throw new Error('缺少设置')
              await access.configure(body.policy)
              break
            case 'change':
              if (!body.change || typeof body.revision !== 'string') throw new Error('缺少变更数据')
              if (body.change.kind === 'append' && (!Array.isArray(body.change.entries) || body.change.entries.length > 50_000)) throw new Error('导入最多 50000 条')
              await store.change(body.revision, body.change, access.policy)
              break
            case 'backup':
              await store.backup()
              break
            case 'inspect': {
              const { ledger, inspection } = await store.inspect(readSource(body), body.rebuildOwner)
              session.preview = { id: secret(), inspection }
              return { ledger, digest: session.preview.id }
            }
            case 'replace': {
              const preview = session.preview
              if (!preview || body.revision !== preview.inspection.revision || body.digest !== preview.id) {
                throw new Error('预览已过期，请重新校验')
              }
              await store.replace(preview.inspection, readSource(body), access.policy)
              delete session.preview
              break
            }
            default: return reply.code(404).send({ error: '接口不存在' })
          }
          console.info(new Date().toISOString(), path === 'change' ? body.change?.kind : path, 'saved')
          return state()
        }
        return reply.code(404).send({ error: '接口不存在' })
      } finally { release() }
    },
  })
  return server
}
