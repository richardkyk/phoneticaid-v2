import * as React from 'react'
import { ChevronRight } from 'lucide-react'

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'

interface CollapsibleToolbarProps {
  name: string
  icon?: React.ReactNode | undefined
  children: React.ReactNode
}
export function CollapsibleToolbar(props: CollapsibleToolbarProps) {
  return (
    <Collapsible
      className="group/collapsible overflow-hidden rounded-xl border bg-card/95 shadow-2xs"
      defaultOpen
    >
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-xs font-medium text-card-foreground transition-colors hover:bg-accent/60">
        {props.icon && (
          <span className="text-muted-foreground [&>svg]:size-3.5">
            {props.icon}
          </span>
        )}
        <span>{props.name}</span>
        <ChevronRight className="ml-auto size-3.5 text-muted-foreground transition-transform group-data-[state=open]/collapsible:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="px-3 pt-1 pb-3">{props.children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}
