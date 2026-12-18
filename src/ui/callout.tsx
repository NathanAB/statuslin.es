import { type ReactNode, useId } from 'react'

import { cn } from '@/lib/cn'
import { Heading, Text } from '@/ui/text'

// Closed props (docs/frontend-guidelines.md): no `className`. A titled panel in a faint coral
// tint that pulls the eye, with no border: used where a section must not be skipped.
interface CalloutProps {
  title: string
  icon?: ReactNode
  description?: ReactNode
  headingLevel?: 2 | 3
  children?: ReactNode
}

export function Callout({ title, icon, description, headingLevel = 3, children }: CalloutProps) {
  const headingId = useId()
  return (
    <section
      aria-labelledby={headingId}
      data-slot="callout"
      className={cn('rounded-panel bg-primary/8 px-5 py-4.5')}
    >
      <div className={cn('flex items-center gap-2')}>
        {icon ? <span className={cn('text-primary flex')}>{icon}</span> : null}
        <Heading level={headingLevel} id={headingId}>
          {title}
        </Heading>
      </div>
      {description ? (
        <div className={cn('mt-1')}>
          <Text muted size="sm">
            {description}
          </Text>
        </div>
      ) : null}
      {children ? <div className={cn('mt-4')}>{children}</div> : null}
    </section>
  )
}
