import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { ThemeProvider } from './ThemeProvider'

const THEMES = ['light', 'dark', 'classic'] as const

describe('theme blocks in index.css', () => {
  const css = readFileSync('src/index.css', 'utf8')
  const block = (name: string) => {
    const m = css.match(new RegExp(`\\[data-mode='${name}'\\]\\s*\\{([^}]*)\\}`))
    expect(m, `block for ${name}`).not.toBeNull()
    return m![1]
  }
  const tokens = (body: string) => [...body.matchAll(/(--[\w-]+)\s*:/g)].map((x) => x[1]).sort()

  it('defines the same set of custom properties in light, dark and classic', () => {
    const [light, dark, classic] = THEMES.map((t) => tokens(block(t)))
    expect(light.length).toBeGreaterThan(20)
    expect(dark).toEqual(light)
    expect(classic).toEqual(light)
  })

  it('classic is a light colour scheme', () => {
    expect(block('classic')).toMatch(/color-scheme:\s*light/)
  })
})

describe('the no-flash script in index.html agrees with ThemeProvider', () => {
  const html = readFileSync('index.html', 'utf8')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]

  let systemDark = false
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: systemDark,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia
    localStorage.clear()
    delete document.documentElement.dataset.mode
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const stored: [string, string | null | 'throw'][] = [
    ['null', null],
    ['light', 'light'],
    ['dark', 'dark'],
    ['classic', 'classic'],
    ['system', 'system'],
    ['garbage', 'neon'],
    ['throwing getItem', 'throw'],
  ]

  function arrange(value: string | null | 'throw') {
    if (value === 'throw') {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('blocked')
      })
    } else if (value !== null) {
      localStorage.setItem('wallet.mode', value)
    }
  }

  for (const [label, value] of stored) {
    for (const os of ['light', 'dark']) {
      it(`stored ${label}, OS ${os}`, () => {
        systemDark = os === 'dark'
        arrange(value)
        new Function(script)()
        const fromScript = document.documentElement.dataset.mode
        expect(fromScript).toBeTruthy()

        delete document.documentElement.dataset.mode
        render(
          <ThemeProvider>
            <div />
          </ThemeProvider>,
        )
        expect(document.documentElement.dataset.mode).toBe(fromScript)
      })
    }
  }
})
