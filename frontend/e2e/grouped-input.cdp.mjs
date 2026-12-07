// Real-browser attack suite for the grouped number inputs of the check-in grid (Balances step).
// No dependencies: Node 24 (WebSocket + fetch) and Chrome driven over the DevTools Protocol with real input events.
//
//   node frontend/e2e/grouped-input.cdp.mjs [group ...]
//   groups: typing select around delete modifier undo insert paste drop ime sticky   (default: all)
//   env: APP_URL (default http://localhost:5181/check-in; each cell opens its own ?step=), SEC_STEP (step of the APEI
//        security, default shares), API_URL (default http://localhost:8011/api),
//        CDP_PORT (default 9377)
//
// Targets the SPACE-grouping design: the field only adds or removes plain spaces in the leading run of digits (before
// the first "," or ".", after an optional "-"); typed "," "." "-" are never touched; the commit-time parser
// (parseDecimalInput, ported below) decides. It only talks to the throwaway smoke API and refuses port 8010.
//
// Verdicts. FAIL: a saved value that is wrong while no error is shown (saved differs from what the visible text parses
// to, from what the user meant, or no error for text that cannot parse). WARN: wrong value saved while an error is
// visible, an error for text that parses, or visible text that differs from the expected regrouped text. SKIP: the
// browser did not apply the action (for example a drop), ABORT: the cell could not be seeded.
//
// Expectations are never hand-guessed: `parseField` below is a port of frontend/src/lib/numberInput.ts and `groupLeading`
// of frontend/src/lib/groupedInput.ts. Keep them in sync when those files change.
import { spawn } from 'node:child_process'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const URL_ = process.env.APP_URL ?? 'http://localhost:5181/check-in'
const SEC_STEP = process.env.SEC_STEP ?? 'shares'
const API = process.env.API_URL ?? 'http://localhost:8011/api'
const PORT = Number(process.env.CDP_PORT ?? 9377)
if (API.includes(':8010') || URL_.includes(':8010')) throw new Error('refusing to touch port 8010')
const GROUPS = process.argv.slice(2)
const want = (g) => GROUPS.length === 0 || GROUPS.includes(g)

// ---- ports of the product parsers (the oracle) -------------------------------------------------------------------
const GROUP_SEP = /[ \u00a0\u202f\u2009']/
const CONTROL_WS = /[\t\n\r\v\f\u2028\u2029]/
const bad = (error) => ({ ok: false, error })
const isGrouped = (parts) => parts.length > 1 && /^\d{1,3}$/.test(parts[0]) && parts.slice(1).every((p) => /^\d{3}$/.test(p))
function finish(sign, int, frac) {
  const intPart = int.replace(/^0+(?=\d)/, '') || '0'
  const fracPart = frac.replace(/0+$/, '')
  const isZero = intPart === '0' && fracPart === ''
  return { ok: true, value: `${isZero ? '' : sign}${intPart}${fracPart ? `.${fracPart}` : ''}` }
}
function parseDecimalInput(raw) {
  if (CONTROL_WS.test(raw)) return bad('Remove tabs and line breaks.')
  const trimmed = raw.trim().replace(/[\u2212\u2013]/g, '-')
  if (trimmed === '') return bad('Enter a number.')
  let sign = ''
  let body = trimmed
  if (body[0] === '-' || body[0] === '+') {
    sign = body[0] === '-' ? '-' : ''
    body = body.slice(1)
    if (/^ /.test(body)) body = body.trimStart()
  }
  if (!/^[\d.,\u00a0\u202f\u2009' ]+$/.test(body)) return bad('Use digits only')
  if (!/\d/.test(body)) return bad('Enter a number.')
  if (GROUP_SEP.test(body)) {
    const chunks = body.split(GROUP_SEP)
    if (chunks.some((c) => c === '')) return bad('misplaced')
    const head = chunks.slice(0, -1)
    if (!head.every((c) => /^\d+$/.test(c))) return bad('misplaced')
    const last = chunks[chunks.length - 1]
    const m = /^(\d+)(?:[.,](\d*))?$/.exec(last)
    if (!m) return bad('misplaced')
    if (!isGrouped([...head, m[1]])) return bad('misplaced')
    if (last.length > m[1].length && (m[2] ?? '') === '') return bad('Digits are missing')
    return finish(sign, [...head, m[1]].join(''), m[2] ?? '')
  }
  const dots = body.split('.').length - 1
  const commas = body.split(',').length - 1
  if (dots === 0 && commas === 0) return finish(sign, body, '')
  if (dots > 0 && commas > 0) {
    const decimalSep = body.lastIndexOf('.') > body.lastIndexOf(',') ? '.' : ','
    const groupSep = decimalSep === '.' ? ',' : '.'
    const decimalCount = decimalSep === '.' ? dots : commas
    if (decimalCount !== 1) return bad('decimal separator more than once')
    const [intRaw, frac] = body.split(decimalSep)
    if (!isGrouped(intRaw.split(groupSep))) return bad('misplaced')
    if (frac === '') return bad('Digits are missing')
    return finish(sign, intRaw.split(groupSep).join(''), frac)
  }
  const sep = dots > 0 ? '.' : ','
  const parts = body.split(sep)
  if (parts.length > 2) {
    if (isGrouped(parts)) return finish(sign, parts.join(''), '')
    return bad('separator more than once')
  }
  const [int, frac] = parts
  if (frac === '') return bad('Digits are missing')
  if (/^[1-9]\d{0,2}$/.test(int) && /^\d{3}$/.test(frac)) return bad('ambiguous')
  return finish(sign, int, frac)
}
const RULES = { value_ccy: { places: 4, intDigits: 16, neg: true }, qty: { places: 8, intDigits: 16, neg: false }, price: { places: 8, intDigits: 16, neg: false } }
function parseField(field, raw) {
  const parsed = parseDecimalInput(raw)
  if (!parsed.ok) return parsed
  const rule = RULES[field]
  const negative = parsed.value.startsWith('-')
  const [int, frac = ''] = parsed.value.replace('-', '').split('.')
  if (negative && !rule.neg) return bad('negative')
  if (frac.length > rule.places) return bad('places')
  if (int.length > rule.intDigits) return bad('digits')
  return parsed
}
// ports of frontend/src/lib/groupedInput.ts
const LEADING = /^[-+−]?[\d ]*/
const SEPARATOR = /[    ']/
const groupRun = (d) => d.replace(/\B(?=(\d{3})+$)/g, ' ')
function groupLeading(text) {
  const lead = LEADING.exec(text)[0]
  const sign = /^[-+−]/.test(lead) ? lead[0] : ''
  return sign + groupRun(lead.slice(sign.length).replace(/ /g, '')) + text.slice(lead.length)
}
const isCanonical = (t) => groupLeading(t) === t
function insertedSegment(prev, raw) {
  let pre = 0
  while (pre < prev.length && pre < raw.length && prev[pre] === raw[pre]) pre++
  let suf = 0
  while (suf < prev.length - pre && suf < raw.length - pre && prev[prev.length - 1 - suf] === raw[raw.length - 1 - suf]) suf++
  return raw.slice(pre, raw.length - suf)
}
function regroupDecision(prev, raw, tainted) {
  if (!SEPARATOR.test(raw)) return { regroup: true, tainted: false }
  const mine = !tainted && isCanonical(prev) && !SEPARATOR.test(insertedSegment(prev, raw))
  return { regroup: mine, tainted: !mine }
}
/** The text shown after typing `typed` one character at a time at the end of an empty field. */
function typedSim(typed) {
  let visible = ''
  let tainted = false
  for (const ch of typed) {
    const raw = visible + ch
    const d = regroupDecision(visible, raw, tainted)
    tainted = d.tainted
    visible = d.regroup ? groupLeading(raw) : raw
  }
  return visible
}

// ---- CDP plumbing -----------------------------------------------------------------------------------------------
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, '--window-size=1280,1000', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let id = 0
const pending = new Map()
let ws
const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
const js = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value

const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 }
const KEYS = {
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  a: { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 },
  z: { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 },
}
async function press(name, modifiers = 0, commands) {
  const k = KEYS[name]
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers, ...k, ...(commands ? { commands } : {}) })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, ...k })
}
async function type(text) {
  for (const ch of text) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
  }
}

const BAL = { step: 'cash', label: 'Combine: balance', pos: 'Combine', field: 'value_ccy', base: '1967' }
const QTY = { step: SEC_STEP, label: 'APEI: quantity', pos: 'APEI', field: 'qty', base: '25' }
const PRICE = { step: SEC_STEP, label: 'APEI: price', pos: 'APEI', field: 'price', base: '41' }
const ALL_CELLS = [BAL, QTY, PRICE]

const toReview = () => js(`[...document.querySelectorAll('ol[aria-label="Check-in steps"] button')].find((b) => b.textContent.replace(/^\\d+/, '') === 'Review')?.click()`)
const sel = (label) => `document.querySelector('input[aria-label="${label}"]')`
const EMPTY = { v: '', s: 0, e: 0, invalid: false, title: '', missing: true }
async function info(c) {
  const r = await js(`(() => { const e = ${sel(c.label)}; return e ? { v: e.value, s: e.selectionStart, e: e.selectionEnd, invalid: e.getAttribute('aria-invalid') === 'true', title: e.title || '' } : null })()`)
  return r ?? EMPTY
}
let lastCell = BAL // the cell whose step a bare loadPage() reopens
async function loadPage(c = lastCell) {
  lastCell = c
  await send('Page.navigate', { url: `${URL_}?step=${c.step}` })
  for (let i = 0; i < 60; i++) { await sleep(500); if (await js(`!!${sel(c.label)}`)) break }
  await sleep(800)
}
async function ensurePage(c) { if ((await info(c)).missing) await loadPage(c) }
async function focus(c) { await js(`${sel(c.label)}?.focus()`); await sleep(80) }
const selectAllText = (c) => js(`${sel(c.label)}?.select()`)
const setSel = (c, a, b = a) => js(`${sel(c.label)}?.setSelectionRange(${a}, ${b})`)

let draftId
async function saved(c) {
  if (!draftId) {
    const snaps = await (await fetch(`${API}/snapshots`)).json()
    draftId = snaps.find((s) => s.status === 'draft').id
  }
  const d = await (await fetch(`${API}/snapshots/${draftId}`)).json()
  return d.items.find((i) => i.position_name === c.pos)[c.field]
}
function norm(s) {
  if (s === null || s === undefined) return null
  let t = String(s).trim()
  let sign = ''
  if (t[0] === '-' || t[0] === '+') { sign = t[0] === '-' ? '-' : ''; t = t.slice(1) }
  let [i, f = ''] = t.split('.')
  i = i.replace(/^0+(?=\d)/, '') || '0'
  f = f.replace(/0+$/, '')
  if (i === '0' && f === '') sign = ''
  return `${sign}${i}${f ? '.' + f : ''}`
}

// ---- case runner -----------------------------------------------------------------------------------------------
const results = []
const SAVE_WAIT = 1300

async function reset(c) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await ensurePage(c)
    await focus(c)
    await selectAllText(c)
    await type(c.base)
    await press('Tab')
    await sleep(SAVE_WAIT)
    const now = await info(c)
    if (norm(await saved(c)) === norm(c.base) && !now.invalid) return groupLeading(now.v)
    await loadPage()
  }
  return null
}

function makeApi(c) {
  const api = {
    type, press,
    text: async () => (await info(c)).v,
    caret: (a, b) => setSel(c, a, b),
    insert: (s) => send('Input.insertText', { text: s }),
    /** A synthetic paste event: only the component's paste handler runs (line-break rejection); the browser inserts nothing. */
    pasteEvent: (s) => js(`(() => { const e = ${sel(c.label)}; const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(s)});
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); e.dispatchEvent(ev); return ev.defaultPrevented })()`),
    undo: async () => {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: MOD.meta, ...KEYS.z, commands: ['undo'] })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: MOD.meta, ...KEYS.z })
    },
    redo: async () => {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: MOD.meta | MOD.shift, ...KEYS.z, commands: ['redo'] })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: MOD.meta | MOD.shift, ...KEYS.z })
    },
    selectAll: () => press('a', MOD.meta, ['selectAll']),
    point: () => js(`(() => { const r = ${sel(c.label)}.getBoundingClientRect(); return { x: r.right - 10, y: r.top + r.height / 2 } })()`),
    dblclick: async () => {
      const { x, y } = await api.point()
      for (const n of [1, 2]) {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: n })
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: n })
      }
    },
    drop: async (s) => {
      const { x, y } = await api.point()
      const data = { items: [{ mimeType: 'text/plain', data: s }], files: [], dragOperationsMask: 1 }
      await send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data })
      await send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data })
      await send('Input.dispatchDragEvent', { type: 'drop', x, y, data })
    },
    /** IME: a list of composition updates, then the commit text. */
    ime: async (updates, commit) => {
      for (const u of updates) { await send('Input.imeSetComposition', { text: u, selectionStart: u.length, selectionEnd: u.length }); await sleep(40) }
      await send('Input.insertText', { text: commit })
    },
    /** Replaces the whole value: select all, then type. */
    seed: async (s) => { await js(`${sel(c.label)}.select()`); await type(s) },
  }
  return api
}

/**
 * opts: cell, steps(api, shown) where `shown` is the seeded text as displayed,
 *       typed   : the raw text the user typed into the field (the expectation comes from parseField(typed), regrouping aside),
 *       raw     : text the browser holds right after the edit, before regrouping (visible text must be groupLeading(raw)),
 *       accept  : explicit list of values the user could mean (overrides the derived one),
 *       mustError: invalid or ambiguous input: an error must be shown and nothing saved,
 *       expectReject: the action must be rejected with an error and leave the text and the saved value alone,
 *       expectChange: the action must change the text (else SKIP: the browser did not apply it).
 */
async function runCase(group, name, opts) {
  const c = opts.cell ?? BAL
  const shown = await reset(c)
  if (shown === null) { results.push({ group, name, verdict: 'ABORT' }); console.log(`ABORT [${group}] ${name} | could not seed the cell`); return }
  const before = norm(await saved(c))
  await focus(c)
  let thrown = null
  try { await opts.steps(makeApi(c), shown) } catch (e) { thrown = e }
  const vis = await info(c)
  await press('Tab')
  await sleep(SAVE_WAIT)
  const after = await info(c)
  const savedNow = norm(await saved(c))
  const err = after.invalid || vis.invalid
  const changed = savedNow !== before
  const notes = []
  let verdict = 'PASS'
  const worsen = (v, why) => { notes.push(why); if (v === 'FAIL' || verdict === 'PASS') verdict = v }

  const oracle = parseField(c.field, vis.v)
  let accept = opts.accept?.map(norm)
  let mustError = !!opts.mustError
  let softInvalid = false // typed text is invalid but the field's own regrouping made it valid
  let expectedVisible
  if (opts.typed !== undefined) expectedVisible = typedSim(opts.typed)
  else if (opts.raw !== undefined) {
    const ins = insertedSegment(groupLeading(opts.seed ?? '1234567'), opts.raw)
    expectedVisible = SEPARATOR.test(opts.raw) && SEPARATOR.test(ins) ? opts.raw : groupLeading(opts.raw)
  }
  if (!accept && expectedVisible !== undefined) {
    const p = parseField(c.field, opts.typed !== undefined ? opts.typed : expectedVisible)
    if (p.ok) accept = [norm(p.value)]
    else if (opts.typed !== undefined && parseField(c.field, expectedVisible).ok) softInvalid = true
    else mustError = true
  }
  if (thrown) worsen('FAIL', `script error: ${thrown.message}`)
  else if (opts.expectChange && vis.v === shown) { verdict = 'SKIP'; notes.push('the browser did not apply the action') }
  else if (opts.expectReject) {
    if (!err) worsen('FAIL', 'rejection without a visible error')
    if (vis.v !== groupLeading('1234567')) worsen('FAIL', 'text changed on a rejected action')
  } else {
    // consistency: what is saved must be what the visible text parses to, and an error must match
    if (oracle.ok) {
      if (err) worsen('WARN', 'error shown for text that parses')
      else if (savedNow !== norm(oracle.value)) worsen('FAIL', `saved ${savedNow} but the visible text parses to ${norm(oracle.value)}`)
    } else if (!err) worsen('FAIL', 'visible text does not parse but no error is shown')
    else if (changed) worsen('WARN', 'wrong value saved while an error is visible')
    // intent
    if (mustError) {
      if (!err) worsen('FAIL', 'no error for invalid or ambiguous input')
      else if (changed) worsen('FAIL', 'invalid input was saved')
    } else if (accept && !err && !accept.includes(savedNow)) worsen('FAIL', `meant ${accept.join(' or ')}`)
    else if (accept && err && changed && !accept.includes(savedNow)) worsen('WARN', `meant ${accept.join(' or ')}, other value saved with an error visible`)
    if (accept && accept.length && err && !mustError && oracle.ok === false && opts.strict) worsen('WARN', 'valid number rejected')
    if (softInvalid && !err && changed) worsen('WARN', 'typed text is invalid, but the field regrouped it into a valid number and it was saved')
    if (expectedVisible !== undefined && vis.v !== expectedVisible) worsen('WARN', `visible text differs from the expected "${expectedVisible}"`)
  }
  results.push({ group, name, verdict })
  const exp = opts.expectReject ? 'REJECT' : mustError ? 'ERROR' : accept ? accept.join(' or ') : oracle.ok ? norm(oracle.value) : 'ERROR'
  console.log(`${verdict.padEnd(5)} [${group}] ${name} | visible "${vis.v}" | saved ${savedNow} (was ${before}) | expected ${exp} | error ${err ? `YES "${(after.title || vis.title).slice(0, 60)}"` : 'no'}${notes.length ? ' | ' + notes.join('; ') : ''}`)
}

// ---- model for Backspace / Delete ------------------------------------------------------------------------------
const nonSpaceBefore = (t, p) => t.slice(0, p).replace(/ /g, '').length

async function main() {
  let target
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250)
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page') } catch { /* not up yet */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => (ws.onopen = r))
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) pending.get(d.id)(d.result) }
  await send('Page.enable')
  await loadPage()

  const original = {}
  const KNOWN = { [BAL.label]: '1967', [QTY.label]: '25', [PRICE.label]: '41' }
  console.log('saved at start', JSON.stringify(Object.fromEntries(await Promise.all(ALL_CELLS.map(async (c) => [c.label, norm(await saved(c))])))))
  for (const c of ALL_CELLS) original[c.label] = process.env.KEEP_START ? norm(await saved(c)) : KNOWN[c.label]
  console.log('original values', JSON.stringify(original))
  for (const c of ALL_CELLS) c.base = original[c.label]

  // ---- typing: expectations come from the parser applied to what was typed ----
  if (want('typing')) {
    const T = (typed, o = {}, cell = BAL) => runCase('typing', `${cell.label} type ${JSON.stringify(typed)}`, { cell, typed, steps: (a) => a.seed(typed), ...o })
    for (const s of ['1,000,000', '1.000.000', '1 000 000', '1,5', ',5', '.5', '1,000.50', '1.000,50', '12.5.3', '-1,000', '-1000', '-,5', '1-000', '--5', '+5',
      '1,234', '1,2345', '1,23456', '1234,56', '12,345.67', '1,234,567.89', '1.234.567,89', '1,000,000,000', '0,0', '000123', '0001,5', '1 000', '1e5', '1_000',
      '1,', '1,,5', '1,2,3', '99999999999999999', '1234567890123456', '0.1', '100,000.5', '100000,5', '1,000,5', '12 345,6', '10 000,5', '1 000 000.5', '1,000', '1.000',
      '10,000', '1000,000', '1 000,000', '-1 000 000', '-1 000', '- 5', ' 5', '5 ', '5.', '-', '.', '1,234,56']) await T(s)
    // the user's own spaces: the field redoes spaces in the leading run, so these read as the digits joined
    await runCase('typing', 'type "12 34" (user space)', { typed: '12 34', steps: (a) => a.seed('12 34') })
    await runCase('typing', 'type "1 2 3"', { typed: '1 2 3', steps: (a) => a.seed('1 2 3') })
    await runCase('typing', 'type "1  000" (double space)', { typed: '1  000', steps: (a) => a.seed('1  000') })
    await runCase('typing', 'type "1 2,5"', { typed: '1 2,5', steps: (a) => a.seed('1 2,5') })
    await runCase('typing', 'type "1 ,5" (space before the comma)', { typed: '1 ,5', steps: (a) => a.seed('1 ,5') })
    await runCase('typing', 'type "1,5 00" (space after the separator)', { typed: '1,5 00', mustError: true, steps: (a) => a.seed('1,5 00') })
    await runCase('typing', 'type "1, 5"', { typed: '1, 5', mustError: true, steps: (a) => a.seed('1, 5') })
    await runCase('typing', 'type "1,000 000"', { typed: '1,000 000', mustError: true, steps: (a) => a.seed('1,000 000') })
    await runCase('typing', 'type "1 000,50"', { typed: '1 000,50', steps: (a) => a.seed('1 000,50') })
    await runCase('typing', 'type "1 000,5 0"', { typed: '1 000,5 0', mustError: true, steps: (a) => a.seed('1 000,5 0') })
    await runCase('typing', 'type "12 3456" (bad groups)', { typed: '12 3456', mustError: true, steps: (a) => a.seed('12 3456') })
    // quantity and price: 8 decimals
    await T('0.12345678', {}, QTY)
    await T('0,12345678', {}, QTY)
    await T('1234567.12345678', {}, QTY)
    await T('0.123456789', {}, QTY)
    await T('1,000', {}, QTY)
    await T('97,123.45', {}, PRICE)
    await T('97123,45', {}, PRICE)
    await T('97.123,45', {}, PRICE)
    await T('0,00000001', {}, PRICE)
    await T('-5', {}, PRICE)
    await T('1,000,000', {}, PRICE)
    await T('97 123,45', {}, PRICE)
  }

  // ---- selections ("1 234 567": 0 '1', 1 ' ', 2 '2', 3 '3', 4 '4', 5 ' ', 6 '5', 7 '6', 8 '7') ----
  if (want('select')) {
    // raw is derived from the seeded text, so wrap runCase to fill it
    const run = (name, a, b, ins, extra = {}) => runCase('select', name, { steps: async (api) => { await api.seed('1234567'); await api.caret(a, b); await api.type(ins) }, raw: '1 234 567'.slice(0, a) + ins + '1 234 567'.slice(b), ...extra })
    await run('range " 2" (1..3) replaced by 9', 1, 3, '9')
    await run('range "1 " (0..2) replaced by 5', 0, 2, '5')
    await run('range "234" (2..5) replaced by 8', 2, 5, '8')
    await run('range " 2" (1..3) replaced by ","', 1, 3, ',')
    await run('range "23" (2..4) replaced by ","', 2, 4, ',')
    await run('range "23" (2..4) replaced by "."', 2, 4, '.')
    await run('range 4..5 replaced by x', 4, 5, 'x')
    await run('range of the space (1..2) replaced by 5', 1, 2, '5')
    await run('range of the space (1..2) replaced by ","', 1, 2, ',')
    await run('range 5..9 replaced by ",5"', 5, 9, ',5')
    await run('range 5..9 replaced by ".50"', 5, 9, '.50')
    await run('range 3..9 replaced by " 000" (user space)', 3, 9, ' 000')
    await run('range 2..6 replaced by 0', 2, 6, '0')
    await run('range 1..6 replaced by ","', 1, 6, ',')
    await run('range 0..9 replaced by "-5"', 0, 9, '-5')
    await run('range 0..1 replaced by "-"', 0, 1, '-')
    await run('range 6..9 replaced by "-" (sign in the middle)', 6, 9, '-')
    await runCase('select', 'range 1..2 (the space), Backspace', { raw: '1234 567', steps: async (a) => { await a.seed('1234567'); await a.caret(1, 2); await a.press('Backspace') } })
    await runCase('select', 'range 1..3, Delete', { raw: '1 34 567', steps: async (a) => { await a.seed('1234567'); await a.caret(1, 3); await a.press('Delete') } })
    await runCase('select', 'all, Backspace, then 4', { raw: '4', steps: async (a) => { await a.seed('1234567'); await a.caret(0, 9); await a.press('Backspace'); await a.type('4') } })
    await runCase('select', 'shift+Left x4 from end, type 8', { raw: '1 2348', steps: async (a) => { await a.seed('1234567'); await a.caret(9); for (let i = 0; i < 4; i++) await a.press('ArrowLeft', MOD.shift); await a.type('8') } })
    await runCase('select', 'shift+Right x3 from start, type 7', { raw: '734 567', steps: async (a) => { await a.seed('1234567'); await a.caret(0); for (let i = 0; i < 3; i++) await a.press('ArrowRight', MOD.shift); await a.type('7') } })
    await runCase('select', 'double-click then type 5', { steps: async (a) => { await a.seed('1234567'); await a.dblclick(); await a.type('5') } })
    await runCase('select', 'select all then type 3', { raw: '3', steps: async (a) => { await a.seed('1234567'); await a.selectAll(); await a.type('3') } })
    await runCase('select', 'double-click on a decimal "1234,5678" then type 9', { steps: async (a) => { await a.seed('1234,5678'); await a.dblclick(); await a.type('9') } })
  }

  // ---- typing around auto spaces ----
  if (want('around')) {
    const A = (name, seed, edit, raw, extra = {}) => runCase('around', name, { raw, seed, steps: async (a) => { await a.seed(seed); await edit(a) }, ...extra })
    await A('caret 2 (after "1 ") type 9', '1234567', async (a) => { await a.caret(2); await a.type('9') }, '1 9234 567')
    await A('caret 1 (before " ") type 9', '1234567', async (a) => { await a.caret(1); await a.type('9') }, '19 234 567')
    await A('caret 2 type ","', '1234567', async (a) => { await a.caret(2); await a.type(',') }, '1 ,234 567')
    await A('caret 1 type ","', '1234567', async (a) => { await a.caret(1); await a.type(',') }, '1, 234 567')
    await A('caret 4 type "."', '1234567', async (a) => { await a.caret(4); await a.type('.') }, '1 23.4 567')
    await A('caret 2 type a space (user space after auto space)', '1234567', async (a) => { await a.caret(2); await a.type(' ') }, '1  234 567')
    await A('caret 1 type a space', '1234567', async (a) => { await a.caret(1); await a.type(' ') }, '1  234 567')
    await A('end type 8', '1234567', async (a) => { await a.caret(9); await a.type('8') }, '1 234 5678')
    await A('caret 3 type 0', '1234567', async (a) => { await a.caret(3); await a.type('0') }, '1 2034 567')
    await A('caret 0 type 0', '1234567', async (a) => { await a.caret(0); await a.type('0') }, '01 234 567')
    await A('caret 0 type "-"', '1234567', async (a) => { await a.caret(0); await a.type('-') }, '-1 234 567')
    await A('caret 0 type "-", digits at the end', '1234567', async (a) => { await a.caret(0); await a.type('-'); await a.caret(10); await a.type('89') }, '-123456789')
    await A('digits after the comma stay ungrouped', '1234567', async (a) => { await a.caret(9); await a.type(',1234567') }, '1 234 567,1234567')
    await A('digit before the comma of "1234,5678"', '1234,5678', async (a) => { await a.caret(5); await a.type('0') }, '1 2340,5678')
    await A('digit after the comma of "1234,5678"', '1234,5678', async (a) => { await a.caret(7); await a.type('0') }, '1 234,50678')
    await A('"1,000,000" then a digit before the first comma', '1,000,000', async (a) => { await a.caret(1); await a.type('2') }, '12,000,000')
    await A('"1,000,000" then Backspace x3 at end', '1,000,000', async (a) => { await a.caret(9); for (let i = 0; i < 3; i++) await a.press('Backspace') }, '1,000,')
    await A('"-1234567" caret 1 (after sign) Backspace', '-1234567', async (a) => { await a.caret(1); await a.press('Backspace') }, '1 234 567')
    await A('"-1234567" caret 2 Backspace then 9', '-1234567', async (a) => { await a.caret(2); await a.press('Backspace'); await a.type('9') }, '-9 234 567')
    await A('"0" then 5 via typing', '0', async (a) => { await a.type('5') }, '05')
    await A('user-typed "1 000" then Backspace after the space (tainted text)', '1 000', async (a) => { await a.caret(2); await a.press('Backspace') }, '1000')
    await A('user-typed "1 000" then Delete before the space (tainted text)', '1 000', async (a) => { await a.caret(1); await a.press('Delete') }, '1000')
    await A('user-typed "12 345" then a digit at the end', '12 345', async (a) => { await a.type('6') }, '12 3456')
    await A('user-typed "12 345" then Backspace at the end', '12 345', async (a) => { await a.press('Backspace') }, '12 34')
    await A('user-typed "1 234 567" (looks canonical) then a digit in the middle', '1 234 567', async (a) => { await a.caret(4); await a.type('0') }, '1 2304 567')
    await A('user-typed "1 234 567", Backspace after the first space, then 9', '1 234 567', async (a) => { await a.caret(2); await a.press('Backspace'); await a.type('9') }, '9 234 567')
    await A('"1234 56" typed by hand (must be an error)', '1234 56', async () => {}, '1 234 56')
    await A('"5 000 00" typed by hand (must be an error)', '5 000 00', async () => {}, '5 000 00')
    await A('"1234 567" typed by hand (space typed after the auto space)', '1234 567', async () => {}, '1 234 567')
    await A('only "."', '.', async () => {}, '.')
    await A('only "-"', '-', async () => {}, '-')
    await A('all deleted by Backspace', '5', async (a) => { await a.press('Backspace') }, '')
    await A('"1 000 000" typed fast then space after the comma', '1000000', async (a) => { await a.caret(9); await a.type(', 5') }, '1 000 000, 5')
    await A('negative sign typed after digits', '1234567', async (a) => { await a.caret(9); await a.type('-') }, '1 234 567-')
    await A('type "," then Backspace the comma', '1234567', async (a) => { await a.caret(9); await a.type(','); await a.press('Backspace') }, '1 234 567')
  }

  // ---- Backspace / Delete matrix with a digit model ----
  if (want('delete')) {
    for (const seed of ['1050000', '1234567']) {
      const text = groupLeading(seed)
      for (const key of ['Backspace', 'Delete']) {
        for (const follow of [false, true]) {
          for (let p = 0; p <= text.length; p++) {
            const k = nonSpaceBefore(text, p)
            let d = seed
            let nk = k
            if (key === 'Backspace' && k > 0) { d = d.slice(0, k - 1) + d.slice(k); nk = k - 1 }
            if (key === 'Delete' && k < d.length) d = d.slice(0, k) + d.slice(k + 1)
            if (follow) d = d.slice(0, nk) + '2' + d.slice(nk)
            await runCase('delete', `seed ${seed} "${text}" caret ${p} ${key}${follow ? ' then 2' : ''}`, {
              accept: d === '' ? undefined : [norm(d)], mustError: d === '', raw: d,
              steps: async (a) => { await a.seed(seed); await a.caret(p); await a.press(key); if (follow) await a.type('2') },
            })
          }
        }
      }
    }
  }

  // ---- Alt / Meta / Ctrl deletes (the browser's own) ----
  if (want('modifier')) {
    const sh = '1 234 567'
    const M = (name, steps, raw, extra = {}) => runCase('modifier', name, { steps: async (a) => { await a.seed('1234567'); await steps(a) }, raw, ...extra })
    await M('Meta+Backspace at 5', async (a) => { await a.caret(5); await a.press('Backspace', MOD.meta, ['deleteToBeginningOfLine']) }, sh.slice(5))
    await M('Meta+Backspace at 2 (after "1 ")', async (a) => { await a.caret(2); await a.press('Backspace', MOD.meta, ['deleteToBeginningOfLine']) }, sh.slice(2))
    await M('Alt+Backspace at the end', async (a) => { await a.caret(9); await a.press('Backspace', MOD.alt, ['deleteWordBackward']) }, undefined)
    await M('Alt+Backspace at 5', async (a) => { await a.caret(5); await a.press('Backspace', MOD.alt, ['deleteWordBackward']) }, undefined)
    await M('Alt+Delete at 2', async (a) => { await a.caret(2); await a.press('Delete', MOD.alt, ['deleteWordForward']) }, undefined)
    await M('Alt+Delete at 0', async (a) => { await a.caret(0); await a.press('Delete', MOD.alt, ['deleteWordForward']) }, undefined)
    await M('Meta+Delete at 5', async (a) => { await a.caret(5); await a.press('Delete', MOD.meta, ['deleteToEndOfLine']) }, sh.slice(0, 5))
    await M('Meta+Backspace at 5, then 7', async (a) => { await a.caret(5); await a.press('Backspace', MOD.meta, ['deleteToBeginningOfLine']); await a.type('7') }, '7' + sh.slice(5))
    await M('Ctrl+Delete (delete to end of paragraph) at 3', async (a) => { await a.caret(3); await a.press('Delete', MOD.ctrl, ['deleteToEndOfParagraph']) }, sh.slice(0, 3))
    await M('Shift+Backspace right after an auto space (browser path)', async (a) => { await a.caret(2); await a.press('Backspace', MOD.shift) }, '234 567')
  }

  // ---- undo / redo: the visible text must always be what is saved ----
  if (want('undo')) {
    const U = (name, steps, extra = {}) => runCase('undo', name, { steps, ...extra })
    await U('type 1234567, type 8, undo', async (a) => { await a.seed('1234567'); await a.type('8'); await a.undo() })
    await U('type 1234567, type 8, undo, redo', async (a) => { await a.seed('1234567'); await a.type('8'); await a.undo(); await a.redo() })
    await U('type 1234567, Backspace x2, undo', async (a) => { await a.seed('1234567'); await a.press('Backspace'); await a.press('Backspace'); await a.undo() })
    await U('type 1234567, Backspace x2, undo x2', async (a) => { await a.seed('1234567'); await a.press('Backspace'); await a.press('Backspace'); await a.undo(); await a.undo() })
    await U('type 1234567, Backspace x2, undo x2, redo', async (a) => { await a.seed('1234567'); await a.press('Backspace'); await a.press('Backspace'); await a.undo(); await a.undo(); await a.redo() })
    await U('type 1,5 then undo', async (a) => { await a.seed('1,5'); await a.undo() })
    await U('type 1,000,000 then undo x2', async (a) => { await a.seed('1,000,000'); await a.undo(); await a.undo() })
    await U('type 1050, caret 2, Backspace, type 2, undo', async (a) => { await a.seed('1050'); await a.caret(2); await a.press('Backspace'); await a.type('2'); await a.undo() })
    await U('type 1050, caret 2, Backspace, type 2, undo, undo, redo', async (a) => { await a.seed('1050'); await a.caret(2); await a.press('Backspace'); await a.type('2'); await a.undo(); await a.undo(); await a.redo() })
    await U('type 12345, undo x5', async (a) => { await a.seed('12345'); for (let i = 0; i < 5; i++) await a.undo() })
    await U('type 12345, undo x5, redo x5', async (a) => { await a.seed('12345'); for (let i = 0; i < 5; i++) await a.undo(); for (let i = 0; i < 5; i++) await a.redo() })
    await U('type 1234567, select all, type 9, undo', async (a) => { await a.seed('1234567'); await a.selectAll(); await a.type('9'); await a.undo() })
    await U('type 1234567, range 1..3 type 9, undo', async (a) => { await a.seed('1234567'); await a.caret(1, 3); await a.type('9'); await a.undo() })
    await U('insertText 1,250,000.50 then undo', async (a) => { await a.seed('5'); await a.insert('1,250,000.50'); await a.undo() })
    await U('insertText 1250000 then undo, redo', async (a) => { await a.seed('5'); await a.insert('1250000'); await a.undo(); await a.redo() })
    await U('Meta+Backspace, undo, redo', async (a) => { await a.seed('1234567'); await a.caret(5); await a.press('Backspace', MOD.meta, ['deleteToBeginningOfLine']); await a.undo(); await a.redo() })
    await U('type 1234567, undo, type 9 (stack after undo)', async (a) => { await a.seed('1234567'); await a.undo(); await a.type('9') })
    await U('type 1,5, caret 1, Delete, undo', async (a) => { await a.seed('1234567'); await a.caret(1); await a.press('Delete'); await a.undo() })
  }

  // ---- insertText (IME-style, dictation, autofill): the browser inserts, the field regroups ----
  if (want('insert')) {
    const sh = '1 234 567'
    const I = (name, text, a, b, extra = {}) => runCase('insert', name, {
      steps: async (api) => { await api.seed('1234567'); await api.caret(a, b ?? a); await api.insert(text) },
      raw: sh.slice(0, a) + text + sh.slice(b ?? a), ...extra,
    })
    await I('insertText "1,250,000.00" caret 4', '1,250,000.00', 4)
    await I('insertText "₽1,250,000.00" caret 4', '₽1,250,000.00', 4)
    await I('insertText "1 234,56" caret 4', '1 234,56', 4)
    await I('insertText "1,250,000.00" caret 0', '1,250,000.00', 0)
    await I('insertText "1,250,000.00" caret end', '1,250,000.00', 9)
    await I('insertText "1,250,000.00" over 2..6', '1,250,000.00', 2, 6)
    await I('insertText "1,250,000.00" over everything', '1,250,000.00', 0, 9)
    await I('insertText "₽1,250,000.00" over everything', '₽1,250,000.00', 0, 9)
    await I('insertText "1 234,56" over everything', '1 234,56', 0, 9)
    await I('insertText "1\\u00a0234,56" (NBSP) over everything', '1\u00a0234,56', 0, 9)
    await I('insertText "1\\u202f234,56" (narrow NBSP) over everything', '1\u202f234,56', 0, 9)
    await I('insertText "1\\u2009234,56" (thin space) over everything', '1\u2009234,56', 0, 9)
    await I('insertText "1\\u00a0234" caret end', '1\u00a0234', 9)
    await I('insertText "\\u00a0" (NBSP) caret 4', '\u00a0', 4)
    await I('insertText "1,234" caret 4', '1,234', 4)
    await I('insertText "1,234" over everything', '1,234', 0, 9)
    await I('insertText "12" caret 4', '12', 4)
    await I('insertText "5" caret 4', '5', 4)
    await I('insertText "," caret 4', ',', 4)
    await I('insertText ",50" caret end', ',50', 9)
    await I('insertText ".5" caret end', '.5', 9)
    await I('insertText " 5" caret end (space then digit)', ' 5', 9)
    await I('insertText "-" caret 4', '-', 4)
    await I('insertText "-5" caret 0', '-5', 0)
    await I('insertText "abc" caret 4', 'abc', 4)
    await I('insertText "1,234.56.78" over everything', '1,234.56.78', 0, 9)
    await I('insertText "000" caret 0', '000', 0)
    await I('insertText "1 2 3" over everything', '1 2 3', 0, 9)
    await I('insertText "12 34" over everything', '12 34', 0, 9)
    await I('insertText "1, 5" over everything', '1, 5', 0, 9)
    await I('insertText "1,5 00" over everything', '1,5 00', 0, 9)
    await I('insertText "5 000 00" over everything', '5 000 00', 0, 9)
    await I('insertText "12 34,5" over everything', '12 34,5', 0, 9)
    await I('insertText "1 234 567,50" over everything', '1 234 567,50', 0, 9)
    await I('insertText NBSP-grouped "1 234 567" over everything', '1 234 567', 0, 9)
    await I('insertText thin-space-grouped "1 234 567,5" over everything', '1 234 567,5', 0, 9)
    await I('insertText mixed "1 234 567" over everything', '1 234 567', 0, 9)
    await I('insertText apostrophes "1\'234\'567" over everything', "1'234'567", 0, 9)
    await I('insertText "12 345" caret end', '12 345', 9)
    await I('insertText "5 000" caret 0', '5 000', 0)
    await I('insertText " " (space) at end', ' ', 9)
    await I('insertText " " (space) at 0', ' ', 0)
    await I('insertText " " (space) at 2 (next to an auto space)', ' ', 2)
    await I('insertText NBSP at 2', ' ', 2)
    await I('insertText thin space at 4', ' ', 4)
    await I('insertText "5" then " 000" in two steps at end', '5', 9, undefined, { raw: undefined, steps: async (a) => { await a.seed('1234567'); await a.caret(9); await a.insert('5'); await a.insert(' 000') } })
    await I('insertText "1\\n2" caret 4 (line break into an input)', '1\n2', 4, undefined, { raw: undefined })
    await I('insertText "1\\t2" caret 4', '1\t2', 4, undefined, { raw: undefined })
  }

  // ---- paste event handler: line breaks and tabs are rejected (the browser's own insertion is not simulated) ----
  if (want('paste')) {
    const P = (name, text, extra = {}) => runCase('paste', name, { steps: async (a) => { await a.seed('1234567'); await a.caret(4); const prevented = await a.pasteEvent(text); if (!prevented) throw new Error('paste not cancelled') }, expectReject: true, ...extra })
    await P('paste event "1\\n2" is cancelled with an error', '1\n2')
    await P('paste event "1\\t2"', '1\t2')
    await P('paste event "\\n1234" (leading break)', '\n1234')
    await P('paste event "12\\r\\n34"', '12\r\n34')
    await P('paste event "1\\u20282" (line separator)', '1\u20282')
    // a trailing break (one spreadsheet cell) must NOT be rejected
    await runCase('paste', 'paste event "1234\\r\\n" is not cancelled', { steps: async (a) => { await a.seed('1234567'); if (await a.pasteEvent('1234\r\n')) throw new Error('trailing line break was cancelled') } })
  }

  // ---- drag and drop ----
  if (want('drop')) {
    const D = (name, text, extra = {}) => runCase('drop', name, { expectChange: true, steps: async (a) => { await a.seed('1234567'); await a.drop(text) }, ...extra })
    await D('drop "₽1,250,000.00"', '₽1,250,000.00')
    await D('drop "1,250,000.00"', '1,250,000.00')
    await D('drop "1 234,56"', '1 234,56')
    await D('drop "1,234" (ambiguous)', '1,234')
    await D('drop "abc"', 'abc')
    await D('drop "5"', '5')
    await D('drop "1\\u00a0234"', '1\u00a0234')
  }

  // ---- composition (IME) ----
  if (want('ime')) {
    const sh = '1 234 567'
    // Control: the same CDP composition sequence on a plain <input> without handlers. If it doubles the text too, the
    // doubling is the way CDP emulates IME commit, not the product.
    for (const [updates, commit] of [[['9'], '9'], [['1', '12'], '12'], [['1,5'], '1,5']]) {
      await js(`(() => { document.getElementById('ctl')?.remove(); const i = document.createElement('input'); i.id = 'ctl'; i.value = '1 234 567'; document.body.prepend(i); i.focus(); i.setSelectionRange(9, 9) })()`)
      for (const u of updates) { await send('Input.imeSetComposition', { text: u, selectionStart: u.length, selectionEnd: u.length }); await sleep(40) }
      await send('Input.insertText', { text: commit })
      console.log(`CONTROL plain input: compose ${JSON.stringify(updates)} commit ${JSON.stringify(commit)} at end of "1 234 567" -> "${await js(`document.getElementById('ctl').value`)}"`)
      await js(`document.getElementById('ctl')?.remove()`)
    }
    const C = (name, updates, commit, caret = 9, extra = {}) => runCase('ime', name, {
      steps: async (a) => { await a.seed('1234567'); await a.caret(caret); await a.ime(updates, commit) },
      raw: sh.slice(0, caret) + commit + sh.slice(caret), ...extra,
    })
    await C('compose "1","12" commit "12" at end', ['1', '12'], '12')
    await C('compose "9" commit "9" at end', ['9'], '9')
    await C('compose "9" commit "9" mid (caret 4)', ['9'], '9', 4)
    await C('compose "12" commit "12" mid (caret 4)', ['1', '12'], '12', 4)
    await C('compose "1,5" commit at end', ['1', '1,', '1,5'], '1,5')
    await C('compose ",5" commit at end', [',', ',5'], ',5')
    await C('compose "1,234" commit at end', ['1,234'], '1,234')
    await C('compose "x" commit "x"', ['x'], 'x')
    await C('compose "₽5" commit', ['₽', '₽5'], '₽5')
    await C('compose "000" mid-number (caret 4)', ['0', '00', '000'], '000', 4)
    await C('compose " 5" (space) at end', [' ', ' 5'], ' 5')
    await C('compose "1 234" over the whole value', ['1 234'], '1 234', 0, { raw: undefined })
    await C('compose digits one by one "1234" at end', ['1', '12', '123', '1234'], '1234')
  }

  // ---- sticky error and leaving the step ----
  if (want('sticky')) {
    const c = BAL
    const click = (re) => js(`[...document.querySelectorAll('button')].find((b) => /${re}/.test(b.textContent))?.click()`)
    const okCase = (name, ok, detail) => { results.push({ group: 'sticky', name, verdict: ok ? 'PASS' : 'FAIL' }); console.log(`${ok ? 'PASS' : 'FAIL'} [sticky] ${name} | ${detail}`) }
    for (const scenario of [
      { name: 'ambiguous typed "1,000"', setup: async (a) => { await a.seed('1,000') } },
      { name: 'invalid typed "12.5.3"', setup: async (a) => { await a.seed('12.5.3') } },
      { name: 'rejected paste event "1\\n2"', setup: async (a) => { await a.seed('1234567'); await a.pasteEvent('1\n2') } },
      { name: 'insertText "abc" mid number', setup: async (a) => { await a.seed('1234567'); await a.caret(4); await a.insert('abc') } },
    ]) {
      await reset(c)
      const before = norm(await saved(c))
      await focus(c)
      const a = makeApi(c)
      await scenario.setup(a)
      const v1 = await info(c)
      await press('Tab'); await sleep(SAVE_WAIT)
      const v2 = await info(c)
      const savedNow = norm(await saved(c))
      const stuck = v2.invalid
      okCase(`${scenario.name}: error survives Tab and nothing bad is saved`, stuck && (savedNow === before || /^paste|rejected/.test(scenario.name)),
        `visible "${v1.v}" -> "${v2.v}" | saved ${savedNow} (was ${before}) | error after Tab ${stuck ? 'YES "' + v2.title.slice(0, 50) + '"' : 'no'}`)
      await toReview()
      await sleep(1000)
      const search = await js('location.search')
      const text = await js('document.body.innerText')
      const blocked = /Some balances are still saving or could not be saved/.test(text)
      const finalizeDisabled = await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Finalize|Confirm|Finish/i.test(x.textContent)); return b ? b.disabled : 'no button' })()`)
      okCase(`${scenario.name}: review is blocked`, blocked || finalizeDisabled === true, `url ${search} | blocker text ${blocked} | finalize disabled ${finalizeDisabled}`)
      const links = (await js(`[...document.querySelectorAll('a[href]')].map((x) => x.getAttribute('href'))`)) ?? []
      const link = links.find((h) => h && h.startsWith('/') && !h.startsWith('/check-in'))
      if (link) {
        await js(`document.querySelector('a[href="${link}"]').click()`)
        await sleep(1000)
        const loc = await js('location.pathname')
        okCase(`${scenario.name}: nav link ${link} is blocked`, loc.startsWith('/check-in'), `now at ${loc}`)
      }
      await loadPage()
      draftId = undefined
      // after the reload nothing is pending; confirm the saved value is still the old one
      okCase(`${scenario.name}: reload keeps the old value`, norm(await saved(c)) === before || /^paste|rejected/.test(scenario.name), `saved ${norm(await saved(c))} (was ${before})`)
    }
    // fix the cell: the block must lift
    await reset(c)
    await focus(c)
    const a = makeApi(c)
    await a.seed('1,000')
    await press('Tab'); await sleep(500)
    await a.seed('1967')
    await press('Tab'); await sleep(SAVE_WAIT)
    await toReview()
    await sleep(1000)
    const text = await js('document.body.innerText')
    okCase('fixing the cell lifts the block', !/Some balances are still saving or could not be saved/.test(text), `step ${await js('location.search')}`)
    await loadPage()
  }

  // ---- restore ----
  for (const c of ALL_CELLS) {
    await ensurePage(c)
    await focus(c)
    await selectAllText(c)
    await type(original[c.label])
    await press('Tab')
    await sleep(SAVE_WAIT)
    const now = norm(await saved(c))
    console.log(`${now === original[c.label] ? 'PASS' : 'FAIL'} [restore] ${c.label} -> ${now} (original ${original[c.label]})`)
    results.push({ group: 'restore', name: c.label, verdict: now === original[c.label] ? 'PASS' : 'FAIL' })
  }

  const kinds = ['PASS', 'WARN', 'FAIL', 'SKIP', 'ABORT']
  const count = (v) => results.filter((r) => r.verdict === v).length
  console.log(`\nSUMMARY: ${results.length} cases, ${kinds.map((k) => `${k} ${count(k)}`).join(', ')}`)
  const byGroup = {}
  for (const r of results) (byGroup[r.group] ??= Object.fromEntries(kinds.map((k) => [k, 0])))[r.verdict]++
  for (const [g, v] of Object.entries(byGroup)) console.log(`  ${g}: ${kinds.map((k) => `${k} ${v[k]}`).join(', ')}`)
  ws.close()
}

try { await main() } finally { chrome.kill() }
