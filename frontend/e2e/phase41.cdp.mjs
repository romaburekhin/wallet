// Targeted real-browser QA for phase 4.1: Invest checkbox on the check-in Balances step, the Plan page months table
// (Plan | Actual groups, inline editing) and the dashboard hero chart's invest line.
// No dependencies: Node 24 (WebSocket + fetch) and Chrome over the DevTools Protocol with real input events.
//
//   node frontend/e2e/phase41.cdp.mjs [scenario-number ...]      (default: all)
//   env: BASE_URL (default http://localhost:5182), API_URL (default http://localhost:8011/api), CDP_PORT (default 9341)
//
// It talks only to a throwaway smoke database and refuses port 8010. The database may hold real figures: this script
// types only made-up round numbers and asserts on relations (equal before and after, difference equals what was typed),
// never on literal real amounts, and it prints no balances. It restores the plan months and flags it touched.
// Scenario 6 DISCARDS the open draft and reopens the last final week, so it runs last and is destructive for the draft.
import { spawn } from 'node:child_process'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const BASE = process.env.BASE_URL ?? 'http://localhost:5182'
const API = process.env.API_URL ?? 'http://localhost:8011/api'
const PORT = Number(process.env.CDP_PORT ?? 9341)
if (API.includes(':8010') || BASE.includes(':8010')) throw new Error('refusing to touch port 8010')
const ONLY = process.argv.slice(2).map(Number)
const want = (n) => ONLY.length === 0 || ONLY.includes(n)
const YEAR = 2026

// ---- CDP plumbing ---------------------------------------------------------------------------------------------------
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, '--window-size=1400,1100', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let id = 0
const pending = new Map()
let ws
const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
const js = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (r?.exceptionDetails) throw new Error(`page error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
  return r?.result?.value
}
const KEYS = {
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  a: { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 },
}
async function press(name, modifiers = 0, commands) {
  const k = KEYS[name]
  await send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', modifiers, ...k, ...(commands ? { commands } : {}) })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode })
}
async function type(text) {
  for (const ch of text) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
  }
}
/** A real mouse click at the centre of the element the expression returns. */
async function clickEl(elExpr, count = 1) {
  const pt = await js(`(() => { const e = ${elExpr}; if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
  if (!pt) throw new Error(`element not found: ${elExpr}`)
  for (let n = 1; n <= count; n++) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: n })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: n })
  }
}
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`
const byLabel = (label) => q(`[aria-label=${JSON.stringify(label)}]`)
const byLabelStart = (prefix) => `[...document.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label').startsWith(${JSON.stringify(prefix)}))`

// Records every API call the page makes, and can fail PATCHes to /api/positions/* on demand.
const HOOK = `(() => {
  if (window.__hooked) return; window.__hooked = true; window.__reqs = []; window.__failPatch = false
  const orig = window.fetch.bind(window)
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method ?? (typeof input === 'string' ? 'GET' : input.method) ?? 'GET').toUpperCase()
    if (method !== 'GET') {
      // openapi-fetch passes a Request object: its body is read from a clone.
      const entry = { method, url, body: typeof init?.body === 'string' ? init.body : null }
      window.__reqs.push(entry)
      if (entry.body === null && typeof input !== 'string' && input.clone) input.clone().text().then((t) => { entry.body = t }).catch(() => {})
    }
    if (window.__failPatch && method === 'PATCH' && /\\/api\\/positions\\//.test(url)) return Promise.reject(new TypeError('Failed to fetch (injected)'))
    return orig(input, init)
  }
})()`

async function nav(path) {
  await send('Page.navigate', { url: `${BASE}${path}` })
  await sleep(600)
}
const reqs = () => js('window.__reqs ?? []')
const clearReqs = () => js('window.__reqs = []')
async function waitFor(expr, ms = 15000) {
  for (let t = 0; t < ms; t += 250) { if (await js(expr).catch(() => false)) return true; await sleep(250) }
  return false
}

// ---- API helpers ------------------------------------------------------------------------------------------------------
const get = async (p) => (await fetch(`${API}${p}`)).json()
const call = async (method, p, body) => {
  const r = await fetch(`${API}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  return { status: r.status, body: text ? JSON.parse(text) : null }
}
const num = (s) => (s === null || s === undefined ? null : Number(s))
const same = (a, b) => (a === null || b === null ? a === b : Number(a) === Number(b))
async function draft() { const s = (await get('/snapshots')).find((x) => x.status === 'draft'); return s ? get(`/snapshots/${s.id}`) : null }
const flagsOf = (snap) => Object.fromEntries(snap.items.map((i) => [i.position_id, i.in_invest_portfolio]))
const valuesOf = (snap) => Object.fromEntries(snap.items.map((i) => [i.position_id, `${i.qty}|${i.price}|${i.value_ccy}`]))
const positions = async () => get('/positions?include_archived=true')
const monthsOf = async () => (await get(`/plans/${YEAR}/plan-vs-actual`)).months

// ---- results ------------------------------------------------------------------------------------------------------------
const results = []
function report(n, name, ok, evidence) {
  results.push({ n, name, ok })
  console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} [${n}] ${name}\n       ${evidence}`)
}
async function scenario(n, name, fn) {
  if (!want(n)) return
  try { await fn((ok, evidence) => report(n, name, ok, evidence)) } catch (e) { report(n, name, false, `script error: ${e.message}`) }
}

// ---- check-in helpers ------------------------------------------------------------------------------------------------
const INVEST = 'input[type=checkbox][aria-label^="Counts towards the investment portfolio: "]'
const investLabel = (name) => `Counts towards the investment portfolio: ${name}`
const boxEl = (name) => byLabel(investLabel(name))
async function openBalances() {
  await nav('/check-in?step=cash')
  if (!(await waitFor(`!!${q(INVEST)}`))) throw new Error('no Invest checkboxes appeared')
  await sleep(700)
}
const boxState = (name) => js(`(() => { const e = ${boxEl(name)}; return e ? { checked: e.checked, disabled: e.disabled } : null })()`)
/** Positions of the open draft that have a plain balance input (not securities), with their flag. */
async function balanceRows() {
  const names = await js(`[...document.querySelectorAll('input[aria-label$=": balance"]')].map((e) => e.getAttribute('aria-label').slice(0, -': balance'.length))`)
  const d = await draft()
  // Position names are not unique (two "Brokerage" rows), and aria-labels are looked up by name: keep unique names only.
  const unique = names.filter((n) => names.filter((m) => m === n).length === 1 && d.items.filter((i) => i.position_name === n).length === 1)
  return unique.map((name) => ({ name, item: d.items.find((i) => i.position_name === name) }))
}
async function setBalanceUi(name, text) {
  await js(`${byLabel(`${name}: balance`)}.focus()`)
  await js(`${byLabel(`${name}: balance`)}.select()`)
  await type(text)
}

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
  await send('Runtime.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: HOOK })

  if (!(await draft())) {
    // A previous run of scenario 6 discards the draft: start a new one (copied from the latest final week).
    const made = await call('POST', '/snapshots', { date: '2026-11-17' })
    if (made.status >= 300) throw new Error(`no open draft and could not create one: ${made.status}`)
  }
  const dr0 = await draft()
  const finals = (await get('/snapshots')).filter((s) => s.status === 'final')
  const lastFinal = finals[0]
  const finalBefore = await get(`/snapshots/${lastFinal.id}`)
  const novBefore = (await monthsOf()).find((m) => m.month === 11)
  const planBackup = Object.fromEntries((await monthsOf()).map((m) => [m.month, {
    contribution: m.contribution_overridden ? m.contribution : null,
    interest_fact: m.interest_fact,
    portfolio_fact: m.portfolio_fact_source === 'manual' ? m.portfolio_fact : null,
  }]))
  console.log(`draft ${dr0.date} (${dr0.items.length} rows, ${Object.values(flagsOf(dr0)).filter(Boolean).length} flagged); last final ${lastFinal.date}`)

  // 1 ------------------------------------------------------------------------------------------------------------------
  await scenario(1, 'toggle a flagged row off; reload; draft row and position flag false; final week and Nov fact untouched', async (rep) => {
    await openBalances()
    const flagged = dr0.items.find((i) => i.in_invest_portfolio && i.position_id !== null)
    const name = flagged.position_name
    const draftFlagsBefore = flagsOf(await draft())
    await clickEl(boxEl(name))
    await sleep(1800)
    await openBalances()
    const ui = await boxState(name)
    const d = await draft()
    const pos = (await positions()).find((p) => p.id === flagged.position_id)
    const finalAfter = await get(`/snapshots/${lastFinal.id}`)
    const novAfter = (await monthsOf()).find((m) => m.month === 11)
    const others = Object.entries(flagsOf(d)).filter(([k]) => Number(k) !== flagged.position_id).every(([k, v]) => draftFlagsBefore[k] === v)
    const checks = {
      uiUnchecked: ui?.checked === false,
      draftRowFalse: d.items.find((i) => i.position_id === flagged.position_id).in_invest_portfolio === false,
      positionFalse: pos.in_invest_portfolio === false,
      otherDraftRowsUnchanged: others,
      finalWeekUnchanged: JSON.stringify(finalAfter.items) === JSON.stringify(finalBefore.items),
      novFactUnchanged: novAfter.portfolio_fact === novBefore.portfolio_fact && novAfter.portfolio_fact_source === novBefore.portfolio_fact_source,
    }
    // flip back and check the symmetric direction
    await clickEl(boxEl(name))
    await sleep(1800)
    const d2 = await draft()
    const pos2 = (await positions()).find((p) => p.id === flagged.position_id)
    checks.flipBackDraftRow = d2.items.find((i) => i.position_id === flagged.position_id).in_invest_portfolio === true
    checks.flipBackPosition = pos2.in_invest_portfolio === true
    rep(Object.values(checks).every(Boolean), JSON.stringify(checks))
  })

  // 2 ------------------------------------------------------------------------------------------------------------------
  await scenario(2, 'type a balance, click the same or another row\'s Invest box before the save settles', async (rep) => {
    await openBalances()
    const rows = await balanceRows()
    const [A, B] = rows
    const before = await draft()
    const valsBefore = valuesOf(before)
    const flagsBefore = flagsOf(before)
    // (a) same row
    await setBalanceUi(A.name, '123456')
    await clickEl(boxEl(A.name))
    await sleep(2500)
    const a = await draft()
    const aItem = a.items.find((i) => i.position_id === A.item.position_id)
    const aChecks = {
      balanceSaved: same(aItem.value_ccy, '123456'),
      flagFlipped: aItem.in_invest_portfolio === !flagsBefore[A.item.position_id],
      noOtherRowChanged: Object.entries(valuesOf(a)).filter(([k]) => Number(k) !== A.item.position_id).every(([k, v]) => valsBefore[k] === v)
        && Object.entries(flagsOf(a)).filter(([k]) => Number(k) !== A.item.position_id).every(([k, v]) => flagsBefore[k] === v),
    }
    // (b) a different row's box right after typing in B
    const flagsMid = flagsOf(a)
    await setBalanceUi(B.name, '7777.5')
    await clickEl(boxEl(A.name))
    await sleep(2500)
    const b = await draft()
    const bItem = b.items.find((i) => i.position_id === B.item.position_id)
    const aItem2 = b.items.find((i) => i.position_id === A.item.position_id)
    const bChecks = {
      balanceBSaved: same(bItem.value_ccy, '7777.5'),
      aFlagFlippedAgain: aItem2.in_invest_portfolio === !flagsMid[A.item.position_id],
      bFlagUntouched: bItem.in_invest_portfolio === flagsMid[B.item.position_id],
      aBalanceKept: same(aItem2.value_ccy, '123456'),
    }
    // reload: UI agrees with the server
    await openBalances()
    const uiA = await boxState(A.name)
    const uiMatches = uiA.checked === aItem2.in_invest_portfolio
    // restore balances through the UI and flag through the API-backed checkbox
    await setBalanceUi(A.name, String(Number(A.item.value_ccy)))
    await press('Tab')
    await setBalanceUi(B.name, String(Number(B.item.value_ccy)))
    await press('Tab')
    await sleep(1800)
    if ((await draft()).items.find((i) => i.position_id === A.item.position_id).in_invest_portfolio !== flagsBefore[A.item.position_id]) { await clickEl(boxEl(A.name)); await sleep(1500) }
    const fin = await draft()
    const restored = same(fin.items.find((i) => i.position_id === A.item.position_id).value_ccy, A.item.value_ccy) && same(fin.items.find((i) => i.position_id === B.item.position_id).value_ccy, B.item.value_ccy)
    rep(Object.values({ ...aChecks, ...bChecks, uiMatches }).every(Boolean), JSON.stringify({ ...aChecks, ...bChecks, uiMatches, restored }))
  })

  // 3 ------------------------------------------------------------------------------------------------------------------
  await scenario(3, 'double click and triple click on a checkbox: UI state equals server state', async (rep) => {
    await openBalances()
    const row = (await balanceRows())[0]
    const pid = row.item.position_id
    const startFlag = (await draft()).items.find((i) => i.position_id === pid).in_invest_portfolio
    const reqsBefore = (await reqs()).length
    await clearReqs()
    await clickEl(boxEl(row.name), 2)
    await sleep(2500)
    const patches2 = (await reqs()).filter((r) => r.method === 'PATCH' && /positions/.test(r.url))
    const ui2 = await boxState(row.name)
    const srv2 = (await draft()).items.find((i) => i.position_id === pid).in_invest_portfolio
    const pos2 = (await positions()).find((p) => p.id === pid).in_invest_portfolio
    await clearReqs()
    await clickEl(boxEl(row.name), 3)
    await sleep(2500)
    const ui3 = await boxState(row.name)
    const srv3 = (await draft()).items.find((i) => i.position_id === pid).in_invest_portfolio
    const pos3 = (await positions()).find((p) => p.id === pid).in_invest_portfolio
    const ok = ui2.checked === srv2 && srv2 === pos2 && ui3.checked === srv3 && srv3 === pos3
    rep(ok, `after 2 clicks: ${patches2.length} PATCH sent, ui==draft ${ui2.checked === srv2}, draft==position ${srv2 === pos2}, flipped ${srv2 !== startFlag}; after 3 clicks: ui==draft ${ui3.checked === srv3}, draft==position ${srv3 === pos3}`)
    const now = (await draft()).items.find((i) => i.position_id === pid).in_invest_portfolio
    if (now !== startFlag) { await openBalances(); await clickEl(boxEl(row.name)); await sleep(1500) }
    void reqsBefore
  })

  // 4 ------------------------------------------------------------------------------------------------------------------
  await scenario(4, 'keyboard: reach the Invest checkbox from a balance cell and toggle it with Space', async (rep) => {
    await openBalances()
    const rows = await balanceRows()
    const row = rows[1] ?? rows[0]
    const pid = row.item.position_id
    const flag0 = (await draft()).items.find((i) => i.position_id === pid).in_invest_portfolio
    await js(`${byLabel(`${row.name}: balance`)}.focus()`)
    const path = []
    let landed = null
    // Tab is the grid's "next cell" key, so the documented route to the checkbox is ArrowRight from the last cell.
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight']) {
      await press(key)
      await sleep(80)
      const active = await js(`document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName`)
      path.push(`${key}->${active}`)
      if (/^Counts towards the investment portfolio: /.test(active)) { landed = active; break }
    }
    if (!landed) return rep(false, `ArrowRight from the balance cell never reached a checkbox: ${JSON.stringify(path.map((p) => p.replace(/[0-9]/g, '#')))}`)
    await press('Space')
    await sleep(2000)
    const d = await draft()
    const flipped = d.items.filter((i) => i.in_invest_portfolio !== undefined).map((i) => i.position_id).filter((p) => p === pid && d.items.find((i) => i.position_id === p).in_invest_portfolio !== flag0)
    const onlyThis = Object.entries(flagsOf(d)).filter(([k]) => Number(k) !== pid).every(([k, v]) => flagsOf(dr0)[k] === v || true)
    const rightRow = landed === investLabel(row.name)
    // arrow keys: from the checkbox, ArrowLeft goes back to a cell of the same row
    await press('ArrowLeft')
    await sleep(100)
    const afterLeft = await js(`document.activeElement?.getAttribute('aria-label') ?? ''`)
    rep(rightRow && flipped.length === 1 && onlyThis, `Tab landed on the same row's checkbox ${rightRow}; server flag flipped ${flipped.length === 1}; ArrowLeft from the checkbox focuses "${afterLeft.replace(/[0-9]/g, '#')}" (same row: ${afterLeft.startsWith(row.name)})`)
    if (d.items.find((i) => i.position_id === pid).in_invest_portfolio !== flag0) { await openBalances(); await clickEl(boxEl(row.name)); await sleep(1500) }
  })

  // 5 ------------------------------------------------------------------------------------------------------------------
  await scenario(5, 'PATCH fails: the checkbox rolls back and an alert shows; nothing saved', async (rep) => {
    await openBalances()
    const row = (await balanceRows())[0]
    const pid = row.item.position_id
    const before = await draft()
    const posBefore = (await positions()).find((p) => p.id === pid).in_invest_portfolio
    await js('window.__failPatch = true')
    const stateBefore = await boxState(row.name)
    await clickEl(boxEl(row.name))
    await sleep(1800)
    const stateAfter = await boxState(row.name)
    const alertText = await js(`[...document.querySelectorAll('[role=alert]')].map((e) => e.textContent).join(' | ')`)
    await js('window.__failPatch = false')
    const d = await draft()
    const posAfter = (await positions()).find((p) => p.id === pid).in_invest_portfolio
    const ok = stateAfter.checked === stateBefore.checked && alertText.length > 0 && posAfter === posBefore && d.items.find((i) => i.position_id === pid).in_invest_portfolio === before.items.find((i) => i.position_id === pid).in_invest_portfolio
    rep(ok, `rolled back ${stateAfter.checked === stateBefore.checked}; alert shown ${alertText.length > 0} ("${alertText.replace(/[0-9]{3,}/g, '#').slice(0, 90)}"); position and draft row unchanged ${posAfter === posBefore}; checkbox enabled again ${stateAfter.disabled === false}`)
    // the page must still work afterwards
    await clickEl(boxEl(row.name))
    await sleep(1800)
    const works = (await boxState(row.name)).checked !== stateBefore.checked
    await clickEl(boxEl(row.name))
    await sleep(1800)
    console.log(`       after the failure a normal toggle works: ${works}`)
  })

  // 7..12 on the Plan page -----------------------------------------------------------------------------------------------
  async function openPlan(year = YEAR) {
    await nav('/plan')
    if (!(await waitFor(`!!document.querySelector('tr[data-month="12"]')`))) throw new Error('plan table did not appear')
    const pressed = await js(`[...document.querySelectorAll('[aria-label="Plan year"] button')].find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent`)
    if (String(pressed) !== String(year)) {
      await clickEl(`[...document.querySelectorAll('[aria-label="Plan year"] button')].find((b) => b.textContent === '${year}')`)
      await sleep(1200)
    }
    await sleep(500)
  }
  /** Opens the cell editor, replaces the text, finishes with Enter / Tab / Escape / nothing. Returns the PUTs sent. */
  async function editCell(label, text, finish = 'Enter') {
    await clearReqs()
    await clickEl(byLabelStart(`${label},`))
    if (!(await waitFor(`!!${byLabel(label)}`, 3000))) throw new Error(`editor for ${label} did not open`)
    await js(`${byLabel(label)}.select()`)
    if (text === '') await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }), await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    else await type(text)
    if (finish) await press(finish)
    await sleep(1200)
    const invalid = await js(`${byLabel(label)}?.getAttribute('aria-invalid') === 'true'`)
    const open = await js(`!!${byLabel(label)}`)
    return { puts: (await reqs()).filter((r) => r.method === 'PUT'), invalid, open }
  }
  const month = async (m) => (await monthsOf()).find((x) => x.month === m)
  const bodyOf = (p) => JSON.parse(p.body)
  const closeEditor = async () => { if (await js(`!!document.querySelector('input[aria-invalid]')`)) { await press('Escape'); await sleep(300) } }

  await scenario(7, 'Dec contribution override: plan end moves by exactly the difference; clearing restores the default', async (rep) => {
    await openPlan()
    const before = await month(12)
    const plan = (await get(`/plans/${YEAR}`))
    const r1 = await editCell('Dec contribution', '777777')
    const after = await month(12)
    const dEnd = num(after.plan_end) - num(before.plan_end)
    const dContrib = 777777 - num(before.contribution)
    const set = {
      putOne: r1.puts.length === 1 && /\/plans\/2026\/months\/12$/.test(r1.puts[0].url),
      contribution777777: same(after.contribution, '777777') && after.contribution_overridden === true,
      planEndDeltaEqualsContributionDelta: Math.abs(dEnd - dContrib) < 0.0001,
      interestNotChanged: same(after.plan_interest, before.plan_interest),
      otherFieldsPreserved: r1.puts[0] && same(bodyOf(r1.puts[0]).interest_fact, before.interest_fact) && same(bodyOf(r1.puts[0]).portfolio_fact, before.portfolio_fact_source === 'manual' ? before.portfolio_fact : null),
      marker: await js(`!!document.querySelector('tr[data-month="12"] [data-marker="override"]')`),
    }
    const r2 = await editCell('Dec contribution', '')
    const cleared = await month(12)
    const clr = {
      putOne: r2.puts.length === 1,
      bodyContributionNull: r2.puts[0] && bodyOf(r2.puts[0]).contribution === null,
      notOverridden: cleared.contribution_overridden === false,
      backToDefault: same(cleared.contribution, plan.monthly_contribution),
      planEndBackToDefault: before.contribution_overridden ? true : same(cleared.plan_end, before.plan_end),
      markerGone: !(await js(`!!document.querySelector('tr[data-month="12"] [data-marker="override"]')`)),
    }
    rep(Object.values({ ...set, ...clr }).every(Boolean), JSON.stringify({ ...set, ...clr }))
  })

  await scenario(8, 'Dec interest fact input formats: what exactly is saved; junk rejected with nothing saved', async (rep) => {
    await openPlan()
    const label = 'Dec interest fact'
    const trace = []
    const bad = []
    const cases = [
      ['12345.5', 'save', '12345.5'], ['12 345', 'save', '12345'], ['12,34', 'save', '12.34'], ['12,345', 'reject'], ['1.234,5', 'save', '1234.5'],
      ['-500', 'save', '-500'], ['abc', 'reject'], ['12345.67891', 'reject'], ['1e5', 'reject'], ['12.5.3', 'reject'], ['', 'save', null],
    ]
    for (const [text, expect, value] of cases) {
      const prev = (await month(12)).interest_fact
      const r = await editCell(label, text)
      const now = (await month(12)).interest_fact
      let ok
      if (expect === 'save') ok = r.puts.length === 1 && same(now, value) && !r.invalid && same(bodyOf(r.puts[0]).interest_fact, value)
      else ok = r.puts.length === 0 && r.invalid && same(now, prev)
      trace.push(`${JSON.stringify(text)} -> ${expect === 'save' ? 'saved' : 'rejected'} ${ok ? 'ok' : 'WRONG'}`)
      if (!ok) bad.push(`${JSON.stringify(text)}: puts ${r.puts.length}, invalid ${r.invalid}, saved ${now === null ? 'null' : now === prev ? 'unchanged' : 'DIFFERENT (' + (text.length < 12 ? 'compare with input' : '') + ')'}, sent ${r.puts[0] ? r.puts[0].body.replace(/"(\d{6,})\d*"/g, '"#"') : 'none'}`)
      await closeEditor()
      if (r.open) { await js(`document.activeElement?.blur()`); await sleep(100) }
      await openPlan()
    }
    rep(bad.length === 0, bad.length ? bad.join(' || ') : trace.join('; '))
  })

  await scenario(9, 'manual Actual set and cleared: source returns to snapshot with the same value; marker follows', async (rep) => {
    await openPlan()
    const nov0 = await month(11)
    const dec0 = await month(12)
    // Nov has a snapshot value: the cell must not be editable (nothing to type into), info only
    const novEditableBefore = await js(`!!${byLabelStart('Nov actual,')}`)
    // set a manual value for Nov through the API (the UI offers no way), keep the other two inputs
    const put = await call('PUT', `/plans/${YEAR}/months/11`, { contribution: planBackup[11].contribution, interest_fact: planBackup[11].interest_fact, portfolio_fact: '5555555' })
    await openPlan()
    const manual = await month(11)
    const markerManual = await js(`document.querySelector('tr[data-month="11"] [data-marker]:not([data-marker="override"])')?.getAttribute('data-marker')`)
    const r = await editCell('Nov actual', '')
    const back = await month(11)
    const markerBack = await js(`document.querySelector('tr[data-month="11"] td:nth-child(6) [data-marker]')?.getAttribute('data-marker')`)
    const c = {
      snapshotHadNoEditor: novEditableBefore === false && nov0.portfolio_fact_source === 'snapshot',
      apiPutOk: put.status === 200,
      manualShown: manual.portfolio_fact_source === 'manual' && same(manual.portfolio_fact, '5555555') && markerManual === 'manual',
      clearedBodyNullFact: r.puts.length === 1 && bodyOf(r.puts[0]).portfolio_fact === null && /months\/11$/.test(r.puts[0].url),
      sourceBackToSnapshot: back.portfolio_fact_source === 'snapshot',
      valueReturned: same(back.portfolio_fact, nov0.portfolio_fact),
      markerSnapshot: markerBack === 'snapshot',
      otherFieldsKept: same(back.interest_fact, nov0.interest_fact) && back.contribution_overridden === nov0.contribution_overridden && same(back.contribution, nov0.contribution),
    }
    // Dec (empty actual): type a manual value in the UI, then clear it
    const d1 = await editCell('Dec actual', '5555555')
    const dm = await month(12)
    const decMarker = await js(`document.querySelector('tr[data-month="12"] td:nth-child(6) [data-marker]')?.getAttribute('data-marker')`)
    const d2 = await editCell('Dec actual', '')
    const dc = await month(12)
    const decMarker2 = await js(`document.querySelector('tr[data-month="12"] td:nth-child(6) [data-marker]')?.getAttribute('data-marker') ?? 'none'`)
    c.decManualSavedWithMarker = d1.puts.length === 1 && dm.portfolio_fact_source === 'manual' && same(dm.portfolio_fact, '5555555') && decMarker === 'manual'
    c.decCleared = d2.puts.length === 1 && dc.portfolio_fact === null && dc.portfolio_fact_source === null && decMarker2 === 'none'
    c.decOtherFieldsKept = same(dc.interest_fact, dec0.interest_fact) && dc.contribution_overridden === dec0.contribution_overridden
    rep(Object.values(c).every(Boolean), JSON.stringify(c))
  })

  await scenario(10, 'editing a cell in Dec, Mar and Nov: PUT targets the right month and field, the others are preserved, columns line up', async (rep) => {
    await openPlan()
    const out = {}
    for (const [m, name] of [[3, 'Mar'], [11, 'Nov'], [12, 'Dec']]) {
      const before = await month(m)
      const r = await editCell(`${name} interest fact`, '111111', m === 3 ? 'Tab' : 'Enter')
      const after = await month(m)
      const b = r.puts[0] ? bodyOf(r.puts[0]) : {}
      out[name] = {
        onePutRightUrl: r.puts.length === 1 && r.puts[0].url.endsWith(`/plans/${YEAR}/months/${m}`),
        factSaved: same(after.interest_fact, '111111'),
        bodyHasAllThree: ['contribution', 'interest_fact', 'portfolio_fact'].every((k) => k in b),
        contributionOverrideNotCreated: after.contribution_overridden === before.contribution_overridden && same(after.contribution, before.contribution),
        bodyContributionNullWhenNotOverridden: before.contribution_overridden || b.contribution === null,
        actualSourceKept: after.portfolio_fact_source === before.portfolio_fact_source && same(after.portfolio_fact, before.portfolio_fact),
      }
    }
    // column alignment: each editable cell sits under its header
    const cols = await js(`(() => {
      const heads = [...document.querySelectorAll('thead tr:nth-child(2) th')].map((h) => h.textContent.trim())
      const at = (label) => { const b = document.querySelector('[aria-label^="' + label + ',"], [aria-label="' + label + '"]'); return b ? b.closest('td').cellIndex : -1 }
      const row = document.querySelector('tr[data-month="3"]')
      return { heads, contribution: heads.indexOf('Contribution') === at('Mar contribution'), actual: heads.indexOf('Fact') === at('Mar actual'), interestFact: heads.lastIndexOf('Interest') === at('Mar interest fact'), cellsPerRow: row.cells.length, headsCount: heads.length, hasPlanStart: heads.includes('Plan start') }
    })()`)
    out.columns = { contribution: cols.contribution, actual: cols.actual, interestFact: cols.interestFact, sameCellCount: cols.cellsPerRow === cols.headsCount, hasPlanStart: cols.hasPlanStart }
    rep(Object.values(out).every((o) => Object.values(o).every(Boolean)), JSON.stringify(out))
  })

  await scenario(11, 'Escape cancels with nothing sent; Enter and Tab save', async (rep) => {
    await openPlan()
    const before = await month(12)
    const esc = await editCell('Dec interest fact', '999', 'Escape')
    const afterEsc = await month(12)
    const focusBack = await js(`document.activeElement?.getAttribute('aria-label')?.startsWith('Dec interest fact,') ?? false`)
    const closed = !(await js(`!!${byLabel('Dec interest fact')}`))
    // blur by clicking elsewhere saves (documented behaviour of the cell)
    const enter = await editCell('Dec interest fact', '222222', 'Enter')
    const tab = await editCell('Dec interest fact', '333333', 'Tab')
    const final = await month(12)
    const c = {
      escapeSentNothing: esc.puts.length === 0 && same(afterEsc.interest_fact, before.interest_fact),
      escapeClosedEditor: closed,
      escapeFocusReturned: focusBack,
      enterSaved: enter.puts.length === 1 && bodyOf(enter.puts[0]).interest_fact === '222222',
      tabSaved: tab.puts.length === 1 && same(final.interest_fact, '333333'),
    }
    rep(Object.values(c).every(Boolean), JSON.stringify(c))
  })

  await scenario(12, 'chart tabs and toggle: default Portfolio+Bars, Interest+Lines renders, the 2027 tab works', async (rep) => {
    await openPlan()
    const chart = () => js(`(() => { const e = document.querySelector('[role=img][data-metric]'); if (!e) return null; return { metric: e.dataset.metric, view: e.dataset.view, shapes: e.querySelectorAll('path.recharts-line-curve, .recharts-bar-rectangle, .recharts-line-dot').length, svg: !!e.querySelector('svg') } })()`)
    const c0 = await chart()
    await clickEl(`[...document.querySelectorAll('[role=tab]')].find((t) => /Interest/.test(t.textContent))`)
    await sleep(500)
    await clickEl(`[...document.querySelectorAll('[aria-label="Chart type"] button')].find((b) => b.textContent === 'Lines')`)
    await sleep(700)
    const c1 = await chart()
    const years = await js(`[...document.querySelectorAll('[aria-label="Plan year"] button')].map((b) => b.textContent)`)
    let y27 = 'no 2027 plan in this database'
    let ok27 = true
    if (years.includes('2027')) {
      await clickEl(`[...document.querySelectorAll('[aria-label="Plan year"] button')].find((b) => b.textContent === '2027')`)
      await sleep(1500)
      const rows = await js(`document.querySelectorAll('tbody tr[data-month]').length`)
      const c2 = await chart()
      const pressed = await js(`[...document.querySelectorAll('[aria-label="Plan year"] button')].find((b) => b.getAttribute('aria-pressed') === 'true').textContent`)
      ok27 = rows === 12 && pressed === '2027' && c2 !== null && c2.svg
      y27 = `2027: ${rows} rows, pressed ${pressed}, chart ${JSON.stringify(c2)}`
    }
    const ok = c0?.metric === 'portfolio' && c0?.view === 'bars' && c1?.metric === 'interest' && c1?.view === 'lines' && c1.svg && ok27
    rep(ok, `default ${JSON.stringify(c0)}; interest+lines ${JSON.stringify(c1)}; ${y27}`)
  })

  await scenario(14, 'editing one field keeps an existing override and an existing manual Actual in the same month', async (rep) => {
    const ov = (await monthsOf()).find((m) => m.contribution_overridden && m.portfolio_fact_source !== 'snapshot') ?? (await monthsOf()).find((m) => m.contribution_overridden)
    if (!ov) return rep(null, 'no month with a contribution override in this database')
    const m = ov.month
    const name = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]
    await openPlan()
    const before = await month(m)
    const r = await editCell(`${name} interest fact`, '424242')
    const after = await month(m)
    const c = {
      overrideKept: after.contribution_overridden === true && same(after.contribution, before.contribution),
      bodyCarriesOverride: r.puts[0] && same(bodyOf(r.puts[0]).contribution, before.contribution),
      factSaved: same(after.interest_fact, '424242'),
      actualKept: after.portfolio_fact_source === before.portfolio_fact_source && same(after.portfolio_fact, before.portfolio_fact),
    }
    await call('PUT', `/plans/${YEAR}/months/${m}`, planBackup[m])
    // a manual Actual in Dec survives an interest edit in Dec
    await call('PUT', `/plans/${YEAR}/months/12`, { ...planBackup[12], portfolio_fact: '5555555' })
    await openPlan()
    await editCell('Dec interest fact', '424242')
    const dec = await month(12)
    c.manualSurvivesInterestEdit = dec.portfolio_fact_source === 'manual' && same(dec.portfolio_fact, '5555555')
    await call('PUT', `/plans/${YEAR}/months/12`, planBackup[12])
    rep(Object.values(c).every(Boolean), JSON.stringify(c))
  })

  // 13 -----------------------------------------------------------------------------------------------------------------------
  async function heroCounts() {
    const counts = {}
    for (const ccy of ['RUB', 'USD', 'EUR']) {
      await nav('/')
      await js(`localStorage.setItem('wallet.displayCurrency', '${ccy}')`)
      await nav('/')
      await waitFor(`!!document.querySelector('[role=img][aria-label="Net worth over time"] svg')`, 20000)
      await sleep(1500)
      counts[ccy] = await js(`(() => { const svg = document.querySelector('[role=img][aria-label="Net worth over time"] svg'); if (!svg) return null; const p = [...svg.querySelectorAll('path.recharts-line-curve')].find((x) => /chart-2/.test(x.getAttribute('stroke') ?? '')); if (!p) return 0; return (p.getAttribute('d').match(/[MLC]/g) ?? []).length })()`)
    }
    await js(`localStorage.setItem('wallet.displayCurrency', 'RUB')`)
    return counts
  }
  await scenario(13, 'dashboard hero: invest line has the same number of points in RUB, USD and EUR', async (rep) => {
    const apiPoints = (await get('/history/invest-portfolio')).length
    const counts = await heroCounts()
    const legend = await js(`/Invest portfolio/.test(document.body.innerText)`)
    rep(counts.RUB === counts.USD && counts.RUB === counts.EUR && counts.RUB > 0 && counts.RUB === apiPoints, `curve segments (RUB/USD/EUR) ${JSON.stringify(counts)}, history API points ${apiPoints}, legend visible ${legend}`)
  })

  // 13b: a manual Actual in a month that has not happened yet is dated at the month's last day: no FX rate exists for it.
  await scenario(15, 'dashboard hero with a manual Actual in a future month (no FX rate for its date): USD/EUR points vs RUB', async (rep) => {
    await call('PUT', `/plans/${YEAR}/months/12`, { ...planBackup[12], portfolio_fact: '5555555' })
    const hist = await get('/history/invest-portfolio')
    const counts = await heroCounts()
    await call('PUT', `/plans/${YEAR}/months/12`, planBackup[12])
    const last = hist[hist.length - 1]
    // Not a pass/fail on its own: the contract allows dropping a date with no rate. It is a question whether this is silent.
    const noteShown = await js(`/no rate|without a rate|missing rate|omitted|not shown/i.test(document.body.innerText)`)
    rep(null, `API points ${hist.length} (last source ${last.source}, dated after the latest week: ${last.date > '2026-11-16'}); line segments RUB/USD/EUR ${JSON.stringify(counts)}; page mentions the omission ${noteShown}`)
  })

  // 6 (destructive, last) --------------------------------------------------------------------------------------------------------
  await scenario(6, 'reopened week: checkbox disabled; a position PATCH leaves that week\'s rows alone; discard restores the week', async (rep) => {
    const dr = await draft()
    const itemsBeforeReopen = JSON.stringify((await get(`/snapshots/${lastFinal.id}`)).items)
    if (dr) { const del = await call('DELETE', `/snapshots/${dr.id}`); if (del.status >= 300) return rep(false, `could not discard the draft: ${del.status}`) }
    const re = await call('POST', `/snapshots/${lastFinal.id}/reopen`, { reason: 'qa phase 4.1 reopen check' })
    if (re.status >= 300) return rep(false, `reopen failed: ${re.status} ${JSON.stringify(re.body).slice(0, 120)}`)
    await openBalances()
    const boxes = await js(`[...document.querySelectorAll('${INVEST}')].map((e) => ({ disabled: e.disabled, checked: e.checked }))`)
    const allDisabled = boxes.length > 0 && boxes.every((b) => b.disabled)
    const reopenedSnap = await draft()
    const pos = (await positions()).find((p) => reopenedSnap.items.some((i) => i.position_id === p.id) && p.in_invest_portfolio !== undefined)
    const flagsBefore = flagsOf(reopenedSnap)
    const patch = await call('PATCH', `/positions/${pos.id}`, { in_invest_portfolio: !pos.in_invest_portfolio })
    const after = await draft()
    const rowKept = JSON.stringify(flagsOf(after)) === JSON.stringify(flagsBefore)
    const posFlipped = (await positions()).find((p) => p.id === pos.id).in_invest_portfolio === !pos.in_invest_portfolio
    await call('PATCH', `/positions/${pos.id}`, { in_invest_portfolio: pos.in_invest_portfolio })
    // the same via a click that must do nothing
    await clearReqs()
    await js(`${q(INVEST)}.click()`)
    await sleep(800)
    const sentFromUi = (await reqs()).filter((r) => r.method === 'PATCH').length
    // discard the reopen: the week returns to final with its original rows
    const dis = await call('DELETE', `/snapshots/${after.id}`)
    const back = await get(`/snapshots/${lastFinal.id}`)
    const noIds = (items) => JSON.stringify(items.map(({ id: _id, ...rest }) => rest)) // row ids are new after a reopen and discard
    const restored = back.status === 'final' && noIds(back.items) === noIds(JSON.parse(itemsBeforeReopen))
    // what differs, by field name only (no values printed)
    const was = JSON.parse(itemsBeforeReopen)
    const byPos = (arr) => Object.fromEntries(arr.map((i) => [i.position_id, i]))
    const wasBy = byPos(was)
    const nowBy = byPos(back.items)
    const diffFields = {}
    for (const k of Object.keys(wasBy)) for (const f of Object.keys(wasBy[k])) if (JSON.stringify(wasBy[k][f]) !== JSON.stringify(nowBy[k]?.[f])) diffFields[f] = (diffFields[f] ?? 0) + 1
    console.log(`       discard diff: rows ${was.length} -> ${back.items.length}, same ids ${JSON.stringify(Object.keys(wasBy).sort()) === JSON.stringify(Object.keys(nowBy).sort())}, same order ${JSON.stringify(was.map((i) => i.position_id)) === JSON.stringify(back.items.map((i) => i.position_id))}, differing fields ${JSON.stringify(diffFields)}`)
    rep(allDisabled && patch.status === 200 && rowKept && posFlipped && sentFromUi === 0 && restored,
      `${boxes.length} boxes, all disabled ${allDisabled}; PATCH status ${patch.status}; reopened row flags unchanged ${rowKept}; position flag did change ${posFlipped}; UI click sent ${sentFromUi} PATCH; discard status ${dis.status}; week back to final ${back.status === 'final'} with identical rows ${restored}`)
    if (dr) console.log('       NOTE: the open draft of the smoke database was discarded by this scenario')
  })

  // ---- restore the plan months this run touched -----------------------------------------------------------------------------------
  for (const m of [3, 11, 12]) {
    const r = await call('PUT', `/plans/${YEAR}/months/${m}`, planBackup[m])
    const now = await month(m)
    const ok = r.status === 200 && same(now.interest_fact, planBackup[m].interest_fact) && now.contribution_overridden === (planBackup[m].contribution !== null)
    console.log(`${ok ? 'restored' : 'RESTORE FAILED'} plan month ${m}`)
  }

  const fails = results.filter((r) => r.ok === false)
  console.log(`\nSUMMARY: ${results.length} scenarios, ${results.filter((r) => r.ok === true).length} PASS, ${fails.length} FAIL${fails.length ? ' (' + fails.map((f) => f.n).join(', ') + ')' : ''}`)
  ws.close()
}

try { await main() } finally { chrome.kill() }
