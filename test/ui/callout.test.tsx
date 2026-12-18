// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'
import { Callout } from '@/ui/callout'

describe('Callout', () => {
  it('renders an accessible region labelled by its heading, defaulting to level 3', async () => {
    const { container } = render(
      <Callout title="Heads up" description="Read this first.">
        <p>Body</p>
      </Callout>,
    )

    const region = screen.getByRole('region', { name: 'Heads up' })
    expect(region.getAttribute('data-slot')).toBe('callout')
    expect(screen.getByRole('heading', { level: 3, name: 'Heads up' })).toBeTruthy()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('supports a level 2 heading for top-level page callouts', () => {
    render(<Callout title="Featured" headingLevel={2} />)

    expect(screen.getByRole('region', { name: 'Featured' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Featured' })).toBeTruthy()
  })
})
