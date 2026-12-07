// Read-only check of the sticky column header of the check-in grid: the first data row sits directly below the header
// (no overlap, no gap), also after the grid is scrolled a little. Needs an open draft; it never edits anything.
//
//   VITE_API_PROXY_TARGET=<throwaway backend> npx vite --port 5199      node frontend/e2e/phase51-sticky.cdp.mjs [step ...]
//   env: APP_URL (default http://localhost:5199), OUT (screenshot folder, default OS temp dir), CDP_PORT (default 9389)
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const APP = process.env.APP_URL ?? 'http://localhost:5199'
const OUT = process.env.OUT ?? tmpdir()
const PORT = Number(process.env.CDP_PORT ?? 9389)
const STEPS = process.argv.slice(2).length ? process.argv.slice(2) : ['shares', 'cash']
if (APP.includes(':8010')) throw new Error('refusing to touch port 8010')

const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, '--headless=new', '--disable-gpu', '--window-size=1280,900', '--user-data-dir=' + join(tmpdir(), `sticky-${PORT}`), 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let ws
for (let i = 0; i < 50 && !ws; i++) {
  try {
    const page = (await (await fetch(`http://localhost:${PORT}/json`)).json()).find((p) => p.type === 'page')
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl)
  } catch {
    await sleep(200)
  }
}
await new Promise((r) => ws.addEventListener('open', r))
let id = 0
const waiting = new Map()
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data)
  if (msg.id && waiting.has(msg.id)) waiting.get(msg.id)(msg)
})
const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; waiting.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })) })
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.result.value

// For each section: the bottom of its column header row and the top of its first data row, relative to the scroll box.
const probe = `(() => {
  const box = document.querySelector('[data-testid="balances-scroll"]')
  if (!box) return null
  const top = box.getBoundingClientRect().top
  const sec = box.querySelector('section')
  const head = sec.querySelector('thead tr:last-child th')
  const row = sec.querySelector('tbody tr')
  return { boxTop: 0, headTop: Math.round(head.getBoundingClientRect().top - top), headBottom: Math.round(head.getBoundingClientRect().bottom - top), rowTop: Math.round(row.getBoundingClientRect().top - top), scrollTop: box.scrollTop }
})()`

let failed = false
try {
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  for (const step of STEPS) {
    await send('Page.navigate', { url: `${APP}/check-in?step=${step}` })
    let m = null
    for (let i = 0; i < 40 && !m; i++) {
      await sleep(400)
      m = await evaluate(probe)
    }
    if (!m) throw new Error(`no grid on ${step}: is there an open draft?`)
    await sleep(500)
    m = await evaluate(probe)
    const resting = m
    // Scrolled by 30px: the sticky header must stay at the top of the box.
    await evaluate(`document.querySelector('[data-testid="balances-scroll"]').scrollTop = 30`)
    await sleep(200)
    const scrolled = await evaluate(probe)
    // The header's own top: 0 for a single-class step, below the 44px section bar otherwise. The row never starts above the header's bottom.
    const expectTop = step === 'cash' || step === 'debts' ? 44 : 0
    const ok = resting.headTop === expectTop && resting.rowTop >= resting.headBottom - 1 && resting.rowTop <= resting.headBottom + 1 && scrolled.headTop === expectTop
    if (!ok) failed = true
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${step.padEnd(8)} resting ${JSON.stringify(resting)} scrolled ${JSON.stringify(scrolled)}`)
    await evaluate(`document.querySelector('[data-testid="balances-scroll"]').scrollTop = 0`)
    await sleep(200)
    const { result } = await send('Page.captureScreenshot', { format: 'png' })
    const file = join(OUT, `sticky-${step}.png`)
    writeFileSync(file, Buffer.from(result.data, 'base64'))
    console.log('  screenshot', file)
  }
} finally {
  ws.close()
  chrome.kill()
}
process.exit(failed ? 1 : 0)
