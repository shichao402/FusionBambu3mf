import type { KeyboardEvent, ReactNode } from 'react'
import { cn } from '@/lib/cn'

export function SelectableCard(props: {
  selected: boolean
  disabled?: boolean
  onSelect?: () => void
  className?: string
  actions?: ReactNode
  children: ReactNode
}) {
  const interactive = !props.disabled && Boolean(props.onSelect)

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!interactive) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      props.onSelect?.()
    }
  }

  return (
    <div
      role="option"
      aria-selected={props.selected}
      aria-disabled={props.disabled || undefined}
      tabIndex={interactive ? 0 : -1}
      onClick={interactive ? () => props.onSelect?.() : undefined}
      onKeyDown={handleKeyDown}
      className={cn(
        'group rounded-lg border px-2.5 py-2 outline-none transition-colors select-none',
        interactive ? 'cursor-pointer' : 'cursor-default',
        props.selected
          ? 'border-accent/55 bg-panel-hi text-ink'
          : 'border-transparent hover:border-line hover:bg-panel-hi/60',
        'focus-visible:border-accent/70 focus-visible:ring-1 focus-visible:ring-accent/40',
        props.className,
      )}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">{props.children}</div>
        {props.actions && (
          <div
            className="shrink-0"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {props.actions}
          </div>
        )}
      </div>
    </div>
  )
}
