import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { crc32, inflateRawSync } from 'node:zlib'
import { zipSync } from 'fflate'
import lockfile from 'proper-lockfile'
import { readContacts, readLedger, writeContacts, writeLedger } from '../shared/csv.ts'
import { applyChange, checkedOwner, OWNER, validateLedger } from '../shared/domain.ts'
import type { Backup, Change, Ledger, Policy, Snapshot } from '../shared/types.ts'

const LEDGER = 'ledger.csv', CONTACTS = 'contacts.csv'
const FILES = [LEDGER, CONTACTS] as const
const LOCK = '.aa-instance.lock', TEMP = '.aa-write.tmp'
const STAGE = '.aa-preparing', TXN = '.aa-transaction', DONE = '.aa-finished'
// Two incompressible CSVs plus ZIP overhead must still fit the 12 MiB upload limit.
const MAX_CSV = 5 * 1024 * 1024, MAX_ZIP = 12 * 1024 * 1024
// Installed data predating the WebUI limits remains readable and exportable.
const MAX_DISK_CSV = 64 * 1024 * 1024, MAX_DISK_ZIP = 2 * MAX_DISK_CSV + 4 * 1024 * 1024
const DEFAULT_POLICY: Policy = { timezone: 'Asia/Shanghai', daily: true, retention: 30, days: 30 }
const REASONS = {
  daily: '每日自动备份', manual: '手动备份', import: '导入前备份', delete: '删除前备份',
  rename: '改名前备份', restore: '恢复前备份',
} as const
const BACKUP_NAME = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d\.\d{3}Z)_(daily|manual|import|delete|rename|restore)_(\d{4}-\d\d-\d\d)_(\d{1,8})-(\d{1,8})-(\d{1,8})_([a-f0-9]{32})\.zip$/

type Csv = typeof FILES[number]
type Pair = Record<Csv, Buffer | null>
type Complete = Record<Csv, Buffer>
type Reason = keyof typeof REASONS
type HistoryItem = { backup: Backup; day: string; reason: Reason }
type Disk = { pair: Pair; key: string; updated: string }
type Candidate = { data: Ledger; bytes: Complete; key: string; sourceKey: string }
export type Inspection = Readonly<{ revision: string; sourceKey: string; sourceHash: string; diskHash: string; rebuildOwner?: string }>
type Mark = { before: (string | null)[]; after: string[] }

const empty = (): Ledger => ({ entries: [], groups: [], contacts: [] })
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const hashes = (pair: Pair) => FILES.map(name => pair[name] === null ? null : digest(pair[name]))
const pairKey = (pair: Pair) => hashes(pair).join(':')
const complete = (pair: Pair): pair is Complete => pair[LEDGER] !== null && pair[CONTACTS] !== null
const uuid = () => randomUUID().replaceAll('-', '')
const dayOf = (d: Date, zone: string) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(d)
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
const message = (e: unknown) => e instanceof Error ? e.message : '未知错误'

async function dirInfo(path: string) {
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${basename(path)} 不是普通目录。`)
}

async function syncDir(path: string) {
  // Node cannot open a directory for fsync on Windows. Production uses a local Linux volume.
  if (process.platform === 'win32') return
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY)
  try { await handle.sync() } finally { await handle.close() }
}

async function ensureDir(path: string) {
  try { await mkdir(path, { mode: 0o700 }); await syncDir(dirname(path)) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  await dirInfo(path)
}

// Do not follow links, read device nodes, or let a concurrently growing file bypass its limit.
async function readSmall(path: string, limit: number): Promise<{ bytes: Buffer; mtime: number }> {
  if (!(await lstat(path)).isFile()) throw new Error(`${basename(path)} 不是普通文件。`)
  const h = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await h.stat()
    if (!stat.isFile() || stat.size > limit) throw new Error(`${basename(path)} 不是普通文件或超出 ${limit / 1024 / 1024} MiB 的读取上限，原文件已保留。`)
    const bytes = Buffer.allocUnsafe(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await h.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) throw new Error(`${basename(path)} 正在变化，请在编辑结束后重试。`)
      offset += bytesRead
    }
    const end = await h.stat()
    if (end.size !== stat.size || end.mtimeMs !== stat.mtimeMs || end.ctimeMs !== stat.ctimeMs) {
      throw new Error(`${basename(path)} 正在变化，请在编辑结束后重试。`)
    }
    return { bytes, mtime: end.mtimeMs }
  } finally { await h.close() }
}

async function optionalFile(path: string, limit: number) {
  try { return await readSmall(path, limit) }
  catch (e) { if (isMissing(e)) return null; throw e }
}

async function createFile(path: string, bytes: Uint8Array | string) {
  const h = await open(path, 'wx', 0o600)
  try { await h.writeFile(bytes); await h.sync() } finally { await h.close() }
}

async function atomicFile(dir: string, name: string, bytes: Buffer, guard?: () => Promise<void>, installed?: () => void) {
  const temp = join(dir, TEMP)
  try {
    await createFile(temp, bytes)
    await guard?.()
    await rename(temp, join(dir, name))
    installed?.()
    await syncDir(dir)
  } finally { await rm(temp, { force: true }) }
}

function utf8(bytes: Buffer, file: Csv) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error(`${file}：文件不是有效的 UTF-8 文本。`) }
}

function parsePair(pair: Pair, rebuildOwner?: string): Ledger {
  if (pair[LEDGER] === null) throw new Error('缺少 ledger.csv；请找回原文件或从完整 ZIP 恢复，系统不会新建空账目。')
  if (pair[CONTACTS] === null && rebuildOwner === undefined) {
    throw new Error('缺少 contacts.csv；请恢复完整 ZIP，或填写原账本的本人名称后预览重建。分组、别名、置顶及标记无法从账目还原。')
  }
  let entries: Ledger['entries'], book: Omit<Ledger, 'entries'>
  try { book = pair[CONTACTS] === null ? { contacts: [], groups: [], ownerName: checkedOwner(rebuildOwner) } : readContacts(utf8(pair[CONTACTS], CONTACTS)) }
  catch (e) { throw new Error(`${CONTACTS}：${message(e)}`) }
  try { entries = readLedger(utf8(pair[LEDGER], LEDGER), book.ownerName) } catch (e) { throw new Error(`${LEDGER}：${message(e)}`) }
  return validateLedger({ entries, ...book })
}

function pack(pair: Pair) {
  const files: Record<string, Uint8Array> = {}
  for (const name of FILES) if (pair[name] !== null) files[name] = pair[name]
  const bytes = zipSync(files, { level: 1 })
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function invalidZip(detail: string): never { throw new Error(`备份 ZIP 无效：${detail}。`) }

// fflate's object-based unzip result cannot represent duplicate names. Check both ZIP
// indexes and the member layout *before* inflation; never trust declared output sizes alone.
function unpack(bytes: Buffer, uploaded: boolean): Complete {
  const zipLimit = uploaded ? MAX_ZIP : MAX_DISK_ZIP, csvLimit = uploaded ? MAX_CSV : MAX_DISK_CSV
  if (bytes.length < 22 || bytes.length > zipLimit) invalidZip(`文件太小或超过 ${zipLimit / 1024 / 1024} MiB`)
  let end = bytes.length - 22
  const min = Math.max(0, end - 0xffff)
  while (end >= min && !(bytes.readUInt32LE(end) === 0x06054b50 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length)) end--
  if (end < min || bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== 2 || bytes.readUInt16LE(end + 10) !== 2) {
    invalidZip('仅接受根目录下各一份 ledger.csv 和 contacts.csv，不支持分卷')
  }
  const central = bytes.readUInt32LE(end + 16)
  if (central + bytes.readUInt32LE(end + 12) !== end) invalidZip('目录位置错误')
  const members: { name: Csv; start: number; end: number; body: number; size: number; packed: number; method: number; crc: number }[] = []
  let offset = central
  for (let i = 0; i < 2; i++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) invalidZip('成员目录损坏')
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10)
    const crc = bytes.readUInt32LE(offset + 16), packed = bytes.readUInt32LE(offset + 20), size = bytes.readUInt32LE(offset + 24)
    const nameEnd = offset + 46 + bytes.readUInt16LE(offset + 28)
    const next = nameEnd + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32)
    const start = bytes.readUInt32LE(offset + 42)
    if (next > end || start + 30 > central || bytes.readUInt16LE(offset + 34) !== 0) invalidZip('成员位置错误')
    const name = bytes.toString('latin1', offset + 46, nameEnd)
    if ((name !== LEDGER && name !== CONTACTS) || members.some(m => m.name === name)) invalidZip('含意外路径或重复成员')
    if ((flags & ~0x080e) !== 0 || (method !== 0 && method !== 8)) invalidZip('仅支持未加密的存储或 Deflate 成员')
    const attr = bytes.readUInt32LE(offset + 38), fileType = attr >>> 28
    if ((attr & 0x10) || (fileType !== 0 && fileType !== 8)) invalidZip('成员不是普通文件')
    if (size > csvLimit) invalidZip(`${name} 解压后超过单个 CSV ${csvLimit / 1024 / 1024} MiB 上限`)
    if (packed > zipLimit || (method === 0 && packed !== size)) invalidZip('成员大小不一致')
    if (bytes.readUInt32LE(start) !== 0x04034b50 || bytes.readUInt16LE(start + 6) !== flags || bytes.readUInt16LE(start + 8) !== method) {
      invalidZip('成员头与目录不一致')
    }
    const localNameEnd = start + 30 + bytes.readUInt16LE(start + 26), body = localNameEnd + bytes.readUInt16LE(start + 28)
    let stop = body + packed
    if (stop > central || bytes.toString('latin1', start + 30, localNameEnd) !== name) invalidZip('成员路径或长度不一致')
    const descriptor = (flags & 8) !== 0
    for (const [field, value] of [[14, crc], [18, packed], [22, size]]) {
      const local = bytes.readUInt32LE(start + field)
      if (local !== value && !(descriptor && local === 0)) invalidZip('成员校验值或长度不一致')
    }
    if (descriptor) {
      if (stop + 12 > central) invalidZip('数据描述符不完整')
      if (bytes.readUInt32LE(stop) === 0x08074b50) stop += 4
      if (stop + 12 > central || bytes.readUInt32LE(stop) !== crc || bytes.readUInt32LE(stop + 4) !== packed || bytes.readUInt32LE(stop + 8) !== size) invalidZip('数据描述符损坏')
      stop += 12
    }
    members.push({ name, start, end: stop, body, size, packed, method, crc })
    offset = next
  }
  members.sort((a, b) => a.start - b.start)
  if (offset !== end || members[0].start !== 0 || members[0].end !== members[1].start || members[1].end !== central) invalidZip('含隐藏、重叠或缺失的成员')
  const pair = {} as Complete
  for (const m of members) {
    const compressed = bytes.subarray(m.body, m.body + m.packed)
    let data: Buffer
    try { data = m.method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: Math.max(1, m.size) }) }
    catch { invalidZip('解压失败或实际输出超过限制') }
    if (data.length !== m.size || crc32(data) !== m.crc) invalidZip('成员校验失败')
    pair[m.name] = data
  }
  return pair
}

function historyItem(name: string): HistoryItem | undefined {
  const m = BACKUP_NAME.exec(name)
  if (!m) return
  const created = `${m[1]}:${m[2]}:${m[3]}`
  if (!Number.isFinite(Date.parse(created))) return
  const reason = m[4] as Reason
  return { reason, day: m[5], backup: Object.freeze({ name, created, reason: REASONS[reason], entries: +m[6], contacts: +m[7], groups: +m[8] }) }
}

function readMark(bytes: Buffer): Mark {
  let value: Partial<Mark> | null
  try { value = JSON.parse(bytes.toString('utf8')) } catch { throw new Error('事务清单损坏，请保留恢复目录。') }
  const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
  if (!Array.isArray(value?.before) || !Array.isArray(value.after) || value.before.length !== 2 || value.after.length !== 2 ||
      !value.before.every(v => v === null || hash(v)) || !value.after.every(hash)) throw new Error('事务清单损坏，请保留恢复目录。')
  return { before: value.before, after: value.after }
}

export class Store {
  private readonly dir: string
  private readonly backupDir: string
  private tail: Promise<void> = Promise.resolve()
  private release?: () => Promise<void>
  private compromised = false
  private interrupted = false
  private restoreAllowed = false
  private needsOwner = false
  private data: Ledger = empty()
  private good: Complete | null = null
  private expected: string | null = null
  private warning = ''
  private revision = randomUUID()
  private updated = new Date().toISOString()
  private history: HistoryItem[] = []

  constructor(dir: string) { this.dir = resolve(dir); this.backupDir = join(this.dir, 'backups') }

  private serial<T>(op: () => Promise<T>): Promise<T> {
    const result = this.tail.then(op)
    this.tail = result.then(() => {}, () => {})
    return result
  }

  private owner() {
    if (!this.release || this.compromised) throw new Error('账本未打开或实例锁已失效，请重新启动服务。')
  }

  private checkRevision(revision: string) {
    this.owner()
    if (revision !== this.revision) throw new Error('账本版本已改变，请刷新并重新预览；没有写入任何更改。')
  }

  private async disk(): Promise<Disk> {
    const [a, b] = await Promise.all(FILES.map(name => optionalFile(join(this.dir, name), MAX_DISK_CSV)))
    const pair = { [LEDGER]: a?.bytes ?? null, [CONTACTS]: b?.bytes ?? null }
    this.needsOwner = a !== null && b === null
    return { pair, key: pairKey(pair), updated: new Date(Math.max(a?.mtime ?? 0, b?.mtime ?? 0)).toISOString() }
  }

  private async observed(): Promise<Disk> {
    try { return await this.disk() }
    catch (e) { this.restoreAllowed = false; this.warning = `无法读取当前文件，已暂停写入：${message(e)}`; throw new Error(this.warning) }
  }

  private match(key: string, expected: string | null) {
    this.owner()
    if (key !== expected) {
      this.restoreAllowed = false
      this.warning = '磁盘上的 CSV 已在外部更改，已暂停写入。请验证并重新载入文件。'
      throw new Error(this.warning)
    }
  }

  private publish(data: Ledger, pair: Complete, key: string, updated: string) {
    // Snapshots share the published model. A caller cannot mutate a balance or a
    // participant through one of those references without validation and persistence.
    if (!Object.isFrozen(data.entries)) {
      for (const entry of data.entries) {
        if (Object.isFrozen(entry)) continue
        for (const person of entry.people) Object.freeze(person)
        Object.freeze(entry.people); Object.freeze(entry)
      }
      Object.freeze(data.entries)
    }
    if (!Object.isFrozen(data.contacts)) {
      for (const c of data.contacts) { Object.freeze(c.aliases); Object.freeze(c) }
      Object.freeze(data.contacts)
    }
    Object.freeze(data.groups)
    this.data = data; this.good = pair; this.expected = key; this.updated = updated
    this.needsOwner = false
    this.revision = randomUUID(); this.warning = ''; this.restoreAllowed = true
  }

  private diagnostic(disk: Disk, text: string) {
    // Do not adopt unexpected external bytes as the target of an older ZIP preview.
    if (this.expected !== disk.key) this.restoreAllowed = false
    this.warning = `账本未同步，已暂停写入：${text}`
  }

  async init(): Promise<void> {
    return this.serial(async () => {
      if (this.release) throw new Error('账本实例已打开。')
      await mkdir(this.dir, { recursive: true, mode: 0o700 }); await dirInfo(this.dir)
      try {
        this.release = await lockfile.lock(this.dir, {
          lockfilePath: join(this.dir, LOCK), stale: 120_000, update: 15_000, retries: 0,
          onCompromised: () => { this.compromised = true; this.warning = '账本实例锁已失效，已停止写入，请重启服务。' },
        })
      } catch (e) { throw new Error(`无法取得账本独占锁，请确认没有其他实例使用数据目录：${message(e)}`) }
      this.compromised = false; this.expected = null; this.good = null; this.data = empty(); this.history = []; this.restoreAllowed = false
      this.revision = randomUUID(); this.updated = new Date().toISOString()
      try {
        await this.recover()
        const fresh = (await readdir(this.dir)).every(name => name === LOCK)
        const disk = await this.disk()
        this.expected = disk.key; this.restoreAllowed = true
        if (fresh) {
          const data = empty(), pair = { [LEDGER]: Buffer.from(writeLedger([])), [CONTACTS]: Buffer.from(writeContacts(data)) }
          await this.persist(disk.pair, pair, async () => this.match((await this.observed()).key, disk.key))
          this.publish(data, pair, pairKey(pair), new Date().toISOString())
        } else {
          const data = parsePair(disk.pair)
          if (complete(disk.pair)) this.publish(data, disk.pair, disk.key, disk.updated)
        }
      } catch (e) { this.warning = `账本未同步，已暂停写入：${message(e)}` }
      try {
        await ensureDir(this.backupDir)
        await rm(join(this.backupDir, TEMP), { force: true })
        await this.loadHistory()
      } catch (e) {
        this.restoreAllowed = false
        this.warning = [this.warning, `无法读取备份目录：${message(e)}`].filter(Boolean).join(' ')
      }
    })
  }

  async close(): Promise<void> {
    return this.serial(async () => {
      const release = this.release
      this.release = undefined
      if (release && !this.compromised) await release()
    })
  }

  snapshot(): Snapshot {
    return { ...this.data, revision: this.revision, updated: this.updated, warning: this.warning,
      canRestore: Boolean(this.release) && this.restoreAllowed && !this.compromised && !this.interrupted,
      needsOwner: this.needsOwner,
      backups: this.history.map(h => h.backup) }
  }

  // The rename STAGE -> TXN is the durable prepare record. A marker inside TXN is
  // created only after both destination names are durable. Detach TXN atomically
  // before deleting any artifacts so recovery can itself be interrupted and repeated.
  private async finishTransaction() {
    await rename(join(this.dir, TXN), join(this.dir, DONE)); await syncDir(this.dir)
    await rm(join(this.dir, DONE), { recursive: true }); await syncDir(this.dir)
  }

  private async recover() {
    this.owner(); this.interrupted = true
    for (const name of [TEMP, STAGE, DONE]) await rm(join(this.dir, name), { force: true, recursive: name !== TEMP })
    const tx = join(this.dir, TXN)
    try { await dirInfo(tx) } catch (e) { if (isMissing(e)) { this.interrupted = false; return } throw e }
    const mark = readMark((await readSmall(join(tx, 'record.json'), 1024)).bytes)
    const disk = await this.disk(), actual = hashes(disk.pair)
    if (await optionalFile(join(tx, 'committed'), 0)) {
      if (!actual.every((hash, i) => hash === mark.after[i])) throw new Error('已提交事务的文件不匹配，保留事务目录以供恢复。')
      parsePair(disk.pair)
    } else {
      const old: Pair = { [LEDGER]: null, [CONTACTS]: null }
      for (const [i, name] of FILES.entries()) {
        if (actual[i] !== mark.before[i] && actual[i] !== mark.after[i]) throw new Error(`${name} 与中断事务的任一版本均不相符；请先排查外部修改。`)
        if (mark.before[i] !== null) {
          const { bytes } = await readSmall(join(tx, `old-${name}`), MAX_DISK_CSV)
          if (digest(bytes) !== mark.before[i]) throw new Error(`事务中的 ${name} 原件校验失败。`)
          old[name] = bytes
        }
      }
      for (const [i, name] of FILES.entries()) {
        this.owner()
        if (actual[i] === mark.before[i]) continue
        if (old[name] === null) await unlink(join(this.dir, name))
        else await atomicFile(this.dir, name, old[name])
      }
      await syncDir(this.dir)
    }
    await this.finishTransaction(); this.interrupted = false
  }

  private async persist(before: Pair, after: Complete, guard: () => Promise<void>) {
    if (this.interrupted) throw new Error('尚有未完成的事务，请先验证并重新载入文件。')
    const changed = FILES.filter(name => before[name] === null || !(before[name] === after[name] || before[name].equals(after[name])))
    if (!changed.length) { await guard(); return }
    try {
      if (changed.length === 1) {
        await atomicFile(this.dir, changed[0], after[changed[0]], guard, () => { this.interrupted = true })
        this.interrupted = false
        return
      }
      const stage = join(this.dir, STAGE), tx = join(this.dir, TXN)
      await mkdir(stage, { mode: 0o700 })
      try {
        for (const name of FILES) {
          if (before[name] !== null) await createFile(join(stage, `old-${name}`), before[name])
          await createFile(join(stage, `next-${name}`), after[name])
        }
        await createFile(join(stage, 'record.json'), JSON.stringify({ before: hashes(before), after: hashes(after) }))
        await syncDir(stage); await guard(); this.owner()
        await rename(stage, tx); this.interrupted = true; await syncDir(this.dir)
        for (const name of FILES) { this.owner(); await rename(join(tx, `next-${name}`), join(this.dir, name)) }
        await syncDir(this.dir); await syncDir(tx)
        await createFile(join(tx, 'committed'), ''); await syncDir(tx)
        await this.finishTransaction(); this.interrupted = false
      } finally { if (!this.interrupted) await rm(stage, { recursive: true, force: true }) }
    } catch (e) {
      if (this.interrupted) this.warning = `保存结果尚未确认，已暂停写入。请验证并重新载入：${message(e)}`
      throw new Error(this.interrupted ? this.warning : `未能保存账本：${message(e)}`)
    }
  }

  private async loadHistory() {
    await dirInfo(this.backupDir)
    const items: HistoryItem[] = []
    for (const file of await readdir(this.backupDir, { withFileTypes: true })) {
      const item = file.isFile() && historyItem(file.name)
      if (item) items.push(item)
    }
    this.history = items.sort((a, b) => b.backup.name.localeCompare(a.backup.name))
  }

  private async backups(pair: Complete, data: Ledger, reason?: Reason, policy?: Policy) {
    if (!reason && !policy?.daily) return
    try {
      await this.loadHistory()
      const now = new Date(), day = dayOf(now, policy?.timezone ?? 'UTC')
      const reasons: Reason[] = []
      if (policy?.daily && !this.history.some(h => h.reason === 'daily' && h.day === day)) reasons.push('daily')
      if (reason) reasons.push(reason)
      if (reasons.length) {
        const bytes = pack(pair)
        for (const kind of reasons) {
          const stamp = new Date().toISOString().replaceAll(':', '-')
          const name = `${stamp}_${kind}_${day}_${data.entries.length}-${data.contacts.length}-${data.groups.length}_${uuid()}.zip`
          this.owner(); await atomicFile(this.backupDir, name, bytes)
          this.history.unshift(historyItem(name)!)
        }
      }
      if (policy?.daily) {
        if (!Number.isSafeInteger(policy.retention) || policy.retention < 1) throw new Error('每日备份保留天数无效。')
        const cutoff = Date.parse(`${day}T00:00:00Z`) - (policy.retention - 1) * 86_400_000
        const expired = this.history.filter(h => h.reason === 'daily' && Date.parse(`${h.day}T00:00:00Z`) < cutoff)
        if (expired.length) {
          for (const h of expired) { this.owner(); await unlink(join(this.backupDir, h.backup.name)) }
          await syncDir(this.backupDir); await this.loadHistory()
        }
      }
    } catch (e) { throw new Error(`备份失败，未更改业务文件：${message(e)}`) }
  }

  private requireGood(): Complete {
    this.owner()
    if (!this.good || this.warning || this.interrupted) throw new Error(this.warning || '暂无完整的已验证账本。')
    return this.good
  }

  async change(revision: string, change: Change, policy: Policy): Promise<void> {
    return this.serial(async () => {
      this.checkRevision(revision)
      const before = this.requireGood(), expected = this.expected
      const guard = async () => this.match((await this.observed()).key, expected)
      await guard()
      const next = applyChange(this.data, change)
      const renamed = next.ownerName !== this.data.ownerName
      if (change.kind === 'owner' && !renamed) return
      const pair = {
        [LEDGER]: !renamed && isDeepStrictEqual(next.entries, this.data.entries) ? before[LEDGER] : Buffer.from(writeLedger(next.entries, next.ownerName)),
        [CONTACTS]: !renamed && next.autoAddContacts === this.data.autoAddContacts && isDeepStrictEqual(next.groups, this.data.groups)
          && isDeepStrictEqual(next.contacts, this.data.contacts) ? before[CONTACTS] : Buffer.from(writeContacts(next)),
      }
      for (const name of FILES) {
        if (pair[name] !== before[name] && pair[name].length > MAX_CSV) {
          throw new Error(`保存后的 ${name} 超过单个 CSV 5 MiB 的限制，原文件未更改。`)
        }
      }
      const reason = change.kind === 'append' ? 'import' : change.kind === 'delete' || change.kind === 'removeContact' ? 'delete'
        : renamed || (change.kind === 'contact' && change.original && change.original !== change.contact.name.trim()) ? 'rename' : undefined
      await this.backups(before, this.data, reason, policy)
      await this.persist(before, pair, guard)
      this.publish(next, pair, pairKey(pair), new Date().toISOString())
    })
  }

  async backup(): Promise<void> {
    return this.serial(async () => {
      const pair = this.requireGood(); this.match((await this.observed()).key, this.expected)
      await this.backups(pair, this.data, 'manual')
    })
  }

  private async archive(name: string): Promise<Buffer> {
    if (!BACKUP_NAME.test(name) || !this.history.some(h => h.backup.name === name)) throw new Error('备份文件不存在或名称无效。')
    try {
      await dirInfo(this.backupDir)
      return (await readSmall(join(this.backupDir, name), MAX_DISK_ZIP)).bytes
    } catch (e) { throw new Error(`无法读取所选备份：${message(e)}`) }
  }

  async download(file: string): Promise<Buffer> {
    return this.serial(async () => {
      this.owner()
      if (file !== LEDGER && file !== CONTACTS && file !== 'full.zip') return this.archive(file)
      if (!this.good) throw new Error('当前没有已验证的完整版本可供导出。')
      return file === 'full.zip' ? pack(this.good) : Buffer.from(this.good[file])
    })
  }

  private async candidate(source: string | Buffer, disk: Disk, rebuildOwner?: string): Promise<Candidate> {
    if (source === 'reload') {
      try {
        const data = parsePair(disk.pair, rebuildOwner)
        if (complete(disk.pair)) {
          if (disk.key !== this.expected) {
            this.restoreAllowed = false
            this.warning = '磁盘文件已更改。请核对预览并确认重新载入；旧版本暂不可写。'
          }
          return { data, bytes: disk.pair, key: disk.key, sourceKey: 'reload' }
        }
        this.diagnostic(disk, '缺少 contacts.csv；确认重新载入将按账目重建联系人，不会还原分组、别名、置顶或标记。')
        const contacts = Buffer.from(writeContacts(data))
        if (contacts.length > MAX_CSV) throw new Error('重建后的 contacts.csv 超过单个 CSV 5 MiB 的限制，请先恢复原通讯录。')
        return { data, bytes: { [LEDGER]: disk.pair[LEDGER]!, [CONTACTS]: contacts }, key: disk.key, sourceKey: 'reload' }
      } catch (e) { this.diagnostic(disk, message(e)); throw new Error(this.warning) }
    }
    this.match(disk.key, this.expected)
    if (!this.restoreAllowed) throw new Error('数据尚未同步，请先验证并重新载入，不能用备份覆盖外部修改。')
    const archive = Buffer.isBuffer(source) ? source : await this.archive(source)
    const bytes = unpack(archive, Buffer.isBuffer(source)), data = parsePair(bytes), key = digest(archive)
    return { data, bytes, key, sourceKey: Buffer.isBuffer(source) ? 'upload' : source }
  }

  async inspect(source: Buffer | string, rebuildOwner?: string): Promise<{ ledger: Ledger; inspection: Inspection }> {
    return this.serial(async () => {
      this.owner()
      if (this.interrupted) {
        if (source !== 'reload') throw new Error('存在中断事务，请先验证磁盘文件以执行恢复。')
        try { await this.recover() } catch (e) { this.warning = `恢复失败：${message(e)}`; throw new Error(this.warning) }
      }
      const disk = await this.observed(), candidate = await this.candidate(source, disk, rebuildOwner)
      // Keep these fingerprints with the requesting session, never with a shared filename.
      return {
        ledger: candidate.data,
        inspection: {
          revision: this.revision, sourceKey: candidate.sourceKey, sourceHash: candidate.key, diskHash: disk.key,
          rebuildOwner: source === 'reload' && disk.pair[CONTACTS] === null ? candidate.data.ownerName ?? OWNER : undefined,
        },
      }
    })
  }

  // Damaged or missing originals are not a restorable business snapshot. Preserve their
  // exact bytes (and absence) off the public history before any explicitly approved repair.
  private async preserveDamaged(pair: Pair) {
    const dir = join(this.dir, 'recovery')
    try {
      await ensureDir(dir); await rm(join(dir, TEMP), { force: true })
      await atomicFile(dir, `damaged-${new Date().toISOString().replaceAll(':', '-')}-${uuid()}.zip`, pack(pair))
    } catch (e) { throw new Error(`无法保全损坏的原文件，已取消恢复：${message(e)}`) }
  }

  async replace(seen: Inspection, source: Buffer | string, policy: Policy = DEFAULT_POLICY): Promise<void> {
    return this.serial(async () => {
      this.checkRevision(seen.revision)
      if (this.interrupted) throw new Error('请先验证磁盘文件以完成中断事务的恢复。')
      const disk = await this.observed(), proposed = await this.candidate(source, disk, seen.rebuildOwner)
      if (seen.sourceKey !== proposed.sourceKey || seen.sourceHash !== proposed.key || seen.diskHash !== disk.key) {
        throw new Error('预览已失效或源文件发生变化，请重新预览并确认。')
      }
      const guard = async () => {
        this.match((await this.observed()).key, disk.key)
        if (source !== 'reload') {
          const bytes = Buffer.isBuffer(source) ? source : await this.archive(source)
          if (digest(bytes) !== proposed.key) throw new Error('备份源文件已更改，请重新预览。')
        }
      }
      if (source === 'reload' && complete(disk.pair)) {
        await guard(); this.publish(proposed.data, proposed.bytes, proposed.key, disk.updated)
        return
      }
      if (!this.good || this.expected !== disk.key) await this.preserveDamaged(disk.pair)
      if (this.good) await this.backups(this.good, this.data, 'restore', policy)
      await this.persist(disk.pair, proposed.bytes, guard)
      this.publish(proposed.data, proposed.bytes, pairKey(proposed.bytes), new Date().toISOString())
    })
  }
}
