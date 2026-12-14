import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { unzipSync, zipSync } from 'fflate'
import { Store } from '../server/store.ts'
import { readContacts, readLedger } from '../shared/csv.ts'
import { balances } from '../shared/domain.ts'
import type { Change, Policy } from '../shared/types.ts'

const policy: Policy = { timezone: 'Asia/Shanghai', daily: false, retention: 30, days: 30 }
const filenames = ['ledger.csv', 'contacts.csv'] as const
const purchase: Change = { kind: 'entry', entry: { date: '2026-06-01', description: '晚餐', amount: 100, people: [{ name: '甲', free: false }] } }

async function fixture(t: TestContext, prepare?: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'aa-ledger-test-'))
  const store = new Store(dir)
  t.after(async () => { try { await store.close() } finally { await rm(dir, { recursive: true, force: true }) } })
  await prepare?.(dir)
  await store.init()
  return { dir, store }
}

async function files(dir: string) { return Promise.all(filenames.map(name => readFile(join(dir, name)))) }

function zip(entries: Record<string, Uint8Array>, level: 0 | 6 = 6) {
  return Buffer.from(zipSync(entries, { level }))
}

test('a live writer excludes a second instance, and a stale instance lock is recoverable', async t => {
  const { dir, store } = await fixture(t, async dir => {
    const lock = join(dir, '.aa-instance.lock')
    await mkdir(lock)
    const old = new Date(Date.now() - 600_000)
    await utimes(lock, old, old)
  })
  assert.equal(store.snapshot().warning, '')
  const second = new Store(dir)
  try {
    await assert.rejects(second.init(), /独占锁/)
    await store.change(store.snapshot().revision, purchase, policy)
    await store.close(); await second.init()
    assert.deepEqual(second.snapshot().entries, [purchase.entry])
    assert.deepEqual(second.snapshot().contacts.map(c => c.name), ['甲'])
  } finally { await second.close() }
})

test('new-name discovery survives restart and ZIP restore without backfilling past participants', async t => {
  const { store } = await fixture(t)
  const change = (op: Change) => store.change(store.snapshot().revision, op, policy)
  await change({ kind: 'autoAddContacts', enabled: false })
  await change({ kind: 'append', entries: [purchase.entry] })
  const zip = await store.download('full.zip')
  await store.close(); await store.init()
  assert.equal(store.snapshot().autoAddContacts, false)
  assert.deepEqual(store.snapshot().contacts, [])
  assert.equal(balances(store.snapshot()).get('甲')!.due, 100)
  await change({ kind: 'autoAddContacts', enabled: true })
  await change({ kind: 'entry', entry: { ...purchase.entry, people: [{ name: '甲', free: false }, { name: '乙', free: true }] } })
  await store.close(); await store.init()
  assert.equal(store.snapshot().autoAddContacts, true)
  assert.deepEqual(store.snapshot().contacts.map(c => c.name), ['乙'])
  const { inspection } = await store.inspect(zip)
  await store.replace(inspection, zip, policy)
  assert.equal(store.snapshot().autoAddContacts, false)
  assert.deepEqual(store.snapshot().contacts, [])
  assert.equal(balances(store.snapshot()).get('甲')!.due, 100)
})

test('a revision can record only one payment, including concurrent same-process calls', async t => {
  const { store, dir } = await fixture(t)
  await store.change(store.snapshot().revision, purchase, policy)
  const contact = { ...store.snapshot().contacts[0], longTerm: true }
  await store.change(store.snapshot().revision, { kind: 'contact', original: contact.name, contact }, policy)
  const revision = store.snapshot().revision
  const pay: Change = { kind: 'entry', entry: { ...purchase.entry, description: '还款', amount: -100 } }
  const results = await Promise.allSettled([store.change(revision, pay, policy), store.change(revision, pay, policy)])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
  const [ledger, contacts] = await files(dir)
  assert.deepEqual(readLedger(ledger.toString()).map(e => e.amount), [100, -100])
  assert.equal(readContacts(contacts.toString()).contacts[0].longTerm, false)
  await store.close(); await store.init()
  assert.equal(store.snapshot().warning, '')
  assert.equal(store.snapshot().contacts[0].longTerm, false)
  await assert.rejects(store.change(revision, pay, policy), /版本/)
})

test('each owner rename rewrites historical participant fields, survives restart and restores the paired identity', async t => {
  const { store, dir } = await fixture(t)
  const save = (change: Change) => store.change(store.snapshot().revision, change, policy)
  const entries = readLedger('2026-06-01,本人 and Alex,10.01,本人,Alex Jr.,Sam(free)\n2026-06-02,Tea,4.00,Alex Jr.,本人\n2026-06-03,Refund,-1.00,Alex Jr.\n')
  await save({ kind: 'append', entries })
  await save({ kind: 'owner', name: 'Alex' })
  const first = await store.download('full.zip')
  await save({ kind: 'owner', name: '新名' })
  const [ledger, contacts] = await files(dir)
  assert.equal(ledger.toString(), '2026-06-01,本人 and Alex,10.01,新名,Alex Jr.,Sam(free)\n2026-06-02,Tea,4.00,Alex Jr.,新名\n2026-06-03,Refund,-1.00,Alex Jr.\n')
  assert.equal(readContacts(contacts.toString()).ownerName, '新名')
  const backups = store.snapshot().backups.filter(b => b.reason === '改名前备份')
  assert.equal(backups.length, 2)
  const previous = unzipSync(await store.download(backups[0].name))
  assert.deepEqual(previous['ledger.csv'], unzipSync(first)['ledger.csv'])
  await store.close()
  await store.init()
  assert.equal(store.snapshot().ownerName, '新名')
  assert.deepEqual(store.snapshot().entries, entries)
  await save({ kind: 'entry', entry: entries[1] })
  assert.match((await store.download('ledger.csv')).toString(), /Alex Jr\.,新名\n$/)
  const preview = await store.inspect(first)
  assert.equal(preview.ledger.ownerName, 'Alex')
  await store.replace(preview.inspection, first, policy)
  assert.equal(store.snapshot().ownerName, 'Alex')
  assert.deepEqual(store.snapshot().entries, entries)
  await save({ kind: 'owner', name: '本人' })
  assert.equal(store.snapshot().ownerName, undefined)
  assert.deepEqual(readLedger((await store.download('ledger.csv')).toString()), entries)
})

test('external edits cannot be overwritten; validation is diagnostic and reload remains explicit', async t => {
  const { store, dir } = await fixture(t)
  const ledger = join(dir, 'ledger.csv')
  const original = '\ufeff2026-06-01,"A",1.0,本人\r\n'
  await writeFile(ledger, original)
  await store.replace((await store.inspect('reload')).inspection, 'reload', policy)
  assert.equal((await store.download('ledger.csv')).toString(), original)
  const stamp = await stat(ledger), revision = store.snapshot().revision
  const bad = original.replace('1.0', '0.0')
  await writeFile(ledger, bad); await utimes(ledger, stamp.atime, stamp.mtime)
  await assert.rejects(store.change(revision, purchase, policy), /外部|磁盘/)
  assert.equal(store.snapshot().canRestore, false)
  await assert.rejects(store.inspect(await store.download('full.zip')), /外部|磁盘|同步/)
  await assert.rejects(store.inspect('reload'), /ledger\.csv/)
  assert.match(store.snapshot().warning, /ledger\.csv/)
  assert.equal(store.snapshot().entries[0].description, 'A')
  assert.equal(await readFile(ledger, 'utf8'), bad)
  const corrected = original.replace('"A"', '"B"')
  await writeFile(ledger, corrected)
  const correctedPreview = await store.inspect('reload')
  assert.equal(correctedPreview.ledger.entries[0].description, 'B')
  await writeFile(ledger, corrected.replace('"B"', '"C"'))
  await assert.rejects(store.replace(correctedPreview.inspection, 'reload', policy), /预览/)
  await store.replace((await store.inspect('reload')).inspection, 'reload', policy)
  assert.equal(store.snapshot().warning, '')
  assert.equal(store.snapshot().entries[0].description, 'C')
  await assert.rejects(store.change(revision, purchase, policy), /版本/)
})

test('cold recovery of a renamed owner requires explicit identity and preserves receivables', async t => {
  const { store, dir } = await fixture(t)
  const entries = readLedger('2026-06-01,Meal,10.01,本人,Alex\n2026-06-02,Tea,9.00,Alex,本人,Sam(free)\n')
  await store.change(store.snapshot().revision, { kind: 'append', entries }, policy)
  await store.change(store.snapshot().revision, { kind: 'owner', name: 'Ricca' }, policy)
  const expected = balances(store.snapshot()), raw = await store.download('ledger.csv')
  await store.close()
  await rm(join(dir, 'contacts.csv'))
  await store.init()
  assert.equal(store.snapshot().needsOwner, true)
  await assert.rejects(store.inspect('reload'), /本人名称/)
  await assert.rejects(store.inspect('reload', '   '), /不能为空/)
  await assert.rejects(readFile(join(dir, 'contacts.csv')), { code: 'ENOENT' })
  const preview = await store.inspect('reload', ' Ricca ')
  assert.equal(preview.ledger.ownerName, 'Ricca')
  assert.deepEqual(balances(preview.ledger), expected)
  await store.inspect('reload', '本人')
  await store.replace(preview.inspection, 'reload', policy)
  assert.equal(store.snapshot().needsOwner, false)
  await store.close()
  await store.init()
  assert.equal(store.snapshot().ownerName, 'Ricca')
  assert.equal(balances(store.snapshot()).has('Ricca'), false)
  assert.deepEqual(balances(store.snapshot()), expected)
  assert.equal(balances(store.snapshot()).get('Alex')?.due, 800)
  assert.deepEqual(await store.download('ledger.csv'), raw)
})

test('missing metadata is not silently published; rebuilding is previewed and retains the original ledger bytes', async t => {
  const text = '2026-06-01,茶,2.5,乙,甲(free)\r\n'
  const { store, dir } = await fixture(t, dir => writeFile(join(dir, 'ledger.csv'), text))
  assert.match(store.snapshot().warning, /contacts\.csv/)
  assert.deepEqual(store.snapshot().entries, [])
  const { ledger, inspection } = await store.inspect('reload', '本人')
  assert.deepEqual(ledger.contacts.map(c => c.name).sort(), ['乙', '甲'].sort())
  await assert.rejects(readFile(join(dir, 'contacts.csv')), { code: 'ENOENT' })
  await store.replace(inspection, 'reload', policy)
  assert.equal(store.snapshot().warning, '')
  assert.equal(await readFile(join(dir, 'ledger.csv'), 'utf8'), text)
  assert.equal(readContacts(await readFile(join(dir, 'contacts.csv'), 'utf8')).contacts.length, 2)
})

test('existing installations with missing files stay diagnostic and can recover a complete ZIP', async t => {
  const { store, dir } = await fixture(t)
  await store.change(store.snapshot().revision, purchase, policy)
  const saved = await store.download('full.zip')
  await store.close()
  for (const name of filenames) await rm(join(dir, name))
  await store.init()
  assert.match(store.snapshot().warning, /缺少 ledger\.csv/)
  assert.equal(store.snapshot().canRestore, true)
  await assert.rejects(store.change(store.snapshot().revision, purchase, policy), /缺少/)
  for (const name of filenames) await assert.rejects(readFile(join(dir, name)), { code: 'ENOENT' })
  await store.replace((await store.inspect(saved)).inspection, saved, policy)
  assert.deepEqual(store.snapshot().entries, [purchase.entry])
  assert.deepEqual(store.snapshot().contacts.map(c => c.name), ['甲'])
})

test('invalid data at startup exposes no partial ledger and ZIP repair preserves the damaged originals', async t => {
  const { store, dir } = await fixture(t)
  const saved = await store.download('full.zip')
  await store.close()
  const broken = Buffer.from('2026-06-01,一笔,1.00,甲\n2026-02-30,坏日期,2.00,乙\n')
  await writeFile(join(dir, 'ledger.csv'), broken)
  await store.init()
  assert.deepEqual(store.snapshot().entries, [])
  await store.replace((await store.inspect(saved)).inspection, saved, policy)
  const preserved = await readdir(join(dir, 'recovery'))
  assert.equal(preserved.length, 1)
  assert.deepEqual(Buffer.from(unzipSync(await readFile(join(dir, 'recovery', preserved[0])))['ledger.csv']), broken)
  assert.equal(store.snapshot().warning, '')
})

test('daily snapshots use local calendar days; rotations never trim required or manual backups', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-01T15:40:00Z') })
  const { store } = await fixture(t)
  const daily = { ...policy, daily: true, retention: 1 }
  assert.deepEqual(store.snapshot().backups, [])
  await store.backup()
  await store.change(store.snapshot().revision, purchase, daily)
  await store.change(store.snapshot().revision, purchase, daily)
  const first = store.snapshot().backups.find(b => b.reason === '每日自动备份')!
  assert.equal(first.entries, 0)
  assert.equal((await store.inspect(first.name)).ledger.entries.length, 0)
  // UTC date is unchanged; in Shanghai this is the next ledger day.
  t.mock.timers.setTime(Date.parse('2026-06-01T16:05:00Z'))
  await store.change(store.snapshot().revision, { kind: 'append', entries: [purchase.entry] }, daily)
  const history = store.snapshot().backups
  assert.equal(history.filter(b => b.reason === '每日自动备份').length, 1)
  assert.equal(history.find(b => b.reason === '每日自动备份')?.entries, 2)
  assert.equal(history.find(b => b.reason === '导入前备份')?.entries, 2)
  assert.ok(history.some(b => b.reason === '手动备份'))
  await assert.rejects(store.download(first.name))
  await store.close(); await store.init()
  assert.deepEqual(new Set(store.snapshot().backups.map(b => b.name)), new Set(history.map(b => b.name)))
  await store.change(store.snapshot().revision, { kind: 'append', entries: [purchase.entry] }, policy)
  assert.equal(store.snapshot().backups.filter(b => b.reason === '导入前备份').length, 2)
})

test('required backup failures cancel imports and restores before either CSV changes', async t => {
  const { store, dir } = await fixture(t)
  const saved = await store.download('full.zip')
  await store.change(store.snapshot().revision, purchase, policy)
  const before = await files(dir), revision = store.snapshot().revision
  const { inspection } = await store.inspect(saved)
  await rename(join(dir, 'backups'), join(dir, 'backup-moved')); await writeFile(join(dir, 'backups'), 'not a directory')
  await assert.rejects(store.change(revision, { kind: 'append', entries: [purchase.entry] }, policy), /备份失败/)
  await assert.rejects(store.replace(inspection, saved, policy), /备份失败/)
  await assert.rejects(store.change(revision, { kind: 'owner', name: 'Ricca' }, policy), /备份失败/)
  assert.deepEqual(await files(dir), before)
  assert.equal(store.snapshot().revision, revision)
  assert.deepEqual(store.snapshot().entries, [purchase.entry])
})

test('a server-side restore is tied to the inspected archive and the original destination revision', async t => {
  const { store, dir } = await fixture(t)
  await store.backup()
  const backup = store.snapshot().backups[0]
  await store.change(store.snapshot().revision, purchase, policy)
  const archive = await store.inspect(backup.name)
  await writeFile(join(dir, 'backups', backup.name), await store.download('full.zip'))
  await assert.rejects(store.replace(archive.inspection, backup.name, policy), /预览/)
  const revision = store.snapshot().revision, bytes = await store.download('full.zip')
  const upload = await store.inspect(bytes)
  await store.change(revision, purchase, policy)
  await assert.rejects(store.replace(upload.inspection, bytes, policy), /版本/)
  assert.equal(store.snapshot().entries.length, 2)
  for (const name of ['../ledger.csv', '..\\contacts.csv', 'backups/' + backup.name, 'record.json', '.aa-instance.lock']) {
    await assert.rejects(store.download(name)); await assert.rejects(store.inspect(name))
  }
})

test('ZIP inspection rejects duplicate or unexpected paths, broken integrity, invalid UTF-8 and forged size bounds', async t => {
  const { store, dir } = await fixture(t)
  const before = await files(dir), [ledger, contacts] = before
  const duplicate = zip({ 'ledger.csv': ledger, 'xxxxxx.csv': ledger }, 0)
  for (let i = duplicate.indexOf('xxxxxx.csv'); i !== -1; i = duplicate.indexOf('xxxxxx.csv', i + 10)) duplicate.write('ledger.csv', i)
  const good = zip({ 'ledger.csv': ledger, 'contacts.csv': contacts }, 0), corrupt = Buffer.from(good)
  corrupt[corrupt.indexOf(contacts)] ^= 1
  const forged = zip({ 'ledger.csv': Buffer.from('A'.repeat(8192)), 'contacts.csv': contacts })
  const central = forged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  forged.writeUInt32LE(1, 22); forged.writeUInt32LE(1, central + 24)
  const oversized = Buffer.from(forged)
  oversized.writeUInt32LE(0x7fffffff, 22); oversized.writeUInt32LE(0x7fffffff, central + 24)
  const badInput = [
    duplicate, corrupt, forged, oversized, zip({ 'ledger.csv': ledger }),
    zip({ 'ledger.csv': ledger, '../contacts.csv': contacts }),
    zip({ 'ledger.csv': ledger, 'contacts.csv': contacts, 'extra.txt': Buffer.from('x') }),
    zip({ 'ledger.csv': Buffer.from([0xff]), 'contacts.csv': contacts }),
  ]
  for (const bytes of badInput) await assert.rejects(store.inspect(bytes), /ZIP|UTF-8/)
  assert.deepEqual(await files(dir), before)
  assert.deepEqual((await store.inspect(good)).ledger.entries, [])
  assert.equal(store.snapshot().warning, '')
})

for (const phase of ['prepared', 'committed', 'damaged committed'] as const) {
  test(`reopening a ${phase} two-file transaction never publishes a mixed pair`, async t => {
    const { store, dir } = await fixture(t)
    const before = await files(dir)
    await store.change(store.snapshot().revision, purchase, policy)
    const after = await files(dir)
    await store.close()
    // Reconstruct each crash boundary of the published on-disk recovery protocol.
    const tx = join(dir, '.aa-transaction')
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
    await mkdir(tx)
    for (const [i, name] of filenames.entries()) await writeFile(join(tx, `old-${name}`), before[i])
    await writeFile(join(tx, 'record.json'), JSON.stringify({ before: before.map(sha), after: after.map(sha) }))
    if (phase !== 'prepared') await writeFile(join(tx, 'committed'), '')
    if (phase !== 'committed') await writeFile(join(dir, 'contacts.csv'), before[1])
    await store.init()
    if (phase === 'damaged committed') {
      assert.match(store.snapshot().warning, /事务/)
      assert.deepEqual(store.snapshot().entries, [])
      assert.ok((await readdir(tx)).includes('record.json'))
      await assert.rejects(store.change(store.snapshot().revision, purchase, policy))
    } else {
      assert.equal(store.snapshot().warning, '')
      assert.deepEqual(await files(dir), phase === 'prepared' ? before : after)
      assert.deepEqual(store.snapshot().entries, phase === 'prepared' ? [] : [purchase.entry])
      assert.equal((await readdir(dir)).includes('.aa-transaction'), false)
    }
  })
}
