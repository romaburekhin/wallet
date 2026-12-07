// Phase 5 width check: the Shares step at 1280 px after a price refresh, against the mock API (no backend, no real data).
//
//   VITE_USE_MOCKS=true npx vite --port 5190 --strictPort      (in frontend/)
//   node e2e/phase5-grid.cdp.mjs <output-dir>                  (writes balances-light.png and balances-dark.png)
//   env: BASE_URL (default http://localhost:5190), CDP_PORT (default 9355)
//
// Prints the grid's and the page's scrollWidth vs clientWidth (equal = no horizontal scroll) and the origin labels.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const BASE = process.env.BASE_URL ?? 'http://localhost:5190'
const PORT = Number(process.env.CDP_PORT ?? 9355)
const OUT = process.argv[2]
if (!OUT) throw new Error('usage: node e2e/phase5-grid.cdp.mjs <output-dir>')
if (BASE.includes(':8010')) throw new Error('refusing to touch port 8010')

const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, '--window-size=1280,1000', `--user-data-dir=${OUT}/profile`, 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let id = 0
const pending = new Map()
let ws
const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
const js = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value
const click = (label) =>
  js(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true })()`)

try {
  let targets
  for (let i = 0; i < 50; i++) {
    try {
      targets = await (await fetch(`http://localhost:${PORT}/json`)).json()
      if (targets.length) break
    } catch { /* Chrome is still starting */ }
    await sleep(200)
  }
  ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
  await new Promise((r) => (ws.onopen = r))
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d.result)
      pending.delete(d.id)
    }
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false })
  await send('Page.enable')
  await send('Page.navigate', { url: `${BASE}/check-in` })
  await sleep(2500)
  console.log('Start week:', await click('Start week'))
  await sleep(1200)
  console.log('Continue:', await click('Continue'))
  await sleep(1200)
  // Refresh prices lives on the securities steps.
  await js(`[...document.querySelectorAll('ol[aria-label="Check-in steps"] button')].find((b) => b.textContent.replace(/^\\d+/, '') === 'Shares')?.click()`)
  await sleep(800)
  console.log('Refresh prices:', await click('Refresh prices'))
  await sleep(1500)
  // One price typed by hand, to show the "manual" label and "Use auto price".
  await js(`(() => { const i = document.querySelector('[aria-label="Search Corp shares: price"]'); i.focus(); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, '4800'); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })()`)
  await sleep(1500)
  console.log(
    await js(`(() => { const s = document.querySelector('[data-testid="balances-scroll"]'); return JSON.stringify({ grid: [s.scrollWidth, s.clientWidth], page: [document.documentElement.scrollWidth, document.documentElement.clientWidth], labels: [...document.querySelectorAll('[id^="price-origin-"]')].map((e) => e.title) }) })()`),
  )
  // Row heights with the origin labels hidden and shown: the label must not make any priced row taller.
  const heights = `(() => [...document.querySelectorAll('[data-testid="balances-scroll"] tbody tr')].map((r) => [r.querySelector('[data-price-input]') ? 'priced' : 'unpriced', Math.round(r.getBoundingClientRect().height)]))()`
  await js(`document.querySelectorAll('[id^="price-origin-"]').forEach((e) => (e.parentElement.style.display = 'none'))`)
  const without = await js(heights)
  await js(`document.querySelectorAll('[id^="price-origin-"]').forEach((e) => (e.parentElement.style.display = ''))`)
  const withLabels = await js(heights)
  console.log('row heights without labels:', JSON.stringify(without))
  console.log('row heights with labels:   ', JSON.stringify(withLabels))
  console.log('rows taller because of the label (about 6 px accepted):', withLabels.filter((h, i) => h[1] > without[i][1]).length, 'max growth', Math.max(...withLabels.map((h, i) => h[1] - without[i][1])))
  // Every label ends inside its row, and the icon button is what a click on (and 8 px around) its centre reaches.
  console.log(
    'label layout:',
    await js(`(() => {
      const out = { labelsOutsideRow: 0, labels: 0, hit: [] }
      document.querySelectorAll('[id^="price-origin-"]').forEach((l) => {
        out.labels += 1
        if (l.parentElement.getBoundingClientRect().bottom > l.closest('tr').getBoundingClientRect().bottom) out.labelsOutsideRow += 1
        if (l.scrollWidth > l.clientWidth + 1) out.truncated = (out.truncated ?? 0) + 1
      })
      document.querySelectorAll('button[aria-label^="Use auto price for"]').forEach((b) => {
        b.scrollIntoView({ block: 'center' })
        const r = b.getBoundingClientRect()
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2
        const at = (x, y) => { const e = document.elementFromPoint(x, y); return e === b || b.contains(e) }
        out.hit.push({ size: [Math.round(r.width), Math.round(r.height)], centre: at(cx, cy), around: at(cx - 8, cy) && at(cx + 8, cy) && at(cx, cy - 8) && at(cx, cy + 8) })
      })
      return JSON.stringify(out)
    })()`),
  )
  for (const theme of ['light', 'dark']) {
    await js(`document.documentElement.classList.toggle('dark', ${theme === 'dark'})`)
    await sleep(300)
    await js(`document.querySelector('h2').scrollIntoView({ block: 'start' })`)
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${OUT}/balances-${theme}.png`, Buffer.from(shot.data, 'base64'))
  }
} finally {
  chrome.kill()
  process.exit(0)
}
