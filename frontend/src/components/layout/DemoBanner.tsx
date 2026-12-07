import { useState } from 'react'
import { useAppState, useRemoveDemo } from '@/api/hooks'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'

/** Slim strip above the page in demo mode (nothing while the mode loads or fails to load). */
export function DemoBanner() {
  const state = useAppState()
  const remove = useRemoveDemo()
  const [open, setOpen] = useState(false)
  if (state.data?.data_mode !== 'demo') return null

  const close = () => {
    if (remove.isPending) return
    setOpen(false)
    remove.reset()
  }
  return (
    <>
      <div className="-mx-4 -mt-4 mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-muted px-4 py-2 text-sm md:-mx-8 md:-mt-8 md:mb-6 md:px-8 lg:-mx-10 lg:-mt-10 lg:px-10">
        <span>You&apos;re looking at demo data.</span>
        <Button variant="outline" onClick={() => setOpen(true)}>
          Remove demo data
        </Button>
      </div>
      <ConfirmDialog
        open={open}
        title="Remove demo data?"
        description="Everything in Wallet is deleted: the demo portfolio, its history, plans and interest, and anything you added. You start with an empty tracker. This cannot be undone."
        confirmLabel="Remove demo data"
        destructive
        pending={remove.isPending}
        error={remove.isError ? remove.error.message : null}
        onConfirm={() => remove.mutate()}
        onClose={close}
      />
    </>
  )
}
