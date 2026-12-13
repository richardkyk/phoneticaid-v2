import * as React from 'react'
import { ChevronRight } from 'lucide-react'

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'

interface CollapsibleToolbarProps {
  name: string
  icon?: React.ReactNode | undefined
  children: React.ReactNode
  className?: string
}

/**
 * Grouped Inset section: quiet uppercase label sitting above a rounded card
 * container with hairline dividers between rows.
 */
export function CollapsibleToolbar(props: CollapsibleToolbarProps) {
  return (
    <Collapsible
      className={cn('group/collapsible flex flex-col gap-1.5', props.className)}
      defaultOpen
    >
      <CollapsibleTrigger className="flex w-full items-center gap-1.5 px-2 pt-0.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase transition-colors hover:text-foreground">
        {props.icon && (
          <span className="opacity-75 [&>svg]:size-3">{props.icon}</span>
        )}
        <span>{props.name}</span>
        <ChevronRight className="ml-auto size-3.5 opacity-60 transition-transform group-data-[state=open]/collapsible:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="overflow-hidden rounded-xl border bg-card/95 shadow-2xs">
          {props.children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Consistent inset row inside a Grouped Inset card, separated by hairlines. */
export function SettingRow({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex min-h-[52px] flex-col justify-center border-b border-border/60 px-3.5 py-2.5 last:border-b-0',
        className,
      )}
    >
      {children}
    </div>
  )
}
