import { Fragment } from 'react'

/** A signed money amount as the server writes it into messages: "-₽1,235", "+₽150,000", "$12.50". */
const AMOUNT = /([+\-−]?\p{Sc}\d[\d,]*(?:\.\d+)?)/gu

/**
 * An issue message from the server with every amount kept on one line: the sign, the currency symbol and the digits
 * never break apart ("changed by +" / "₽50,000"). The text itself is unchanged.
 */
export function IssueMessage({ text }: { text: string }) {
  const parts = text.split(AMOUNT)
  return (
    <>
      {parts.map((part, i) =>
        // split() with a capture group puts the matches at the odd indexes.
        i % 2 === 1 ? (
          <span key={i} className="whitespace-nowrap" data-amount>
            {part}
          </span>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  )
}
