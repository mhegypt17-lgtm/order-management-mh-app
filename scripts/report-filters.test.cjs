const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const ts = require('typescript')

function load(file, mocks) {
  const filename = path.join(__dirname, '..', ...file.split('/'))
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module, exports: module.exports, Date, Intl, Set, Number, String, Math, Array,
    require(name) {
      if (!(name in mocks)) throw new Error(`Unexpected dependency: ${name}`)
      return mocks[name]
    },
  }, { filename })
  return module.exports
}
const cairo = load('src/lib/cairoTime.ts', {})
const range = load('src/lib/targetedRange.ts', { '@/lib/cairoTime': cairo })
const filters = load('src/lib/listFilters.ts', { '@/lib/cairoTime': cairo })
const plain = (v) => JSON.parse(JSON.stringify(v))
const fallback = { from: '2026-12-01', to: '2026-12-31' }

test('Targeted range: whole month, month so far, multi-month and mid-month labels and goal months', () => {
  assert.deepEqual(plain(range.resolveTargetedRange('2026-10-01', '2026-10-31', fallback)), { from: '2026-10-01', to: '2026-10-31', label: '10/2026', goalMonths: 1 })
  assert.deepEqual(plain(range.resolveTargetedRange('2026-12-01', '2026-12-19', fallback)), { from: '2026-12-01', to: '2026-12-19', label: '12/2026', goalMonths: 1 })
  assert.deepEqual(plain(range.resolveTargetedRange('2026-10-01', '2026-12-19', fallback)), { from: '2026-10-01', to: '2026-12-19', label: '2026-10-01 → 2026-12-19', goalMonths: 3 })
  assert.deepEqual(plain(range.resolveTargetedRange('2026-10-10', '2026-10-31', fallback)), { from: '2026-10-10', to: '2026-10-31', label: '2026-10-10 → 2026-10-31', goalMonths: 0 })
})

test('Targeted range: missing, invalid or reversed dates are handled; a huge window is cut', () => {
  assert.deepEqual(plain(range.resolveTargetedRange(null, undefined, fallback)).from, '2026-12-01')
  assert.equal(range.resolveTargetedRange('nope', '2026-02-31', fallback).to, '2026-12-31')
  const swapped = range.resolveTargetedRange('2026-10-31', '2026-10-01', fallback)
  assert.equal(swapped.from, '2026-10-01')
  assert.equal(swapped.to, '2026-10-31')
  const cut = range.resolveTargetedRange('2015-01-01', '2026-12-19', fallback)
  assert.equal(cut.to, '2026-12-19')
  assert.ok(cut.from > '2025-01-01', cut.from)
})

test('listFilters: distinct sorted names, blanks dropped', () => {
  assert.deepEqual(plain(filters.distinctSorted(['b', ' a ', '', null, 'b', undefined])), ['a', 'b'])
})

test('listFilters: plain dates pass through, timestamps become their Cairo day', () => {
  assert.equal(filters.cairoDay('2026-10-05'), '2026-10-05')
  assert.equal(filters.cairoDay('2026-12-05T22:30:00.000Z'), '2026-12-06', '00:30 Cairo is already the next day')
  assert.equal(filters.cairoDay('2026-12-05T21:30:00.000Z'), '2026-12-05')
  assert.equal(filters.cairoDay(''), '')
  assert.equal(filters.cairoDay('garbage'), '')
  assert.equal(filters.cairoDay(null), '')
})

test('listFilters: inclusive range, open ends, and rows without a date fail only an active filter', () => {
  assert.equal(filters.inDateRange('2026-10-05', '', ''), true)
  assert.equal(filters.inDateRange('', '', ''), true)
  assert.equal(filters.inDateRange('', '2026-10-01', ''), false)
  assert.equal(filters.inDateRange('2026-10-01', '2026-10-01', '2026-10-31'), true)
  assert.equal(filters.inDateRange('2026-10-31', '2026-10-01', '2026-10-31'), true)
  assert.equal(filters.inDateRange('2026-11-01', '2026-10-01', '2026-10-31'), false)
  assert.equal(filters.inDateRange('2026-09-30', '2026-10-01', ''), false)
  assert.equal(filters.inDateRange('2026-12-31', '', '2026-12-31'), true)
})
