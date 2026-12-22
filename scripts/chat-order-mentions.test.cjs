const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const ts = require('typescript')

const ROOT = process.env.TEST_ROOT || path.join(__dirname, '..')
function load(file, mocks, jsx = false) {
  const filename = path.join(ROOT, ...file.split('/'))
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, ...(jsx ? { jsx: ts.JsxEmit.ReactJSX } : {}) },
  }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module, exports: module.exports, URL, Promise, Object, Array, JSON, Math, Number, String, Map, Set, Date, Error, RegExp, isFinite,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail } },
    setTimeout: (fn) => { fn(); return 0 }, window: mocks.window, document: mocks.document,
    fetch: (...a) => mocks.fetch(...a),
    console: { ...console, error() {}, warn() {} },
    require(name) {
      const table = mocks.modules || mocks
      if (!(name in table)) throw new Error(`Unexpected dependency: ${name}`)
      return table[name]
    },
  }, { filename })
  return module.exports
}
const plain = (v) => JSON.parse(JSON.stringify(v))
const chat = load('src/lib/chatOrders.ts', {})
const cairo = load('src/lib/cairoTime.ts', {})

// ───────────────────────── tokens ─────────────────────────
const ref = { id: 'ord_1794563561940_i5up31mxj', no: '121226online1', name: 'عماد كار' }

test('Token round-trip: the chip carries only the order number and customer name', () => {
  const token = chat.orderToken(ref)
  assert.equal(token, '[[order:ord_1794563561940_i5up31mxj|121226online1|عماد كار]]')
  const parts = plain(chat.parseChatText(`هل وصل ${token} ؟`))
  assert.deepEqual(parts, [
    { type: 'text', value: 'هل وصل ' },
    { type: 'order', id: ref.id, no: '121226online1', name: 'عماد كار' },
    { type: 'text', value: ' ؟' },
  ])
  assert.equal(chat.orderLabel(parts[1]), 'عماد كار: 121226online1')
})

test('Names with brackets or pipes cannot break the token; odd ids and plain text are left alone', () => {
  const token = chat.orderToken({ id: 'o1', no: 'x1', name: 'A|B ]] [[C' })
  const parts = chat.parseChatText(token)
  assert.equal(parts.length, 1)
  assert.equal(parts[0].type, 'order')
  assert.ok(!/[|\[\]]/.test(parts[0].name))
  assert.deepEqual(plain(chat.parseChatText('[[order:bad id!|x|y]]')), [{ type: 'text', value: '[[order:bad id!|x|y]]' }])
  assert.deepEqual(plain(chat.parseChatText('just text #123')), [{ type: 'text', value: 'just text #123' }])
})

test('toPlainText: readable wording for toasts and reply quotes', () => {
  assert.equal(chat.toPlainText(`شوف ${chat.orderToken(ref)} لو سمحت`), 'شوف 📦 عماد كار: 121226online1 لو سمحت')
})

test('encodeMentions: only picked orders become tokens; an exact order number only (no prefix clash)', () => {
  const other = { id: 'o2', no: '121226online10', name: 'Other' }
  const out = chat.encodeMentions('#121226online1 و #121226online10 و #999 يدوي', [ref, other])
  assert.ok(out.includes(chat.orderToken(ref)))
  assert.ok(out.includes(chat.orderToken(other)))
  assert.ok(out.includes('#999 يدوي'), 'a hand-typed # stays plain text')
  assert.equal((out.match(/\[\[order:/g) || []).length, 2)
})

test('activeMention: "#" at the start or after a space, with the typed query; not inside a word', () => {
  assert.deepEqual(plain(chat.activeMention('#', 1)), { start: 0, query: '' })
  assert.deepEqual(plain(chat.activeMention('شوف #عماد', 9)), { start: 4, query: 'عماد' })
  assert.deepEqual(plain(chat.activeMention('شوف #عماد كا', 12)), { start: 4, query: 'عماد كا' })
  assert.equal(chat.activeMention('abc#123', 7), null)
  assert.deepEqual(plain(chat.activeMention('#123 done', 9)), { start: 0, query: '123 done' }, 'spaces stay in the query (names have spaces)')
  assert.equal(chat.activeMention('#123 done', 9, ['123']), null, 'but a picked order number followed by a space is finished')
})

test('filterOrders: by order number or name, Arabic digits accepted, capped', () => {
  const list = [
    { no: '121226online1', name: 'عماد كار' }, { no: '121226app2', name: 'Mona' }, { no: '111226b2b1', name: 'Ali' },
  ]
  assert.deepEqual(chat.filterOrders(list, 'mona').map((o) => o.no), ['121226app2'])
  assert.deepEqual(chat.filterOrders(list, 'عماد').map((o) => o.no), ['121226online1'])
  assert.deepEqual(chat.filterOrders(list, '١٢١٢٢٦').map((o) => o.no), ['121226online1', '121226app2'])
  assert.equal(chat.filterOrders(list, '', 2).length, 2)
})

test('orderHref: branch has its own order screen, CS and admin use the order page', () => {
  assert.equal(chat.orderHref('branch', 'o 1'), '/branch/o%201')
  assert.equal(chat.orderHref('cs', 'o1'), '/orders/o1')
  assert.equal(chat.orderHref('admin', 'o1'), '/orders/o1')
})

// ───────────────────────── picker endpoint ─────────────────────────
function ordersRoute(orders, customers) {
  const calls = []
  const db = {
    from(table) {
      const q = {}
      const f = []
      let lim = null
      for (const m of ['select', 'order']) q[m] = (c) => { if (m === 'select') calls.push({ table, cols: c }); return q }
      q.gte = (c, v) => { f.push((r) => r[c] >= v); return q }
      q.in = (c, v) => { f.push((r) => v.includes(r[c])); return q }
      q.limit = (n) => { lim = n; return q }
      q.then = (res, rej) => {
        let rows = (table === 'orders' ? orders : customers).filter((r) => f.every((x) => x(r)))
        if (lim) rows = rows.slice(0, lim)
        return Promise.resolve({ data: rows, error: null }).then(res, rej)
      }
      return q
    },
  }
  const fetchRowsIn = async (table, column, values, cols) => {
    calls.push({ table, cols })
    return customers.filter((c) => values.includes(c[column]))
  }
  const route = load('src/app/api/chat/orders/route.ts', {
    'next/server': { NextResponse: { json: (b, o = {}) => ({ body: b, status: o.status || 200 }) } },
    '@/lib/supabase': { supabase: db },
    '@/lib/cairoTime': cairo,
    '@/lib/omsData': { fetchRowsIn },
  })
  return { route, calls }
}
const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString()

test('Picker endpoint: only today/yesterday (Cairo), with customer names, narrow columns', async () => {
  const today = cairo.cairoDateString()
  const yesterdayStart = new Date(`${cairo.addDays(today, -1)}T00:00:00+03:00`).getTime()
  const olderThanYesterday = new Date(yesterdayStart - 2 * 3_600_000).toISOString()
  const orders = [
    { id: 'o1', appOrderNo: 'A1', customerId: 'c1', createdAt: hoursAgo(1) },
    { id: 'o2', appOrderNo: 'A2', customerId: 'c2', createdAt: new Date(yesterdayStart + 3_600_000).toISOString() },
    { id: 'o3', appOrderNo: 'OLD', customerId: 'c1', createdAt: olderThanYesterday },
    { id: 'o4', appOrderNo: 'NOCUST', customerId: null, createdAt: hoursAgo(2) },
  ]
  const customers = [{ id: 'c1', customerName: 'عماد كار' }, { id: 'c2', customerName: 'Mona' }]
  const { route, calls } = ordersRoute(orders, customers)
  const res = await route.GET()
  assert.equal(res.status, 200)
  const byNo = Object.fromEntries(res.body.orders.map((o) => [o.no, o.name]))
  assert.equal(byNo.A1, 'عماد كار')
  assert.equal(byNo.A2, 'Mona')
  assert.equal(byNo.NOCUST, '')
  assert.ok(!('OLD' in byNo), 'two days ago is not offered')
  assert.deepEqual(plain(Object.keys(res.body.orders[0]).sort()), ['id', 'name', 'no'])
  assert.ok(calls.some((c) => c.table === 'orders' && c.cols === 'id,appOrderNo,customerId,createdAt'))
  assert.ok(calls.some((c) => c.table === 'customers' && c.cols === 'id,customerName'))
})

// ───────────────────────── chat POST: reply quote ─────────────────────────
test('Reply quote of a message with an order mention is plain text and never cuts a token', async () => {
  const stored = []
  const parent = { id: 'p1', author: 'Amal', text: `${'x'.repeat(60)} ${chat.orderToken(ref)} tail` }
  const db = {
    from() {
      const q = {
        select() { return q }, eq() { return q },
        maybeSingle: async () => ({ data: parent }),
        insert: async (row) => { stored.push(row); return { error: null } },
      }
      return q
    },
  }
  const route = load('src/app/api/chat/route.ts', {
    'next/server': { NextResponse: { json: (b, o = {}) => ({ body: b, status: o.status || 200 }) } },
    '@/lib/supabase': { supabase: db },
    '@/lib/chatOrders': chat,
  })
  const res = await route.POST({ json: async () => ({ role: 'cs', author: 'Mai', text: 'ok', replyToId: 'p1' }) })
  assert.equal(res.status, 200)
  assert.ok(!stored[0].replyToText.includes('[['))
  assert.ok(stored[0].replyToText.includes('عماد كار: 121226online1') || stored[0].replyToText.endsWith('…'))
})

test('A message with an order token is stored as sent', async () => {
  const stored = []
  const db = { from: () => ({ insert: async (row) => { stored.push(row); return { error: null } } }) }
  const route = load('src/app/api/chat/route.ts', {
    'next/server': { NextResponse: { json: (b, o = {}) => ({ body: b, status: o.status || 200 }) } },
    '@/lib/supabase': { supabase: db },
    '@/lib/chatOrders': chat,
  })
  const text = `check ${chat.orderToken(ref)} @branch`
  await route.POST({ json: async () => ({ role: 'cs', author: 'Mai', text }) })
  assert.equal(stored[0].text, text)
  assert.deepEqual(plain(stored[0].mentions), ['branch'])
})

// ───────────────────────── chat panel (tiny hooks runtime) ─────────────────────────
function mountChat({ role = 'cs', messages = [], reactionDb = {} } = {}) {
  const hooks = []
  let cursor = 0
  let dirty = false
  let effects = []
  let pending = 0
  const fetches = []
  const posted = []
  const listeners = {}
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  const react = {
    useState(init) {
      const i = cursor++
      if (!(i in hooks)) hooks[i] = typeof init === 'function' ? init() : init
      return [hooks[i], (v) => { const next = typeof v === 'function' ? v(hooks[i]) : v; if (!Object.is(next, hooks[i])) { hooks[i] = next; dirty = true } }]
    },
    useRef(init) { const i = cursor++; if (!(i in hooks)) hooks[i] = { current: init }; return hooks[i] },
    useMemo(fn, deps) { const i = cursor++; if (hooks[i] && sameDeps(hooks[i].deps, deps)) return hooks[i].value; hooks[i] = { deps, value: fn() }; return hooks[i].value },
    useCallback(fn, deps) { const i = cursor++; if (hooks[i] && sameDeps(hooks[i].deps, deps)) return hooks[i].fn; hooks[i] = { deps, fn }; return fn },
    useEffect(fn, deps) { const i = cursor++; if (hooks[i] && sameDeps(hooks[i].deps, deps)) return; hooks[i] = { deps }; effects.push(fn) },
  }
  const jsx = (type, props) => ({ type, props })
  const respond = (status, body) => ({ ok: status < 400, status, json: async () => structuredClone(body) })
  const fetchMock = async (url, init = {}) => {
    pending++
    await new Promise((r) => setImmediate(r))
    pending--
    fetches.push(url)
    if (url === '/api/chat/orders') return respond(200, { orders: [ref, { id: 'o9', no: '121226app2', name: 'Mona' }] })
    if (url.startsWith('/api/chat') && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posted.push(body)
      return respond(200, { message: { id: 'm1', role, author: 'Mai', text: body.text, createdAt: new Date().toISOString() } })
    }
    if (url.startsWith('/api/chat')) return respond(200, { messages })
    return respond(404, {})
  }
  const win = {
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener: (n, fn) => { listeners[n] = fn }, removeEventListener() {},
    setTimeout: (fn) => { fn(); return 0 },
  }
  const supabase = { channel: () => ({ on() { return this }, subscribe() { return this } }), removeChannel() {}, ...reactionDb }
  const toast = Object.assign(() => {}, { error() {}, success() {} })
  const reactions = load('src/hooks/useChatReactions.ts', {
    react, '@/lib/supabase': { supabase }, 'react-hot-toast': { default: toast },
  })
  const Chat = load('src/components/ChatButton.tsx', {
    fetch: fetchMock,
    window: win,
    document: { addEventListener() {}, removeEventListener() {} },
    modules: {
      react,
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
      'next/link': { __esModule: true, default: function Link() { return null } },
      'react-hot-toast': Object.assign(() => {}, { error() {}, success() {} }),
      '@/lib/auth': {},
      '@/lib/supabase': { supabase },
      '@/hooks/useChatReactions': reactions,
      '@/hooks/useVisibilityPoll': { useVisibilityPoll() {} },
      '@/lib/chatOrders': chat,
    },
  }, true).default
  let tree
  const render = () => { cursor = 0; effects = []; tree = Chat({ user: { id: 'u1', name: 'Mai', role } }); for (const e of effects) e() }
  const settle = async () => {
    for (let n = 0; n < 40; n++) {
      dirty = false
      render()
      await new Promise((r) => setImmediate(r))
      if (!dirty && pending === 0) return
    }
    throw new Error('did not settle')
  }
  const all = (n, pred) => (Array.isArray(n) ? n.flatMap((x) => all(x, pred)) : !n || typeof n !== 'object' ? [] : [...(pred(n) ? [n] : []), ...all(n.props && n.props.children, pred)])
  const text = (n) => (Array.isArray(n) ? n.map(text).join('') : !n || typeof n === 'boolean' ? '' : typeof n === 'object' ? text(n.props && n.props.children) : String(n))
  const textarea = () => all(tree, (n) => n.type === 'textarea')[0]
  const options = () => all(tree, (n) => n.type === 'button' && n.props.role === 'option')
  const type = async (value) => {
    textarea().props.onChange({ target: { value, selectionStart: value.length } })
    await settle()
  }
  const key = async (k) => {
    let prevented = false
    textarea().props.onKeyDown({ key: k, shiftKey: false, keyCode: 0, nativeEvent: { isComposing: false }, preventDefault() { prevented = true } })
    await settle()
    return prevented
  }
  const openPanel = async () => {
    await settle()
    all(tree, (n) => n.type === 'button' && n.props['aria-label'] === 'المحادثة')[0].props.onClick()
    await settle()
  }
  return { settle, openPanel, type, key, textarea, options, fetches, posted, listeners, text, all, get tree() { return tree } }
}

test('Chat reactions: names on hover/tap, grouped counts, change/remove, and stale events ignored', async () => {
  const other = { name: 'Rana', emoji: '👍' }
  const votes = { u2: other }
  let revision = 1
  let listener
  let reads = 0
  const row = () => ({ message_id: 'm1', revision, reactions: structuredClone(votes) })
  const h = mountChat({
    messages: [{ id: 'm1', role: 'branch', author: 'Ali', text: 'ok', createdAt: new Date().toISOString() }],
    reactionDb: {
      channel: name => ({
        on(_, filter, callback) { if (filter.table === 'chat_reactions') listener = callback; return this },
        subscribe(fn) { if (name === 'chat-reactions-rt') fn('SUBSCRIBED'); return this },
      }),
      from: () => ({ select: () => ({ in: async () => { reads++; return { data: [row()] } } }) }),
      rpc: (name, args) => ({ single: async () => {
        assert.equal(name, 'set_chat_reaction')
        assert.equal(args.p_message_id, 'm1')
        if (args.p_emoji === null) delete votes.u1
        else votes.u1 = { name: 'Mai', emoji: args.p_emoji }
        revision++
        return { data: row() }
      } }),
    },
  })
  await h.settle()
  assert.equal(reads, 0)
  await h.openPanel()
  const button = label => h.all(h.tree, n => n.type === 'button' && h.text(n) === label)[0]
  const click = async label => { button(label).props.onClick(); await h.settle() }
  assert.equal(button('👍 1').props.title, 'Rana')
  await click('👍 1')
  assert.match(h.text(h.tree), /👍 Rana/)
  await click('👍')
  assert.equal(button('👍 2').props.title, 'Rana، Mai')
  await click('👍 2')
  await click('✅')
  assert.equal(button('✅ 1').props.title, 'Mai')
  const stale = row()
  await click('✅ 1')
  await click('✅')
  listener({ eventType: 'UPDATE', new: stale })
  await h.settle()
  assert.equal(button('✅ 1'), undefined)
  assert.equal(button('👍 1').props.title, 'Rana')
  assert.equal(reads, 1)
  assert.equal(h.posted.length, 0)
})

test('Chat: nothing about orders is read until "#" is typed; then one read fills the picker', async () => {
  const h = mountChat()
  await h.openPanel()
  assert.equal(h.fetches.includes('/api/chat/orders'), false)
  await h.type('hello')
  assert.equal(h.fetches.includes('/api/chat/orders'), false, 'ordinary typing does not load orders')
  await h.type('hello #')
  assert.equal(h.fetches.filter((u) => u === '/api/chat/orders').length, 1)
  assert.equal(h.options().length, 2)
  await h.type('hello #mo')
  await h.type('hello #mona')
  assert.equal(h.fetches.filter((u) => u === '/api/chat/orders').length, 1, 'cached: typing more does not reload')
  assert.equal(h.options().length, 1)
})

test('Chat: picking an order puts "#no" in the draft and sending stores the token with name and number', async () => {
  const h = mountChat()
  await h.openPanel()
  await h.type('شوف #عماد')
  assert.equal(h.options().length, 1)
  h.options()[0].props.onMouseDown({ preventDefault() {} })
  await h.settle()
  assert.equal(h.textarea().props.value, 'شوف #121226online1 ')
  assert.equal(h.options().length, 0, 'picker closes after a choice')
  await h.type('شوف #121226online1 هل وصل؟')
  await h.key('Enter')
  assert.equal(h.posted.length, 1)
  assert.equal(h.posted[0].text, `شوف ${chat.orderToken(ref)} هل وصل؟`)
})

test('Chat: Enter picks the highlighted order instead of sending; Escape closes the picker', async () => {
  const h = mountChat()
  await h.openPanel()
  await h.type('#')
  await h.key('ArrowDown')
  assert.equal(await h.key('Enter'), true)
  assert.equal(h.posted.length, 0, 'nothing sent while choosing')
  assert.equal(h.textarea().props.value, '#121226app2 ')
  await h.type('x #')
  await h.key('Escape')
  assert.equal(h.options().length, 0)
})

test('Chat: a received message shows the order as a framed link with name and number, to the right screen per role', async () => {
  for (const [role, href] of [['cs', '/orders/ord_1794563561940_i5up31mxj'], ['branch', '/branch/ord_1794563561940_i5up31mxj']]) {
    const h = mountChat({ role })
    await h.openPanel()
    await h.type('#')
    h.options()[0].props.onMouseDown({ preventDefault() {} })
    await h.settle()
    await h.key('Enter')
    const links = h.all(h.tree, (n) => typeof n.type === 'function' && n.props && typeof n.props.href === 'string')
    assert.equal(links.length, 1)
    assert.equal(links[0].props.href, href)
    assert.equal(h.text(links[0]).includes('عماد كار: 121226online1'), true)
  }
})

test('Ask in chat: the event opens the panel with that order already in the draft, with no request until sent', async () => {
  const h = mountChat()
  await h.settle()
  const before = h.fetches.length
  h.listeners['chat:ask-order']({ detail: ref })
  await h.settle()
  assert.equal(h.textarea().props.value, '#121226online1 ')
  assert.equal(h.fetches.length, before)
  await h.key('Enter')
  assert.equal(h.posted[0].text, `${chat.orderToken(ref)} `.trim())
})
