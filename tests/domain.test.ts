import test from 'node:test'
import assert from 'node:assert/strict'
import { applyChange, balances, emptyContact, money, OWNER, parseMoney, split, validateLedger } from '../shared/domain.ts'
import { previewCsv, readContacts, readLedger, writeContacts, writeLedger } from '../shared/csv.ts'
import type { Balance, Change, Entry, Ledger } from '../shared/types.ts'

const HEADER = 'kind,name,group,alias,pin_order,long_term_debt,archived'
const history = `2026-06-01,Dinner,400.00,本人,Alex,Blair,Casey(free)
2026-06-02,Tea,90.00,本人,Alex,Blair
2026-06-03,"Karaoke, room fee",500.00,本人,Alex,Blair,Casey,Drew
2026-06-04,Bank transfer,-150.00,Alex
2026-06-05,Hotpot,240.00,本人,Alex(free),Blair
2026-06-06,Payment,-100.00,Blair
2026-06-07,Cinema tickets,120.00,Alex,Casey
2026-06-08,Payment,-80.00,Alex
2026-06-09,Advance payment,-125.00,Drew`
const address = `${HEADER}
group,Friends,,,,,
group,Colleagues,,,,,
group,Travel,,,,,
contact,Alex,Friends,,2,false,false
alias,Alex,,Lex,,,
alias,Alex,,"A, Jr.",,,
contact,Blair,Colleagues,,1,false,false
contact,Casey,Friends,,,true,false
alias,Casey,,KC,,,
contact,Drew,,,,false,false
contact,Erin,Travel,,,false,true
group,Family,,,,,`
const sample = (): Ledger => validateLedger({ entries: readLedger(history), ...readContacts(address) })
const blank = (): Ledger => ({ entries: [], groups: [], contacts: [] })
function entry(amount: number, ...names: string[]): Entry {
  return { date: '2026-06-10', description: '记账', amount, people: names.map(name => {
    const free = name.endsWith('(free)')
    return { name: free ? name.slice(0, -6) : name, free }
  }) }
}
function add(l: Ledger, amount: number, ...names: string[]): Ledger {
  return applyChange(l, { kind: 'entry', entry: entry(amount, ...names) })
}
function contact(l: Ledger, name: string) { return l.contacts.find(c => c.name === name)! }
function sum(bs: Iterable<Balance>, key: keyof Omit<Balance, 'last'>): number {
  let value = 0
  for (const b of bs) value += b[key]
  return value
}

test('the reference pair reconciles independently for every person, Daily and Long-term', () => {
  const ledger = sample(), b = balances(ledger)
  assert.equal(ledger.entries.length, 9)
  assert.equal(ledger.entries[2].description, 'Karaoke, room fee')
  assert.deepEqual([...b], [
    ['Alex', { charged: 29000, received: 23000, settled: 23000, due: 6000, credit: 0, free: 8000, count: 5, last: '2026-06-08' }],
    ['Blair', { charged: 31000, received: 10000, settled: 10000, due: 21000, credit: 0, free: 0, count: 4, last: '2026-06-06' }],
    ['Casey', { charged: 16000, received: 0, settled: 0, due: 16000, credit: 0, free: 10000, count: 3, last: '2026-06-07' }],
    ['Drew', { charged: 10000, received: 12500, settled: 10000, due: 0, credit: 2500, free: 0, count: 1, last: '2026-06-09' }],
    ['Erin', { charged: 0, received: 0, settled: 0, due: 0, credit: 0, free: 0, count: 0, last: '' }],
  ])
  assert.deepEqual((['charged', 'received', 'settled', 'due', 'credit', 'free'] as const).map(k => sum(b.values(), k)),
    [86000, 45500, 43000, 43000, 2500, 18000])
  const daily = ledger.contacts.filter(c => !c.longTerm).map(c => b.get(c.name)!)
  assert.deepEqual([sum(daily, 'due'), sum(daily, 'credit'), [...b.values()].filter(s => s.due > 0).length], [27000, 2500, 3])
  const gross = ledger.entries.reduce((s, e) => s + Math.max(e.amount, 0), 0)
  const personal = ledger.entries.flatMap(split).reduce((s, p) => s + (p.name === OWNER ? p.amount : 0), 0)
  assert.deepEqual([gross, personal, personal + sum(b.values(), 'free')], [135000, 31000, 49000])
})

test('owner identities round-trip through quoted CSV, import previews and contact edits', () => {
  const initial = sample(), name = 'C, "C"'
  assert.throws(() => applyChange(initial, { kind: 'owner', name: 'Lex' }), /别名/)
  const ledger = applyChange(initial, { kind: 'owner', name })
  const book = readContacts(writeContacts(ledger))
  const raw = writeLedger(ledger.entries, name)
  assert.ok(raw.includes('"C, ""C"""'))
  const parsed = validateLedger({ ...book, entries: readLedger(raw, book.ownerName) })
  assert.deepEqual(parsed, ledger)
  assert.deepEqual(balances(parsed), balances(initial))
  const rows = previewCsv(raw, initial.entries, name)
  assert.deepEqual(rows.map(row => row.entry), initial.entries)
  assert.ok(rows.every(row => row.duplicate))
  assert.throws(() => applyChange(ledger, { kind: 'contact', contact: emptyContact(name) }), /重复/)
  assert.throws(() => applyChange(ledger, { kind: 'contact', contact: { ...emptyContact('new'), aliases: [name] } }), /重复/)
  assert.throws(() => readContacts(`${HEADER}\nowner,A,,,,,\nowner,B,,,,,`), /重复/)
  assert.throws(() => readLedger('2026-01-01,Meal,5,Me(free)', 'Me'), /本人/)
  assert.throws(() => readLedger('2026-01-01,Meal,-5,Me', 'Me'), /本人/)
  assert.throws(() => readLedger('2026-01-01,Meal,5,Me,本人', 'Me'), /重复|多次/)
})

test('unlisted participants keep their own shares, payments and identity until explicitly added', () => {
  const off = applyChange(blank(), { kind: 'autoAddContacts', enabled: false })
  const first = add(off, 99000, OWNER, 'A', 'B', 'C', 'D(free)', 'E(free)', 'Guest(free)', 'F(free)', 'G(free)', 'H(free)', 'I(free)', 'J(free)')
  assert.deepEqual(first.contacts, [])
  assert.equal(balances(first).get('Guest')!.free, 8250)
  assert.equal(balances(first).get('A')!.due, 8250)
  const on = applyChange(first, { kind: 'autoAddContacts', enabled: true })
  const later = applyChange(on, { kind: 'append', entries: [entry(-5000, 'A'), entry(300, 'A', 'New', 'Guest(free)')] })
  assert.deepEqual(later.contacts.map(c => c.name), ['New'])
  assert.equal(balances(later).get('A')!.due, 3350)
  assert.throws(() => applyChange(later, { kind: 'owner', name: 'guest' }), /重复/)
  assert.throws(() => applyChange(later, { kind: 'contact', original: 'New', contact: emptyContact('A') }), /合并/)
  assert.throws(() => applyChange(later, { kind: 'contact', contact: { ...emptyContact('Z'), aliases: ['A'] } }), /别名/)
  const saved = applyChange(later, { kind: 'contact', contact: emptyContact('A') })
  assert.deepEqual(saved.contacts.map(c => c.name), ['New', 'A'])
  assert.equal(balances(saved).get('A')!.due, 3350)
  assert.deepEqual(validateLedger({ ...readContacts(writeContacts(saved)), entries: readLedger(writeLedger(saved.entries)) }), saved)
  assert.throws(() => readContacts(`${HEADER}\nauto_add_contacts,false,,,,,\nauto_add_contacts,true,,,,,`), /重复/)
  assert.throws(() => readContacts(`${HEADER}\nauto_add_contacts,0,,,,,`), /true/)
})

test('ordered integer splits conserve every fen, including zero shares, owner absence and all-guest expenses', () => {
  const e = entry(10000, OWNER, 'A', 'B(free)'), reordered = entry(10000, 'B(free)', OWNER, 'A')
  assert.deepEqual(split(e).map(p => [p.name, p.amount]), [[OWNER, 3334], ['A', 3333], ['B', 3333]])
  assert.deepEqual(split(reordered), [{ name: 'B', free: true, amount: 3334 }, { name: OWNER, free: false, amount: 3333 }, { name: 'A', free: false, amount: 3333 }])
  assert.deepEqual(split(entry(1, 'A(free)', OWNER, 'B')).map(p => p.amount), [1, 0, 0])
  assert.throws(() => split(entry(100, 'A', ' A(free)')), /重复/)
  assert.throws(() => split(entry(10, '本人(free)')), /本人/)
  assert.throws(() => split(entry(10)), /人数/)
  assert.throws(() => emptyContact(' 本人 '), /保留/)
  const l = applyChange(blank(), { kind: 'append', entries: [entry(3, OWNER), entry(15, 'D'), entry(1, 'A(free)', 'B(free)', 'C(free)')] })
  const bs = balances(l)
  assert.deepEqual([sum(bs.values(), 'charged'), sum(bs.values(), 'free'), sum(bs.values(), 'count')], [15, 1, 4])
  assert.equal(bs.has(OWNER), false)
  assert.deepEqual([bs.get('C')!.count, bs.get('C')!.last, bs.get('C')!.due], [1, '2026-06-10', 0])
  const top = split(entry(Number.MAX_SAFE_INTEGER, 'A', 'B', 'C', 'D', 'E'))
  assert.equal(top.reduce((s, p) => s + BigInt(p.amount), 0n), BigInt(Number.MAX_SAFE_INTEGER))
  assert.equal(top[0].amount - top[4].amount, 1)
})

test('decimal money has exact signed boundaries and never rounds extra fractional digits', () => {
  for (const fen of [0, 1, -1, 10, -210, 10000, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) assert.equal(parseMoney(money(fen)), fen)
  assert.deepEqual([money(-1), money(Number.MAX_SAFE_INTEGER), money(10), parseMoney('+0007.1'), parseMoney('-0.00')], ['-0.01', '90071992547409.91', '0.10', 710, 0])
  for (const text of ['', ' 1', '1e2', '1.100', '1,000', '￥1', '.1', '1.', '--2', 'Infinity', '90071992547409.92', '-90071992547409.92']) {
    assert.throws(() => parseMoney(text), /金额/)
  }
  for (const n of [0.01, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => money(n), /金额/)
  const top = add(blank(), Number.MAX_SAFE_INTEGER, OWNER)
  assert.throws(() => add(top, 1, 'A'), /合计/)
  const paid = add(top, -Number.MAX_SAFE_INTEGER, 'B')
  assert.equal(balances(paid).get('B')!.credit, Number.MAX_SAFE_INTEGER)
  assert.throws(() => add(paid, -1, 'A'), /合计/)
  assert.throws(() => validateLedger({ ...blank(), entries: [entry(1, 'A'), entry(Number.MAX_SAFE_INTEGER, 'B')] }), /合计/)
  assert.throws(() => readLedger('2026-06-01,餐,90071992547409.91,A\n2026-06-01,茶,0.01,B'), /ledger\.csv 第 2 行.*合计/)
})

test('repayments and prepayment are per person, not attached to expenses or netted against someone else', () => {
  const original = applyChange(blank(), { kind: 'append', entries: [entry(10000, 'A'), entry(20000, 'A'), entry(-5000, 'B')] })
  const partial = add(original, -10000, 'A'), full = add(partial, -20000, 'A')
  assert.deepEqual([balances(partial).get('A')!.due, balances(full).get('A')!.due], [20000, 0])
  assert.deepEqual(full.entries.slice(0, 3), original.entries)
  assert.deepEqual(full.entries.slice(3).map(e => [e.amount, e.people[0].name]), [[-10000, 'A'], [-20000, 'A']])
  const over = add(original, -35000, 'A'), used = add(over, 7000, 'A')
  assert.deepEqual([balances(over).get('A')!.settled, balances(over).get('A')!.credit, balances(used).get('A')!.due], [30000, 5000, 2000])
  assert.deepEqual([sum(balances(used).values(), 'due'), sum(balances(used).values(), 'credit'), used.entries.length], [2000, 5000, 5])
  const separate = balances({ ...blank(), entries: [entry(10000, 'A'), entry(-5000, 'B')] })
  assert.deepEqual([sum(separate.values(), 'due'), sum(separate.values(), 'credit')], [10000, 5000])
})

test('CSV round trips preserve Unicode, formula-like raw values, multiline text, quotes and ordered roles', () => {
  const raw = '\ufeff\r\n2024-02-29," =SUM(\"\"x,y\"\")\r\n第二行 ",+0001.2," A, Jr. (free) ",本人, 甲  乙 ,,\r\n2026-01-02,"a\rb",-0.01,"A, Jr."\n'
  const e = readLedger(raw)
  assert.equal(e[0].description, ' =SUM("x,y")\r\n第二行 ')
  assert.deepEqual(e[0].people, [{ name: 'A, Jr.', free: true }, { name: OWNER, free: false }, { name: '甲  乙', free: false }])
  assert.deepEqual(readLedger(writeLedger(e)), e)
  const book = sample()
  const restored = validateLedger({ entries: readLedger('\ufeff' + writeLedger(book.entries)), ...readContacts('\ufeff' + writeContacts(book)) })
  assert.deepEqual(restored, book)
  assert.deepEqual(validateLedger({ ...blank(), entries: e }).contacts.map(c => c.name), ['A, Jr.', '甲  乙'])
  assert.deepEqual(readLedger('\ufeff\n\r\n'), [])
})

test('external loading and preview reject each invalid financial record under the same rules', () => {
  const invalid = [
    '2026-06-01,餐,0,A', '2026-02-29,餐,1,A', '1900-02-29,餐,1,A', '2026-04-31,餐,1,A', '2026-00-03,餐,1,A',
    '2026-01-20T00:00Z,餐,1,A', '2026-01-01,  ,1,A', '2026-01-01,餐,1,A, A(free)',
    '2026-01-01,餐,1,A, ,B', '2026-01-01,餐,2,本人(free)', '2026-01-01,餐,1,A(free)(free)',
    '2026-01-01,餐,-1,A,B', '2026-01-01,餐,-1,本人', '2026-01-01,餐,-1,A(free)',
    '2026-01-01,餐,1,,', '2026-01-01,餐', 'date,description,amount,participant',
  ]
  const preview = previewCsv(invalid.join('\r\n'), [])
  assert.equal(preview.length, invalid.length)
  for (const [i, raw] of invalid.entries()) {
    const row = preview[i]
    assert.equal(row.raw, raw); assert.equal(row.line, i + 1); assert.equal(row.entry, undefined)
    assert.match(row.error!, new RegExp(`ledger\\.csv 第 ${i + 1} 行`))
    assert.throws(() => readLedger(raw), /ledger\.csv 第 1 行/)
  }
  assert.equal(readLedger('2000-02-29,餐,1,A')[0].date, '2000-02-29')
})

test('syntax failures keep editable record text and the physical locations of neighboring multiline records', () => {
  const good = '2026-01-02,"two\r\nlines",1,A', bad = '2026-01-03,bro"ken,1,A', tail = '2026-01-04,"unterminated\nremainder'
  const rows = previewCsv(`\ufeff\r\n${good}\r\n${bad}\r\n${good}\n${tail}`, [])
  assert.deepEqual(rows.map(r => [r.line, r.raw]), [[2, good], [4, bad], [5, good], [7, tail]])
  assert.equal(rows[0].entry!.description, 'two\r\nlines')
  assert.match(rows[1].error!, /第 4 行.*引号/)
  assert.match(rows[2].duplicate!, /第 2 行/)
  assert.match(rows[3].error!, /第 7 行.*引号/)
  assert.throws(() => readLedger(`${good}\r\n${bad}`), /ledger\.csv 第 3 行/)
})

test('the address book resolves forward references and rejects wrong columns, duplicate pairs, ranks and invalid metadata', () => {
  const csv = [HEADER, 'alias,A,, 相同 ,,,', 'alias,B,,相同,,,', 'contact,A,Group,,7,true,false', 'contact,B,,,12,false,true', 'group, Group ,,,,,', 'group,Empty,,,,,'].join('\r\n')
  const book = readContacts(csv)
  assert.deepEqual(book.groups, ['Group', 'Empty'])
  assert.deepEqual(book.contacts.map(c => [c.name, c.aliases, c.pin]), [['A', ['相同'], 7], ['B', ['相同'], 12]])
  assert.throws(() => validateLedger({ ...book, entries: [] }), /contacts\.csv 第 4 行 long_term_debt/)
  assert.deepEqual(readContacts(HEADER), { contacts: [], groups: [] })
  for (const line of [
    'group,Friends,,,,', 'group,Friends,,,,,extra', 'group, ,,,,,', 'alias,Missing,,A,,,',
    'contact,A,Missing,,,false,false', 'contact,A,,,0,false,false', 'contact,A,,,1.5,false,false', 'contact,A,,,9007199254740992,false,false',
    'contact,A,,,1,TRUE,false', 'contact,A,,,,false,', 'contact,A,,,,false,false,', 'contact,A,,alias,,false,false',
    'contact,本人,,,,false,false', 'contact,A(free),,,,false,false', 'other,A,,,,,', 'alias,A,wrong,X,,,',
    'group,F,,,,,\ngroup, F ,,,,,', 'contact,A,,,,false,false\ncontact, A ,,,,false,false',
    'contact,A,,,1,false,false\ncontact,B,,,1,false,false', 'contact,A,,,,false,false\nalias,A,,X,,,\nalias,A,, X ,,,',
  ]) assert.throws(() => readContacts(`${HEADER}\n${line}`), /contacts\.csv 第 \d+ 行/)
  assert.throws(() => readContacts(''), /表头/)
  assert.throws(() => readContacts(HEADER.replace('alias', 'aliases')), /表头/)
})

test('canonical keys beat aliases, ambiguous aliases are not auto-merged, and ledger-only names are discovered once', () => {
  const a = { ...emptyContact('A'), aliases: ['Shared', 'Other'] }, b = { ...emptyContact('B'), aliases: ['Shared', 'A'] }
  const book: Ledger = { groups: [], contacts: [a, b], entries: [] }
  const l = applyChange(book, { kind: 'append', entries: [entry(100, ' A ', 'a', 'N(free)'), entry(-100, ' N '), entry(2, OWNER)] })
  assert.deepEqual(l.contacts.map(c => c.name), ['A', 'B', 'a', 'N'])
  assert.deepEqual(contact(l, 'N'), { name: 'N', group: '', aliases: [], pin: null, longTerm: false, archived: false })
  assert.deepEqual(l.entries[0].people.map(p => p.name), ['A', 'a', 'N'])
  assert.throws(() => add(l, 1, 'Shared'), /别名/)
  assert.throws(() => validateLedger({ ...book, entries: readLedger('2026-04-01,饭,1,Other') }), /ledger\.csv 第 1 行.*别名/)
  assert.equal(balances(l).get('A')!.charged, 34)
  assert.deepEqual(book.contacts.map(c => c.name), ['A', 'B'])
})

test('long-term flags clear on final net debt without resurrection; restoration validates rather than clearing', () => {
  const initial = sample(), partial = add(initial, -6000, 'Casey')
  assert.equal(contact(partial, 'Casey').longTerm, true)
  for (const amount of [10000, 10100]) {
    const paid = add(partial, -amount, 'Casey')
    assert.deepEqual([contact(paid, 'Casey').longTerm, balances(paid).get('Casey')!.credit], [false, amount - 10000])
    assert.equal(contact(add(paid, 8000, 'Casey'), 'Casey').longTerm, false)
    assert.equal(contact(applyChange(paid, { kind: 'delete', index: paid.entries.length - 1 }), 'Casey').longTerm, false)
    assert.throws(() => applyChange(paid, { kind: 'contact', original: 'Casey', contact: { ...contact(paid, 'Casey'), longTerm: true } }), /长期账目/)
  }
  const batch = applyChange(initial, { kind: 'append', entries: [entry(-16000, 'Casey'), entry(10, 'Casey')] })
  assert.equal(contact(batch, 'Casey').longTerm, true)
  const settled = applyChange(initial, { kind: 'append', entries: [entry(-6000, 'Alex'), entry(-16000, 'Casey')] })
  const all = balances(settled)
  assert.deepEqual([sum(all.values(), 'due'), sum(all.values(), 'received'), sum(all.values(), 'credit')], [21000, 67500, 2500])
  assert.equal(contact(settled, 'Casey').longTerm, false)
  const restored = validateLedger({ entries: readLedger(history), ...readContacts(address) })
  assert.equal(contact(restored, 'Casey').longTerm, true)
  assert.equal(sum(balances(restored).values(), 'due'), 43000)
  const borrowed = add(blank(), 10, 'X')
  const flagged = applyChange(borrowed, { kind: 'contact', original: 'X', contact: { ...contact(borrowed, 'X'), longTerm: true } })
  assert.equal(contact(applyChange(flagged, { kind: 'entry', index: 0, entry: entry(10, 'X(free)') }), 'X').longTerm, false)
  assert.equal(contact(applyChange(flagged, { kind: 'delete', index: 0 }), 'X').longTerm, false)
  assert.equal(contact(initial, 'Casey').longTerm, true)
})

test('renaming touches every role and receipt at the same position; metadata changes preserve history', () => {
  const initial = sample(), a = contact(initial, 'Alex')
  const renamed = applyChange(initial, { kind: 'contact', original: ' Alex ', contact: { ...a, name: ' Alex-Work ', archived: true } })
  assert.deepEqual(renamed.entries, initial.entries.map(e => ({ ...e, people: e.people.map(p => ({ ...p, name: p.name === 'Alex' ? 'Alex-Work' : p.name })) })))
  assert.deepEqual(balances(renamed).get('Alex-Work'), balances(initial).get('Alex'))
  assert.deepEqual(contact(renamed, 'Alex-Work').aliases, ['Lex', 'A, Jr.'])
  assert.deepEqual(readContacts(writeContacts(renamed)).contacts, renamed.contacts)
  assert.throws(() => applyChange(renamed, { kind: 'removeContact', name: 'Alex-Work' }), /历史/)
  assert.throws(() => applyChange(initial, { kind: 'contact', original: 'Alex', contact: { ...a, name: 'Blair' } }), /已存在/)
  const archive = applyChange(initial, { kind: 'contact', original: 'Alex', contact: { ...a, archived: true } })
  assert.strictEqual(archive.entries, initial.entries)
  assert.deepEqual(balances(archive), balances(initial))
  assert.equal(contact(add(archive, -1, 'Alex'), 'Alex').archived, true)
  const restored = applyChange(archive, { kind: 'contact', original: 'Alex', contact: a })
  assert.equal(contact(restored, 'Alex').archived, false)
  assert.equal(applyChange(restored, { kind: 'removeContact', name: 'Erin' }).contacts.some(c => c.name === 'Erin'), false)
})

test('group moves, renames and removals do not alter independent pin ranks or financial order', () => {
  const initial = sample()
  const grouped = applyChange(initial, { kind: 'groups', names: ['Family', 'Travel', ' Office ', 'New'], rename: { from: 'Colleagues', to: 'Office' } })
  assert.deepEqual(grouped.groups, ['Family', 'Travel', 'Office', 'New'])
  assert.deepEqual(grouped.contacts.map(c => [c.name, c.group, c.pin]), [['Alex', '', 2], ['Blair', 'Office', 1], ['Casey', '', null], ['Drew', '', null], ['Erin', 'Travel', null]])
  const pinned = applyChange(grouped, { kind: 'pins', names: ['Casey', ' Blair '] })
  assert.deepEqual(pinned.contacts.map(c => c.pin), [null, 2, 1, null, null])
  assert.strictEqual(pinned.entries, initial.entries)
  assert.deepEqual(pinned.groups, grouped.groups)
  assert.equal(contact(pinned, 'Casey').longTerm, true)
  for (const change of [
    { kind: 'groups', names: ['Friends', ' Friends '] }, { kind: 'groups', names: [''] },
    { kind: 'groups', names: ['Friends'], rename: { from: 'Travel', to: 'Friends' } },
    { kind: 'groups', names: ['A', 'Travel'], rename: { from: 'Travel', to: 'A' } },
    { kind: 'groups', names: ['A'], rename: { from: 'Missing', to: 'A' } },
    { kind: 'groups', names: ['A'], rename: { from: 'Travel', to: 'B' } },
    { kind: 'pins', names: ['Alex', ' Alex '] }, { kind: 'pins', names: ['Lex'] },
  ] satisfies Change[]) assert.throws(() => applyChange(initial, change))
})

test('edits and deletions identify one source record, preserve other identical rows, and recalculate activity', () => {
  const initial = applyChange(blank(), { kind: 'append', entries: [entry(10, 'A'), entry(-1, 'A'), entry(10, 'A')] })
  const adjusted = applyChange(initial, { kind: 'entry', index: 0, entry: { ...entry(20, 'B'), date: '2026-06-01' } })
  assert.deepEqual(adjusted.entries.map(e => [e.date, e.amount, e.people[0].name]), [['2026-06-01', 20, 'B'], ['2026-06-10', -1, 'A'], ['2026-06-10', 10, 'A']])
  const after = applyChange(adjusted, { kind: 'delete', index: 2 }), bs = balances(after)
  assert.deepEqual([bs.get('A')!.credit, bs.get('A')!.count, bs.get('A')!.last, bs.get('B')!.last], [1, 0, '2026-06-10', '2026-06-01'])
  assert.equal(balances(initial).get('A')!.due, 19)
  const blair = applyChange(sample(), { kind: 'delete', index: 5 })
  assert.equal(balances(blair).get('Blair')!.due, 31000)
})

test('malformed JSON mutations fail closed without partially changing the source snapshot', () => {
  const l = sample(), copy = structuredClone(l), e = entry(1, 'A'), a = emptyContact('A')
  for (const change of [
    null, [], {}, 'entry', { kind: 'constructor' }, { kind: 'replace', entries: [] }, { kind: 'delete', index: 0, unused: true },
    ...[null, '0', -1, 0.1, l.entries.length].map(index => ({ kind: 'entry', index, entry: e })),
    { kind: 'delete' }, { kind: 'entry', entry: null }, { kind: 'entry', entry: { ...e, date: null } },
    { kind: 'entry', entry: { ...e, amount: '1' } }, { kind: 'entry', entry: { ...e, amount: 0.1 } }, { kind: 'entry', entry: { ...e, amount: 0 } },
    { kind: 'entry', entry: { ...e, status: 'paid' } }, { kind: 'entry', entry: { ...e, people: [] } },
    { kind: 'entry', entry: { ...e, people: [null] } }, { kind: 'entry', entry: { ...e, people: [{ name: 'A', free: 'false' }] } },
    { kind: 'entry', entry: { ...e, people: [{ name: 'A', free: false, amount: 9 }] } },
    { kind: 'contact', contact: { name: 'A' } }, { kind: 'contact', original: null, contact: a }, { kind: 'contact', original: '', contact: a },
    { kind: 'contact', original: 'Missing', contact: a }, { kind: 'contact', contact: { ...a, aliases: 'X' } },
    { kind: 'contact', contact: { ...a, aliases: ['X', ' X '] } }, { kind: 'contact', contact: { ...a, aliases: [' '] } },
    { kind: 'contact', contact: { ...a, group: 'Missing' } }, { kind: 'contact', contact: { ...a, pin: 1 } },
    { kind: 'contact', contact: { ...a, pin: 1.5 } }, { kind: 'contact', contact: { ...a, archived: 0 } },
    { kind: 'contact', contact: { ...a, longTerm: true } }, { kind: 'removeContact', name: 'Unknown' },
    { kind: 'groups', names: null }, { kind: 'groups', names: [], rename: null }, { kind: 'groups', names: [], rename: {} },
    { kind: 'pins', names: 'Alex' }, { kind: 'append', entries: [] }, { kind: 'append', entries: [e, { ...e, amount: 0 }] },
  ]) assert.throws(() => applyChange(l, change as Change), Error)
  assert.deepEqual(l, copy)
  const unusual = add(blank(), 10, '__proto__', 'constructor')
  assert.equal(balances(unusual).get('__proto__')!.due, 5)
})

test('import warnings use ordered canonical values and are recomputable after explicit identity mapping', () => {
  const original = '2026-01-01,饭,1.00,Alex,Bo(free)', alias = '2026-01-01,饭,1,Lex,Bo(free)'
  const existing = readLedger(original), source = [original, '2026-01-01,"饭",+001.0, Alex , Bo(free) ', alias,
    '2026-01-01,饭,1,Bo(free),Alex', '2026-01-01,饭,1,Alex(free),Bo', '2026-01-01,饭,-1,New', '2026-01-01,饭,0,Bo'].join('\n')
  const rows = previewCsv(source, existing)
  assert.deepEqual(rows.map(r => [!!r.entry, !!r.duplicate, !!r.error]), [[true, true, false], [true, true, false], [true, false, false], [true, false, false], [true, false, false], [true, false, false], [false, false, true]])
  assert.match(rows[1].duplicate!, /本批第 1 行/)
  assert.equal(rows[2].entry!.people[0].name, 'Lex')
  const mapped: Entry = { ...rows[2].entry!, people: [{ name: 'Alex', free: false }, rows[2].entry!.people[1]] }
  assert.match(previewCsv(writeLedger([mapped]), existing)[0].duplicate!, /已有账目/)
  const kept = applyChange(blank(), { kind: 'append', entries: [rows[0].entry!, rows[1].entry!, rows[5].entry!] })
  assert.deepEqual(kept.entries.slice(0, 2), [existing[0], existing[0]])
  assert.deepEqual(kept.contacts.map(c => c.name), ['Alex', 'Bo', 'New'])
  assert.throws(() => applyChange(kept, { kind: 'entry', entry: { ...mapped, people: [{ name: 'Alex', free: false }, { name: ' Alex ', free: true }] } }), /重复/)
})

test('oversized imports and individual fields are rejected without discarding adjacent draft records', () => {
  assert.throws(() => previewCsv('a'.repeat(5 * 1024 * 1024 + 1), []), /5 MiB/)
  const rows = previewCsv(`2026-06-01,${'界'.repeat(33_000)},1,A\n2026-06-01,饭,1,A`, [])
  assert.match(rows[0].error!, /第 1 行.*字段过长/)
  assert.equal(rows[1].entry!.amount, 100)
})
