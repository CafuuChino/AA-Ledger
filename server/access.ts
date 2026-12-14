import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Policy, SessionInfo } from '../shared/types.ts'
import type { Inspection } from './store.ts'

export const secret = () => randomBytes(32).toString('base64url')
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export const defaults: Policy = { timezone: 'Asia/Shanghai', daily: true, retention: 30, days: 30 }
export const directory = () => process.env.DATA_DIR || './storage'
export function calendar(timezone: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date())
}
function policyOf(input: Policy): Policy {
  if (!input || typeof input.timezone !== 'string' || typeof input.daily !== 'boolean' ||
      ![1, 7, 30].includes(input.days) || !Number.isInteger(input.retention) || input.retention < 1 || input.retention > 3650) {
    throw new Error('设置格式有误，保留时间应为 1 至 3650 天')
  }
  const { timezone, daily, retention, days } = input
  try { calendar(timezone) } catch { throw new Error('无效的账本时区') }
  return { timezone, daily, retention, days }
}

const configFile = (root: string) => join(root, 'private', 'access.json')
export async function provision(root: string, reset = false) {
  await mkdir(join(root, 'private'), { recursive: true, mode: 0o700 })
  const token = secret()
  const file = configFile(root)
  if (reset) {
    const existing = await Access.load(root)
    await existing.rotate(digest(token))
  } else {
    const policy = policyOf({ ...defaults, timezone: process.env.LEDGER_TIMEZONE || defaults.timezone })
    try {
      await writeFile(file, JSON.stringify({ policy, verifier: digest(token) }), { mode: 0o600, flag: 'wx', flush: true })
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      await Access.load(root)
      return null
    }
  }
  return token
}

type Session = Omit<SessionInfo, 'current'> & {
  pending?: { hash: string; until: number }
  preview?: { id: string; inspection: Inspection }
}
export class Access {
  private readonly file: string
  private verifier: string
  policy: Policy
  sessions = new Map<string, Session>()
  private failures = new Map<string, { until: number; count: number }>()
  private constructor(root: string, verifier: string, policy: Policy) {
    this.file = configFile(root)
    this.verifier = verifier
    this.policy = policy
  }
  static async load(root: string) {
    const { verifier, policy } = JSON.parse(await readFile(configFile(root), 'utf8'))
    if (typeof verifier !== 'string' || !/^[a-f0-9]{64}$/.test(verifier)) throw new Error('Invalid owner verifier')
    return new Access(root, verifier, policyOf(policy))
  }
  private async persist(verifier: string, policy: Policy) {
    const staged = this.file + '.new'
    await writeFile(staged, JSON.stringify({ verifier, policy }), { mode: 0o600, flush: true })
    await rename(staged, this.file)
    this.policy = policy
    this.verifier = verifier
  }
  configure(input: Policy) { return this.persist(this.verifier, policyOf(input)) }
  async rotate(verifier: string) {
    await this.persist(verifier, this.policy)
    this.sessions.clear()
    this.failures.clear()
  }
  check(token: unknown, ip: string) {
    const now = Date.now()
    for (const [key, f] of this.failures) if (f.until <= now) this.failures.delete(key)
    const fail = this.failures.get(ip) ?? { until: now + 60_000, count: 0 }
    if (fail.count >= 6 || this.failures.size >= 4096) return Math.max(1, Math.ceil((fail.until - now) / 1000))
    if (typeof token !== 'string' || token.length !== 43 || !timingSafeEqual(Buffer.from(digest(token)), Buffer.from(this.verifier))) {
      fail.count++
      this.failures.set(ip, fail)
      return -1
    }
    this.failures.delete(ip)
    return 0
  }
  login(temporary: boolean, agent: string) {
    const key = secret()
    const last = Date.now()
    const seconds = this.policy.days * 86400
    const session = { id: randomUUID(), last, expires: last + seconds * 1000, temporary, agent: agent.slice(0, 256) }
    this.sessions.set(key, session)
    return { key, seconds, session }
  }
  current(key: string) {
    const now = Date.now()
    for (const [id, item] of this.sessions) {
      if (item.expires <= now) this.sessions.delete(id)
      else if (item.pending && item.pending.until <= now) delete item.pending
    }
    const session = this.sessions.get(key)
    if (session) session.last = now
    return session
  }
  list(key: string): SessionInfo[] {
    return Array.from(this.sessions, ([id, { pending, preview, ...info }]) => ({ ...info, current: id === key }))
  }
}
