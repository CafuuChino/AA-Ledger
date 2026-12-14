import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../server/api.ts'
import { provision } from '../server/access.ts'
import type { State } from '../shared/types.ts'

async function instance(t: TestContext, httpOrigin = '') {
  const root = await mkdtemp(join(tmpdir(), 'aa-http-'))
  const token = await provision(root)
  assert.ok(token)
  assert.equal(await provision(root), null)
  const server = await createServer(root, 'https://ledger.example', '', httpOrigin)
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }) })
  const call = (path: string, payload?: object, cookie = '') => server.inject({
    method: payload === undefined ? 'GET' : 'POST', url: '/api/' + path, payload,
    headers: { host: 'ledger.example', origin: 'https://ledger.example', cookie, 'x-aa-request': '1' },
  })
  const login = await call('login', { token })
  assert.equal(login.statusCode, 200)
  const cookie = login.headers['set-cookie']!.toString().split(';')[0]
  return { token, server, call, cookie, login, root }
}

test('HTTP login requires explicit opt-in and preserves the HTTPS cookie boundary', async t => {
  const host = 'ledger.example:18088', origin = `http://${host}`
  const { server, token, cookie: secure } = await instance(t, origin)
  const login = (address: string, name = host) => server.inject({
    method: 'POST', url: '/api/login', payload: { token },
    headers: { host: name, origin: address, 'x-aa-request': '1' },
  })
  assert.equal((await login('http://other.example')).statusCode, 403)
  assert.equal((await login(origin, 'other.example')).statusCode, 403)
  assert.equal((await login(origin, 'ledger.example:8080')).statusCode, 403)
  assert.equal((await login(origin, 'ledger.example')).statusCode, 403)
  assert.equal((await login('https://ledger.example')).statusCode, 403)
  const response = await login(origin)
  assert.equal(response.statusCode, 200)
  const header = response.headers['set-cookie']!.toString()
  assert.doesNotMatch(header, /;\s*Secure/i)
  assert.match(header, /HttpOnly/)
  assert.match(header, /SameSite=Strict/)
  const plain = header.split(';')[0]
  const state = (authority: string, cookie: string) => server.inject({
    method: 'GET', url: '/api/state', headers: { host: authority, cookie },
  })
  assert.equal((await state(host, plain)).statusCode, 200)
  assert.equal((await state(host, secure)).statusCode, 401)
  assert.equal((await state('ledger.example', plain)).statusCode, 401)
  const logout = await server.inject({
    method: 'POST', url: '/api/logout', payload: {},
    headers: { host, origin, 'x-aa-request': '1', cookie: `${plain}; ${secure}` },
  })
  assert.equal(logout.statusCode, 200)
  assert.equal((await state(host, plain)).statusCode, 401)
  assert.equal((await state('ledger.example', secure)).statusCode, 200)
})

test('LAN and public HTTP sessions share the ledger but require matching Host and Origin', async t => {
  const external = 'ledger.example:18088', lan = '10.0.0.5:8080'
  const { server, token } = await instance(t, `http://${external},http://${lan}`)
  const post = (host: string, path: string, payload: object, cookie = '', source = host) => server.inject({
    method: 'POST', url: '/api/' + path, payload,
    headers: { host, origin: `http://${source}`, cookie, 'x-aa-request': '1' },
  })
  for (const [host, source] of [[lan, external], [external, lan], ['10.0.0.6:8080', '10.0.0.6:8080'], ['10.0.0.5:18088', '10.0.0.5:18088']]) {
    assert.equal((await post(host, 'login', { token }, '', source)).statusCode, 403)
  }
  const sessions = await Promise.all([external, lan].map(async host => {
    const login = await post(host, 'login', { token })
    assert.equal(login.statusCode, 200)
    const header = login.headers['set-cookie']!.toString()
    assert.match(header, /^aa-http=/)
    assert.doesNotMatch(header, /;\s*(Domain=|Secure)/i)
    return { host, cookie: header.split(';')[0], revision: login.json<State>().revision }
  }))
  const [outside, inside] = sessions
  const entry = { date: '2026-06-01', description: 'Lunch', amount: 100, people: [{ name: 'Alex', free: false }] }
  const change = { revision: inside.revision, change: { kind: 'entry', entry } }
  assert.equal((await post(lan, 'change', change, inside.cookie, external)).statusCode, 403)
  assert.equal((await post(lan, 'change', change, inside.cookie)).statusCode, 200)
  assert.equal((await post(lan, 'logout', {}, inside.cookie)).statusCode, 200)
  const state = (headers: { host: string; cookie: string }) => server.inject({
    method: 'GET', url: '/api/state', headers: { host: headers.host, cookie: headers.cookie },
  })
  assert.equal((await state(inside)).statusCode, 401)
  assert.deepEqual((await state(outside)).json<State>().entries, [entry])
})

test('HTTP stays disabled by default even for the configured hostname', async t => {
  const { server, token } = await instance(t)
  const result = await server.inject({ method: 'POST', url: '/api/login', payload: { token },
    headers: { host: 'ledger.example:18088', origin: 'http://ledger.example:18088', 'x-aa-request': '1' } })
  assert.equal(result.statusCode, 403)
})

test('renaming the owner updates raw exports and invalidates drafts without merging contacts', async t => {
  const { call, login, cookie } = await instance(t)
  const entry = { date: '2026-06-01', description: 'Dinner', amount: 1000,
    people: [{ name: '本人', free: false }, { name: 'Alex', free: false }] }
  const before = (await call('change', { revision: login.json().revision, change: { kind: 'entry', entry } }, cookie)).json<State>()
  const rename = (name: unknown) => call('change', { revision: before.revision, change: { kind: 'owner', name } }, cookie)
  for (const invalid of ['Alex', 'alex', 'Guest(free)', 'x'.repeat(33), 'A\nB', 7, '  ']) {
    assert.equal((await rename(invalid)).statusCode, 400)
  }
  const saved = (await rename(' Ricca ')).json<State>()
  assert.equal(saved.ownerName, 'Ricca')
  assert.notEqual(saved.revision, before.revision)
  assert.deepEqual(saved.entries, [entry])
  assert.deepEqual(saved.contacts.map(c => c.name), ['Alex'])
  assert.match((await call('download/ledger.csv', undefined, cookie)).body, /Ricca,Alex/)
  assert.equal((await rename('Stale')).statusCode, 400)
})

test('persistent and temporary sessions, revocation and explicit token rotation', async t => {
  const { call, login, cookie, token, server, root } = await instance(t)
  assert.equal((await call('download/ledger.csv')).statusCode, 401)
  const attributes = login.headers['set-cookie']!.toString().split(';').slice(1).join(';')
  for (const field of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Max-Age=2592000']) assert.ok(attributes.includes(field))
  const temp = await call('login', { token, temporary: true })
  assert.ok(!temp.headers['set-cookie']!.toString().includes('Max-Age'))
  const second = temp.headers['set-cookie']!.toString().split(';')[0]
  const current = await call('revoke', { id: 'others' }, cookie)
  assert.equal(current.json().length, 1)
  assert.equal((await call('state', undefined, second)).statusCode, 401)
  await call('rotation/start', { token }, cookie)
  await call('rotation/cancel', {}, cookie)
  const start = await call('rotation/start', { token }, cookie)
  const next = start.json().candidate
  assert.ok(next && next !== token)
  assert.equal((await call('rotation/confirm', { token: next }, cookie)).statusCode, 200)
  assert.equal((await call('state', undefined, cookie)).statusCode, 401)
  assert.equal((await call('login', { token })).statusCode, 400)
  await server.close()
  const restarted = await createServer(root, 'https://ledger.example', '')
  try {
    const result = await restarted.inject({ method: 'POST', url: '/api/login', headers: { host:'ledger.example', 'x-aa-request':'1' }, payload:{token:next} })
    assert.equal(result.statusCode, 200)
  } finally { await restarted.close() }
})

for (const mode of ['reload', 'backup']) {
  test(`a second device previewing a changed ${mode} cannot authorize the first device's stale preview`, async t => {
    const { call, token, root, cookie: phone } = await instance(t)
    const second = await call('login', { token })
    const desktop = second.headers['set-cookie']!.toString().split(';')[0]
    const initial = (await call('backup', {}, phone)).json<State>()
    const source = mode === 'reload' ? 'reload' : initial.backups[0].name
    const empty = (await call('download/full.zip', undefined, phone)).rawPayload
    const entry = { date: '2026-06-01', description: 'Dinner', amount: 900, people: [{ name: '本人', free: false }] }
    const added = await call('change', { revision: initial.revision, change: { kind: 'entry', entry } }, phone)
    const revision = added.json<State>().revision
    const dir = join(root, 'ledger')
    if (mode === 'backup') {
      await writeFile(join(dir, 'backups', source), (await call('download/full.zip', undefined, phone)).rawPayload)
    }
    const first = (await call('inspect', { source }, phone)).json()
    assert.deepEqual(first.ledger.entries, [entry])
    if (mode === 'reload') await writeFile(join(dir, 'ledger.csv'), '')
    else await writeFile(join(dir, 'backups', source), empty)
    const latest = (await call('inspect', { source }, desktop)).json()
    assert.deepEqual(latest.ledger.entries, [])
    const stale = await call('replace', { source, revision, digest: first.digest }, phone)
    assert.equal(stale.statusCode, 400)
    assert.match(stale.json().error, /预览/)
    const current = (await call('state', undefined, phone)).json<State>()
    assert.equal(current.revision, revision)
    assert.deepEqual(current.entries, [entry])
    const confirmed = await call('replace', { source, revision, digest: latest.digest }, desktop)
    assert.equal(confirmed.statusCode, 200, confirmed.json().error)
    assert.deepEqual(confirmed.json<State>().entries, [])
  })
}

test('reference ledger, stale settlement, auto-clearing long-term and full ZIP round trip', async t => {
  const { call, cookie, login } = await instance(t)
  const post = (path: string, data: object) => call(path, data, cookie)
  const entry = {date:'2026-06-01', description:'Dinner', amount:30000, people:[{name:'本人',free:false},{name:'Alex',free:false},{name:'Casey',free:true}]}
  const added = await post('change', { revision:login.json().revision, change:{kind:'append',entries:[entry]} })
  assert.equal(added.statusCode, 200, added.json().error)
  const alex = added.json<State>().contacts.find(c => c.name === 'Alex')!
  const flagged = await post('change', {revision:added.json().revision,change:{kind:'contact',original:'Alex',contact:{...alex,longTerm:true}}})
  assert.equal(flagged.statusCode, 200, flagged.json().error)
  const backup = await call('download/full.zip', undefined, cookie)
  assert.equal(backup.statusCode, 200)
  const data = {revision:flagged.json().revision,change:{kind:'entry',entry:{...entry,amount:-10000,people:[entry.people[1]]}}}
  const results = await Promise.all([post('change',data),post('change',data)])
  assert.equal(results.filter(r=>r.statusCode===200).length, 1)
  const state = (await call('state',undefined,cookie)).json<State>()
  assert.equal(state.entries.length, 2)
  assert.equal(state.contacts.find(c=>c.name==='Alex')?.longTerm,false)
  const source = {source:'upload',base64:backup.rawPayload.toString('base64')}
  const preview = await post('inspect',source)
  assert.equal(preview.statusCode,200,preview.json().error)
  assert.equal((await post('replace',{...source,digest:'stale',revision:state.revision})).statusCode,400)
  const restored = await post('replace',{...source,digest:preview.json().digest,revision:state.revision})
  assert.equal(restored.statusCode,200,restored.json().error)
  assert.deepEqual(restored.json().entries,[entry])
  assert.equal(restored.json<State>().contacts.find(c=>c.name==='Alex')?.longTerm,true)
})
