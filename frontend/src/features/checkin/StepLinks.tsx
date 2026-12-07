/** "Bank & Cash and Bonds": each name is a link to its step. */
export function StepLinks({ steps, onGo }: { steps: { id: string; label: string }[]; onGo: (id: string) => void }) {
  return steps.map((st, k) => (
    <span key={st.id}>
      {k > 0 && (k === steps.length - 1 ? ' and ' : ', ')}
      <button type="button" className="font-medium text-foreground underline underline-offset-2" onClick={() => onGo(st.id)}>
        {st.label}
      </button>
    </span>
  ))
}
