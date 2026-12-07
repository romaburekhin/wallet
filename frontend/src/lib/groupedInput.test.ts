import { describe, expect, it } from 'vitest'
import { deleteAroundSpace, regroupDecision, groupLeading, groupedDecimal, insertedSegment, isCanonical, regroup } from './groupedInput'
import { parseDecimalInput, parseField } from './numberInput'

describe('groupLeading', () => {
  it.each([
    ['', ''],
    ['0', '0'],
    ['999', '999'],
    ['1000', '1 000'],
    ['10000000', '10 000 000'],
    ['-1234', '-1 234'],
    ['-', '-'],
    ['1234,56', '1 234,56'],
    ['1234.56', '1 234.56'],
    ['1234.5678', '1 234.5678'], // nothing after the first separator is touched
    ['1234.', '1 234.'],
    ['.5', '.5'],
    ['1,000,000', '1,000,000'], // the leading run is "1": nothing to group
    ['1,234.567', '1,234.567'],
    ['12345,678', '12 345,678'],
    ['1234567890123456', '1 234 567 890 123 456'],
    ['1 234', '1 234'],
    ['+1234', '+1 234'],
    ['\u22121234', '\u22121 234'],
    ['12345a6 789', '12 345a6 789'], // nothing after the first non-digit is touched, not even spaces
    ['0001234', '0 001 234'], // digits are never stripped
  ])('%j -> %j', (text, grouped) => {
    expect(groupLeading(text)).toBe(grouped)
  })
})

describe('groupedDecimal', () => {
  it('shows an API value grouped, without trailing zeros', () => {
    expect(groupedDecimal('1234567.5000')).toBe('1 234 567.5')
    expect(groupedDecimal('10000000.0000')).toBe('10 000 000')
    expect(groupedDecimal('-45000.0000')).toBe('-45 000')
    expect(groupedDecimal('0.0000')).toBe('0')
    expect(groupedDecimal('1234.12345678')).toBe('1 234.12345678')
  })
  it('always parses back to the same value', () => {
    for (const v of ['1', '12', '123', '1234', '12345', '1234567', '1234567.89', '-1234', '100000000', '1234.12345678']) {
      expect(parseField('qty', groupedDecimal(v).replace('-', '')).ok).toBe(true)
      expect(parseDecimalInput(groupedDecimal(v))).toEqual({ ok: true, value: v })
    }
  })
})

/** Typing key by key: each key goes in at the caret, then the field regroups. */
function typeAll(keys: string, start = { text: '', caret: 0 }) {
  let cur = start
  let userSeparators = 0
  for (const ch of keys) {
    const raw = cur.text.slice(0, cur.caret) + ch + cur.text.slice(cur.caret)
    // What the component does: spaces that may be the user's own pass through untouched.
    const d = regroupDecision(cur.text, raw, userSeparators)
    userSeparators = d.userSeparators
    cur = d.regroup ? regroup(raw, cur.caret + 1) : { text: raw, caret: cur.caret + 1 }
  }
  return cur
}

describe('typing key by key, then the commit parser', () => {
  it.each([
    ['10000000', '10 000 000', '10000000'],
    ['1,000,000', '1,000,000', '1000000'],
    ['1,234.567', '1,234.567', '1234.567'],
    ['12,345.678', '12,345.678', '12345.678'],
    ['1234,56', '1 234,56', '1234.56'],
    ['1234.56', '1 234.56', '1234.56'],
    ['-1234', '-1 234', '-1234'],
    ['1234.12345678', '1 234.12345678', '1234.12345678'],
    ['2,500,000', '2,500,000', '2500000'],
    ['0,5', '0,5', '0.5'],
    ['007', '007', '7'],
  ])('%s shows %s and saves %s', (typed, shown, saved) => {
    const out = typeAll(typed)
    expect(out.text).toBe(shown)
    expect(out.caret).toBe(shown.length)
    expect(parseDecimalInput(out.text)).toEqual({ ok: true, value: saved })
  })

  it.each(['1,000', '1.000', '1,5,3'])('%s stays as typed and the parser reports an error', (typed) => {
    const out = typeAll(typed)
    expect(out.text).toBe(typed)
    expect(parseDecimalInput(out.text).ok).toBe(false)
  })
  it('1,000 is the "could mean" error, with suggestions', () => {
    expect(parseDecimalInput('1,000')).toMatchObject({ ok: false, error: expect.stringMatching(/could mean/) })
  })
  it('never changes a digit, ",", "." or "-": only spaces come and go', () => {
    for (const typed of ['1,234.567', '12,345.678', '-0,5', '1234,56', '1.2.3', '5a', '9999999.1,2']) {
      expect(typeAll(typed).text.replace(/ /g, '')).toBe(typed)
    }
  })
})

const okToRegroup = (prev: string, raw: string) => regroupDecision(prev, raw, 0).regroup

describe('spaces the user typed are never erased', () => {
  // Every one of these is rejected by main's parser. The field must show the text as typed so the parser still rejects it.
  it.each(['1234 56', '5 000 00', '1 2,345,678', '12 34,5', '1 234 56', '12 3456'])('%s typed key by key is not regrouped and does not parse', (typed) => {
    const out = typeAll(typed)
    expect(parseDecimalInput(out.text).ok).toBe(false)
    expect(out.text.replace(/ /g, '')).toBe(typed.replace(/ /g, ''))
  })
  it.each(['5 000 00', '1 2,345,678', '12 34,5', '1234 567', "1234'567"])('%s inserted in one go stays exactly as inserted', (pasted) => {
    expect(okToRegroup('', pasted)).toBe(false)
    expect(parseDecimalInput(pasted).ok).toBe(false)
  })
  it('a stray space stays the user\'s even when the text then looks like the field\'s own grouping', () => {
    // "12 345" is canonical, but the user typed the space after "12": a sixth digit must not regroup it into 123 456.
    const out = typeAll('12 3456')
    expect(out.text).toBe('12 3456')
    expect(regroupDecision('12 345', '12 3456', 1)).toEqual({ regroup: false, userSeparators: 1 })
    expect(regroupDecision('12 345', '12 3456', 0).regroup).toBe(true) // without the memory it would have regrouped
  })
  it('deleting your own space hands the text back to the automatic grouping', () => {
    expect(regroupDecision('1 234', '1 234 ', 0)).toEqual({ regroup: false, userSeparators: 1 })
    expect(regroupDecision('1 234 ', '1 234', 1)).toEqual({ regroup: true, userSeparators: 0 })
    expect(regroupDecision('1 234', '1 2345', 0).regroup).toBe(true)
  })
  it.each(['5 000 00', '12 34', '1 2 3', '12 34,5'])('%s inserted over grouped text stays as inserted (the field\'s removed spaces do not cancel it)', (pasted) => {
    const d = regroupDecision('1 234 567', pasted, 0)
    expect(d.regroup).toBe(false)
    expect(d.userSeparators).toBeGreaterThan(0)
  })
  it('keeps counting: two typed separators need two deletions', () => {
    expect(regroupDecision('5 000 00', '5 000 0', 2)).toEqual({ regroup: false, userSeparators: 2 }) // removed a digit only
    expect(regroupDecision('5 000 00', '5 00000', 2)).toEqual({ regroup: false, userSeparators: 1 })
    expect(regroupDecision('5 00000', '500000', 1)).toEqual({ regroup: true, userSeparators: 0 })
  })
  it('a selection replaced by a separator counts as the user\'s', () => {
    expect(regroupDecision('1 234', '1  34', 0)).toEqual({ regroup: false, userSeparators: 1 })
  })
  it('a pasted number with correct spaces is accepted as inserted', () => {
    expect(okToRegroup('', '1 234,56')).toBe(false) // passes through untouched, and it is already right
    expect(parseDecimalInput('1 234,56')).toEqual({ ok: true, value: '1234.56' })
  })
  it('regroups when there is nothing of the user to erase', () => {
    expect(okToRegroup('1 234', '1 2345')).toBe(true) // typed a digit after the field's own grouping
    expect(okToRegroup('1 234', '1234')).toBe(true)
    expect(okToRegroup('', '1234567')).toBe(true)
    expect(okToRegroup('1234 56', '123456')).toBe(true) // the user removed their space: no separators left
  })
  it('does not regroup after a non-canonical text, or when a separator was inserted', () => {
    expect(okToRegroup('1234 56', '1234 567')).toBe(false)
    expect(okToRegroup('1 234', '1 234 ')).toBe(false)
    expect(okToRegroup('12', '1 2')).toBe(false)
  })
  it('isCanonical and insertedSegment', () => {
    expect(isCanonical('1 234')).toBe(true)
    expect(isCanonical('1234')).toBe(false)
    expect(isCanonical('1234 56')).toBe(false)
    expect(isCanonical('1,234 567')).toBe(true) // only the leading run is ours; the rest is never touched
    expect(insertedSegment('1 234', '1 2 34')).toBe(' ')
    expect(insertedSegment('1 234', '1 34')).toBe('')
    expect(insertedSegment('', '5 000 00')).toBe('5 000 00')
  })
})

describe('regroup and the caret', () => {
  it('keeps the caret after the same characters when a space appears or goes', () => {
    expect(regroup('1 2345', 6)).toEqual({ text: '12 345', caret: 6 })
    expect(regroup('19 234', 2)).toEqual({ text: '19 234', caret: 2 })
    expect(regroup('19234', 2)).toEqual({ text: '19 234', caret: 2 }) // typed a 9 after the 1 of 1 234
    expect(regroup('12345', 1)).toEqual({ text: '12 345', caret: 1 })
    expect(regroup('123 4567', 3)).toEqual({ text: '1 234 567', caret: 4 })
  })
  it('a caret after the leading run moves with the text', () => {
    expect(regroup('1234,5', 6)).toEqual({ text: '1 234,5', caret: 7 })
    expect(regroup('1,2345', 3)).toEqual({ text: '1,2345', caret: 3 })
  })
  it('select-all and type replaces the value', () => {
    expect(regroup('5', 1)).toEqual({ text: '5', caret: 1 })
    expect(regroup('', 0)).toEqual({ text: '', caret: 0 })
  })
  it('editing the leading digit does not strip zeros: 1 050 without its 1 is 050, and a 2 in front gives 2 050', () => {
    expect(regroup(' 050', 0)).toEqual({ text: '050', caret: 0 })
    expect(regroup('2050', 1)).toEqual({ text: '2 050', caret: 1 })
  })
  it('a lone minus and text after the first separator are left alone', () => {
    expect(regroup('-', 1)).toEqual({ text: '-', caret: 1 })
    expect(regroup('1,234 567', 9)).toEqual({ text: '1,234 567', caret: 9 }) // not ours, the parser rejects it
    expect(parseDecimalInput('1,234 567').ok).toBe(false)
  })
  it('very long numbers', () => {
    const digits = '9'.repeat(30)
    const out = regroup(digits, 30)
    expect(out.text.replace(/ /g, '')).toBe(digits)
    expect(out.caret).toBe(out.text.length)
  })
})

describe('deleteAroundSpace', () => {
  it('Backspace right after an auto space deletes the digit before it', () => {
    const edit = deleteAroundSpace('1 234', 2, 2, 'Backspace')!
    expect(regroup(edit.raw, edit.caret)).toEqual({ text: '234', caret: 0 })
    const edit2 = deleteAroundSpace('12 345', 3, 3, 'Backspace')!
    expect(regroup(edit2.raw, edit2.caret)).toEqual({ text: '1 345', caret: 1 })
  })
  it('Delete right before an auto space deletes the digit after it', () => {
    const edit = deleteAroundSpace('1 234', 1, 1, 'Delete')!
    expect(regroup(edit.raw, edit.caret)).toEqual({ text: '134', caret: 1 })
  })
  it('leaves everything else to the browser', () => {
    expect(deleteAroundSpace('1 234', 3, 3, 'Backspace')).toBeNull()
    expect(deleteAroundSpace('1 234', 0, 5, 'Backspace')).toBeNull()
    expect(deleteAroundSpace('1 234', 2, 2, 'Delete')).toBeNull()
    expect(deleteAroundSpace('1,234 567', 7, 7, 'Backspace')).toBeNull() // a space after the first separator is not ours
    expect(deleteAroundSpace('1234 56', 5, 5, 'Backspace')).toBeNull() // the text is not canonical: that space may be the user's own
  })
})
