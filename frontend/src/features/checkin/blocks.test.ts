import { describe, expect, it } from 'vitest'
import { ASSET_CLASS_ORDER } from '@/lib/labels'
import { BLOCKS } from './blocks'

describe('BLOCKS', () => {
  it('covers every asset class exactly once', () => {
    const classes = BLOCKS.flatMap((b) => b.classes)
    expect([...classes].sort()).toEqual([...ASSET_CLASS_ORDER].sort())
    expect(new Set(classes).size).toBe(classes.length)
  })

  it('has unique step ids and no id clash with Rates or Review', () => {
    const ids = BLOCKS.map((b) => b.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).not.toContain('rates')
    expect(ids).not.toContain('review')
  })
})
