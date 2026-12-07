// Layout check for the check-in steps at a laptop width: no horizontal scroll on the page, the stepper or the grid.
// No dependencies: Node 24 (WebSocket + fetch) and headless Chrome over the DevTools Protocol.
//
//   VITE_USE_MOCKS=true npx vite --port 5199      (in frontend/; the page must be in mock mode)
//   node frontend/e2e/phase51-fit.cdp.mjs
//   env: APP_URL (default http://localhost:5199), WIDTH (default 1280), OUT (screenshot folder, default the OS temp dir),
//        CDP_PORT (default 9388)
//
// It starts a week, which writes: it runs only against the mock API (the page must report window.__WALLET_MOCKS__),
// never against a real backend.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const APP = process.env.APP_URL ?? 'http://localhost:5199'
const WIDTH = Number(process.env.WIDTH ?? 1280)
const OUT = process.env.OUT ?? tmpdir()
const PORT = Number(process.env.CDP_PORT ?? 9388)
if (APP.includes(':8010')) throw new Error('refusing to touch port 8010')

const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, '--headless=new', '--disable-gpu', `--window-size=${WIDTH},900`, '--user-data-dir=' + join(tmpdir(), `fit-${PORT}`), 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const pages = await (await fetch(`http://localhost:${PORT}/json`)).json()
      const page = pages.find((p) => p.type === 'page')
      if (page) return new WebSocket(page.webSocketDebuggerUrl)
    } catch {
      /* not up yet */
    }
    await sleep(200)
  }
  throw new Error('Chrome did not start')
}

const ws = await connect()
await new Promise((r) => ws.addEventListener('open', r))
let id = 0
const waiting = new Map()
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data)
  if (msg.id && waiting.has(msg.id)) waiting.get(msg.id)(msg)
})
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const n = ++id
    waiting.set(n, resolve)
    ws.send(JSON.stringify({ id: n, method, params }))
  })
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.result.value

const clickButton = (label) =>
  evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true })()`)

const measure = () =>
  evaluate(`(() => {
    const doc = document.documentElement
    const stepper = document.querySelector('ol[aria-label="Check-in steps"]')
    const grid = document.querySelector('[data-testid="balances-scroll"]')
    const rects = stepper ? [...stepper.querySelectorAll('li')].map((li) => li.getBoundingClientRect()) : []
    return {
      page: { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth },
      stepper: stepper && { scrollWidth: stepper.scrollWidth, clientWidth: stepper.clientWidth, rows: new Set(rects.map((r) => Math.round(r.top))).size, right: Math.max(...rects.map((r) => r.right)) },
      grid: grid && { scrollWidth: grid.scrollWidth, clientWidth: grid.clientWidth },
    }
  })()`)

async function shot(name) {
  const { result } = await send('Page.captureScreenshot', { format: 'png' })
  const file = join(OUT, name)
  writeFileSync(file, Buffer.from(result.data, 'base64'))
  return file
}

let failed = false
try {
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: `${APP}/check-in` })
  await sleep(1500)
  if ((await evaluate('window.__WALLET_MOCKS__ === true')) !== true) throw new Error('not in mock mode (VITE_USE_MOCKS=true): refusing to click anything')
  if (!(await clickButton('Start week'))) throw new Error('no Start week button: is there a draft already?')
  await sleep(800)
  await clickButton('Continue')
  await sleep(800)
  const steps = ['Bank & Cash', 'Deposits', 'Receivables', 'Shares', 'Bonds', 'Funds', 'Crypto', 'Review']
  for (const [k, label] of steps.entries()) {
    await evaluate(`[...document.querySelectorAll('ol[aria-label="Check-in steps"] button')].find((b) => b.textContent.replace(/^\\d+/, '') === ${JSON.stringify(label)}).click()`)
    await sleep(600)
    const m = await measure()
    const over = m.page.scrollWidth > m.page.clientWidth || (m.stepper && (m.stepper.scrollWidth > m.stepper.clientWidth || m.stepper.rows > 1)) || (m.grid && m.grid.scrollWidth > m.grid.clientWidth)
    if (over) failed = true
    console.log(`${over ? 'FAIL' : 'ok  '} ${label.padEnd(12)} ${JSON.stringify(m)}`)
    if (k === 0 || label === 'Shares' || label === 'Review') console.log('  screenshot', await shot(`checkin-${WIDTH}-${label.replace(/\W+/g, '-').toLowerCase()}.png`))
  }
} finally {
  ws.close()
  chrome.kill()
}
process.exit(failed ? 1 : 0)
