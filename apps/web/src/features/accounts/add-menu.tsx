import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronDown } from 'lucide-react'
import { m } from '#/shared/i18n'
import { Button } from '#/shared/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#/shared/ui/dropdown-menu'
import { AddCashWalletDialog } from './add-dialogs'

/** The one place to add from. With `productId` it adds inside that product, so only what fits in it. */
export function AddMenu({ productId }: { productId?: string }) {
  const [addingCash, setAddingCash] = useState(false)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            {m.accounts_add_menu()}
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!productId && (
            <DropdownMenuItem asChild>
              <Link to="/accounts/new">{m.accounts_add_bank_account()}</Link>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem asChild>
            <Link to="/accounts/new-card" search={{ productId }}>
              {m.accounts_add_card()}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/accounts/new-pocket" search={{ productId }}>
              {m.accounts_add_pocket()}
            </Link>
          </DropdownMenuItem>
          {!productId && <DropdownMenuItem onSelect={() => setAddingCash(true)}>{m.accounts_add_cash()}</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {!productId && <AddCashWalletDialog open={addingCash} onOpenChange={setAddingCash} />}
    </>
  )
}
