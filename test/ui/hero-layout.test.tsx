// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ChoiceGroup } from '@/ui/choice-group'
import { HeroLayout } from '@/ui/hero-layout'

const OPTIONS = [
  { value: 'a', label: 'Line A' },
  { value: 'b', label: 'Line B' },
]

function renderHero() {
  return render(
    <HeroLayout
      heading="Claude Code status lines and mods"
      lead={['A status line is the row under your prompt.']}
      stage={<div data-testid="stage" />}
      picker={
        <>
          <span id="pick">Pick a status line or mod</span>
          <ChoiceGroup
            look="list"
            labelledBy="pick"
            options={OPTIONS}
            value="a"
            onValueChange={() => {}}
          />
        </>
      }
      actions={<button type="button">Copy install prompt</button>}
    />,
  )
}

describe('HeroLayout', () => {
  it('renders the hero immediately with no near-zero opacity entrance delay', () => {
    const { container } = renderHero()
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy()
    expect(screen.getByTestId('stage')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Line A' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy install prompt' })).toBeTruthy()
    expect(container.querySelector('.fade-in-1')).toBeNull()
    expect(container.querySelector('.animate-in')).toBeNull()
  })
})
