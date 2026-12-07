import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { parseDecimalInput } from '@/lib/numberInput'
import { browserDelete, compose, insertAtCaret, insertOver, pasteText, tick, typeKeys, typeOver } from '@/test/typing'
import { GroupedNumberInput } from './GroupedNumberInput'

afterEach(cleanup)

function Harness({ initial = '', onReject = () => {} }: { initial?: string; onReject?: (m: string) => void }) {
  const [text, setText] = useState(initial)
  return <GroupedNumberInput aria-label="amount" value={text} onValueChange={setText} onPasteReject={onReject} />
}

const input = () => screen.getByLabelText('amount') as HTMLInputElement
const caretAt = (n: number) => input().setSelectionRange(n, n)
const saved = () => parseDecimalInput(input().value)

describe('typed key by key', () => {
  it.each([
    ['10000000', '10 000 000', '10000000'],
    ['1,000,000', '1,000,000', '1000000'],
    ['1,234.567', '1,234.567', '1234.567'],
    ['12,345.678', '12,345.678', '12345.678'], // a quantity
    ['1234,56', '1 234,56', '1234.56'],
    ['-1234', '-1 234', '-1234'],
    ['1234.12345678', '1 234.12345678', '1234.12345678'], // 8 decimals
  ])('%s shows %s and saves %s', (typed, shown, plain) => {
    render(<Harness />)
    typeKeys(input(), typed)
    expect(input().value).toBe(shown)
    expect(input().selectionStart).toBe(shown.length)
    expect(saved()).toEqual({ ok: true, value: plain })
  })

  it.each(['1,000', '1.000', '1,5,3', '5a'])('%s stays as typed and does not parse', (typed) => {
    render(<Harness />)
    typeKeys(input(), typed)
    expect(input().value).toBe(typed)
    expect(saved().ok).toBe(false)
  })

  it('1,000 gives the ambiguity error with suggestions', () => {
    render(<Harness />)
    typeKeys(input(), '1,000')
    expect(saved()).toMatchObject({ ok: false, error: expect.stringMatching(/could mean/) })
  })

  it('keeps the caret in place when typing in the middle', () => {
    render(<Harness initial="1 234" />)
    caretAt(1)
    typeKeys(input(), '9')
    expect(input().value).toBe('19 234')
    expect(input().selectionStart).toBe(2)
  })

  it('select-all and type replaces the value', () => {
    render(<Harness initial="1 234 567" />)
    typeOver(input(), '5')
    expect(input().value).toBe('5')
    expect(input().selectionStart).toBe(1)
  })

  it('editing the leading digit keeps every digit: removing the 1 of 1 050 and typing 2 gives 2 050', () => {
    render(<Harness initial="1 050" />)
    caretAt(1)
    browserDelete(input(), 'Backspace')
    expect(input().value).toBe('050')
    expect(input().selectionStart).toBe(0)
    typeKeys(input(), '2')
    expect(input().value).toBe('2 050')
    expect(saved()).toEqual({ ok: true, value: '2050' })
  })

  it('Backspace right after an auto space deletes the digit before it and does not get stuck', () => {
    render(<Harness initial="12 345" />)
    caretAt(3) // 12 |345
    fireEvent.keyDown(input(), { key: 'Backspace' })
    expect(input().value).toBe('1 345')
    expect(input().selectionStart).toBe(1)
  })

  it('Delete right before an auto space deletes the digit after it', () => {
    render(<Harness initial="1 234" />)
    caretAt(1)
    fireEvent.keyDown(input(), { key: 'Delete' })
    expect(input().value).toBe('134')
    expect(input().selectionStart).toBe(1)
  })

  it('Shift+Backspace is a plain Backspace on macOS', () => {
    render(<Harness initial="12 345" />)
    caretAt(3)
    expect(fireEvent.keyDown(input(), { key: 'Backspace', shiftKey: true })).toBe(false) // handled: cancelled
    expect(input().value).toBe('1 345')
  })

  it('Backspace with a modifier (Opt/Cmd) is left to the browser', () => {
    render(<Harness initial="12 345" />)
    caretAt(3)
    expect(fireEvent.keyDown(input(), { key: 'Backspace', altKey: true })).toBe(true) // not cancelled
    expect(fireEvent.keyDown(input(), { key: 'Backspace', metaKey: true })).toBe(true)
    expect(input().value).toBe('12 345')
  })

  it('an ordinary Backspace regroups and keeps the caret', () => {
    render(<Harness initial="1 234 567" />)
    caretAt(5) // 1 234| 567: caret after the 4
    browserDelete(input(), 'Backspace')
    expect(input().value).toBe('123 567')
    expect(input().selectionStart).toBe(3)
  })
})

describe('spaces the user typed or pasted are never erased', () => {
  // Main's parser rejects every one of these as misplaced. The field must leave them as they are, so they stay rejected.
  it.each(['5 000 00', '1 2,345,678', '12 34,5', '1234 567', "1234'567", '1234 56'])('%s pasted is shown as is and does not parse', (pasted) => {
    render(<Harness />)
    expect(pasteText(input(), pasted)).toBe(true)
    expect(input().value).toBe(pasted)
    expect(saved().ok).toBe(false)
  })

  it.each(['1234 56', '5 000 00', '12 3456', '1 234 56'])('%s typed key by key ends in an error, never a number', (typed) => {
    render(<Harness />)
    typeKeys(input(), typed)
    expect(saved().ok).toBe(false)
  })

  it('a space typed after 1 234 is kept: 1234, space, 56 does not become 123 456', () => {
    render(<Harness />)
    typeKeys(input(), '1234')
    expect(input().value).toBe('1 234')
    typeKeys(input(), ' 56')
    expect(input().value).toBe('1 234 56')
    expect(saved().ok).toBe(false)
  })

  it("Backspace next to a space that may be the user's is the browser's plain Backspace", () => {
    render(<Harness />)
    typeKeys(input(), '12 3')
    caretAt(3) // 12 |3
    browserDelete(input(), 'Backspace') // the plain browser edit removes only the space
    expect(input().value).toBe('123')
  })

  it('1234, space, Backspace, 5 gives 12 345: deleting your own space brings the grouping back', () => {
    render(<Harness />)
    typeKeys(input(), '1234 ')
    expect(input().value).toBe('1 234 ')
    browserDelete(input(), 'Backspace')
    expect(input().value).toBe('1 234')
    typeKeys(input(), '5')
    expect(input().value).toBe('12 345')
    expect(saved()).toEqual({ ok: true, value: '12345' })
  })

  it('accepted caveat: typing 1234 567 key by key ends as 1 234 567, which is 1234567', () => {
    render(<Harness />)
    typeKeys(input(), '1234 567')
    expect(input().value).toBe('1 234 567') // the field had already shown 1 234 when the space went in
    expect(saved()).toEqual({ ok: true, value: '1234567' })
  })

  it('the memory of typed separators resets on blur: 12 345 typed by hand, blur, then a digit regroups', () => {
    render(<Harness />)
    typeKeys(input(), '12 3456')
    expect(input().value).toBe('12 3456') // still the user's text while focused
    cleanup()
    render(<Harness />)
    typeKeys(input(), '12 345')
    fireEvent.blur(input())
    typeKeys(input(), '6')
    expect(input().value).toBe('123 456') // without the blur this stays 12 3456
  })

  it('removing the stray space brings the automatic grouping back', () => {
    render(<Harness />)
    typeKeys(input(), '12 3456')
    caretAt(3)
    browserDelete(input(), 'Backspace')
    expect(input().value).toBe('123 456')
    expect(saved()).toEqual({ ok: true, value: '123456' })
  })

  it('a correctly spaced paste is accepted', () => {
    render(<Harness />)
    pasteText(input(), '1 234,56')
    expect(input().value).toBe('1 234,56')
    expect(saved()).toEqual({ ok: true, value: '1234.56' })
  })
})

describe('input method composition', () => {
  // Real Chrome (CDP imeSetComposition + insertText) showed digits inserted twice when the field rewrote the text and caret
  // during composition: 1 234 567 + 9 became 123 456 799. The field must not touch the DOM until composition ends.
  it('composing a digit at the end: nothing is rewritten while composing, no duplication after', async () => {
    render(<Harness initial="1 234 567" />)
    caretAt(9)
    compose(input(), '9')
    expect(input().value).toBe('1 234 5679') // still the browser's text: not regrouped yet
    expect(input().selectionStart).toBe(10)
    await tick()
    expect(input().value).toBe('12 345 679')
    expect(saved()).toEqual({ ok: true, value: '12345679' })
  })

  it('composing a digit in the middle (caret 4) is inserted once', async () => {
    render(<Harness initial="1 234 567" />)
    caretAt(4) // 1 23|4 567
    compose(input(), '9')
    expect(input().value).toBe('1 2394 567')
    await tick()
    expect(input().value).toBe('12 394 567')
    expect(saved()).toEqual({ ok: true, value: '12394567' })
  })

  it('composing 000 in the middle is inserted once: 1230004567, not 1230000000004567', async () => {
    render(<Harness initial="1 234 567" />)
    caretAt(4)
    compose(input(), '000')
    await tick()
    expect(input().value).toBe('1 230 004 567')
    expect(saved()).toEqual({ ok: true, value: '1230004567' })
  })

  it('the caret stays after the composed text', async () => {
    render(<Harness initial="1 234 567" />)
    caretAt(4)
    compose(input(), '9')
    await tick()
    expect(input().selectionStart).toBe(5) // 12 39|4 567: right after the 9
  })

  it('composed text with a separator is handled like an insert: the parser decides', async () => {
    render(<Harness />)
    compose(input(), '1234 56')
    await tick()
    expect(input().value).toBe('1234 56')
    expect(saved().ok).toBe(false)
  })

  it('an empty field: composed digits are grouped once composition ends', async () => {
    render(<Harness />)
    compose(input(), '10000000')
    expect(input().value).toBe('10000000')
    await tick()
    expect(input().value).toBe('10 000 000')
    expect(saved()).toEqual({ ok: true, value: '10000000' })
  })

  it('Backspace during composition is left to the input method', () => {
    render(<Harness initial="12 345" />)
    caretAt(3)
    fireEvent.compositionStart(input())
    expect(fireEvent.keyDown(input(), { key: 'Backspace' })).toBe(true) // not cancelled
    fireEvent.compositionEnd(input())
  })
})

describe('paste in the middle of a number', () => {
  it('pastes a digit mid-number and regroups with the caret after it', () => {
    render(<Harness initial="1 234" />)
    caretAt(1)
    expect(pasteText(input(), '9')).toBe(true)
    expect(input().value).toBe('19 234')
    expect(input().selectionStart).toBe(2)
  })
  it('a rejected paste (line break) changes nothing', () => {
    render(<Harness initial="1 234" />)
    caretAt(1)
    expect(pasteText(input(), '9\n9')).toBe(false)
    expect(input().value).toBe('1 234')
  })
})

describe('inserted in one go (the browser does the insertion, then the field regroups)', () => {
  it.each([
    ['10000000', '10 000 000', '10000000'],
    ['1 234,56', '1 234,56', '1234.56'],
    ['1.234,56', '1.234,56', '1234.56'],
    ['1,000,000', '1,000,000', '1000000'],
    ['1,234.567', '1,234.567', '1234.567'],
    ['1234,56', '1 234,56', '1234.56'],
  ])('%s shows %s and saves %s', (inserted, shown, plain) => {
    render(<Harness />)
    insertAtCaret(input(), inserted)
    expect(input().value).toBe(shown)
    expect(saved()).toEqual({ ok: true, value: plain })
  })

  it('ambiguous text stays visible and does not parse: 1,000 and 1,500', () => {
    render(<Harness />)
    insertAtCaret(input(), '1,500')
    expect(input().value).toBe('1,500')
    expect(saved()).toMatchObject({ ok: false, error: expect.stringMatching(/could mean/) })
  })

  it('an inserted ₽1,250,000.00 is kept as typed and does not parse (never a silent save)', () => {
    render(<Harness />)
    insertAtCaret(input(), '₽1,250,000.00')
    expect(input().value).toBe('₽1,250,000.00')
    expect(saved().ok).toBe(false)
  })

  it('a replacement over a selected value is regrouped as a whole', () => {
    render(<Harness initial="1 000" />)
    insertOver(input(), '1250000,50')
    expect(input().value).toBe('1 250 000,50')
    expect(saved()).toEqual({ ok: true, value: '1250000.5' })
  })

  it('text after the first separator is never touched, spaces included', () => {
    render(<Harness />)
    insertAtCaret(input(), '1,234 567')
    expect(input().value).toBe('1,234 567')
    expect(saved().ok).toBe(false)
  })

  it('rejects a paste with line breaks or tabs with a message; a trailing line break is fine', () => {
    const onReject = vi.fn()
    render(<Harness onReject={onReject} />)
    expect(pasteText(input(), '12\n34')).toBe(false) // cancelled
    expect(pasteText(input(), '12\t34')).toBe(false)
    expect(onReject).toHaveBeenCalledTimes(2)
    expect(onReject).toHaveBeenCalledWith(expect.stringMatching(/line breaks or tabs/), expect.stringMatching(/^12\?34$/))
    expect(pasteText(input(), '1234\r\n')).toBe(true) // goes through
  })

  it('keeps inputMode decimal', () => {
    render(<Harness />)
    expect(input().getAttribute('inputmode')).toBe('decimal')
  })
})

describe('formulas', () => {
  it('leaves a formula exactly as typed, spaces included', () => {
    render(<Harness />)
    typeKeys(input(), '=1234 56+10000')
    expect(input().value).toBe('=1234 56+10000')
  })

  it('does not regroup a misplaced space once the "=" is deleted', () => {
    render(<Harness initial="=1234 56" />)
    caretAt(1)
    browserDelete(input(), 'Backspace')
    expect(input().value).toBe('1234 56')
    expect(saved().ok).toBe(false) // still rejected: the thousands separators are misplaced
  })

  it('groups the digits when a formula without spaces is turned back into a plain number', () => {
    render(<Harness initial="=1234" />)
    caretAt(1)
    browserDelete(input(), 'Backspace')
    expect(input().value).toBe('1 234')
  })
})
