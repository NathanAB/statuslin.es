// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { DetailByline } from '@/gallery/detail-byline'

const AUTHOR = { name: 'Octo Cat', username: 'octocat', image: 'https://example.com/octocat.png' }
const SOURCE = { lead: 'source at', label: '0123456', href: 'https://github.com/octocat/mods' }

describe('DetailByline', () => {
  it('renders nothing when there is no fact to show', () => {
    const { container } = render(<DetailByline author={null} source={null} license={null} />)

    expect(container.innerHTML).toBe('')
  })

  it('credits the author alone, with no separator dots', () => {
    render(<DetailByline author={AUTHOR} source={null} license={null} />)

    expect(screen.getByText('by')).toBeTruthy()
    expect(screen.getByRole('link', { name: /@octocat/ }).getAttribute('href')).toBe(
      'https://github.com/octocat',
    )
    expect(screen.queryByText('·')).toBeNull()
  })

  it('spaces facts cleanly without middots that become orphans when wrapped on mobile', () => {
    render(<DetailByline author={AUTHOR} source={SOURCE} license="MIT licence" />)

    expect(screen.queryByText('·')).toBeNull()
    expect(screen.getByRole('link', { name: /@octocat/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: '0123456' })).toBeTruthy()
    expect(screen.getByText('MIT licence')).toBeTruthy()
  })

  it('links the source after its lead words', () => {
    render(<DetailByline author={AUTHOR} source={SOURCE} license={null} />)

    const link = screen.getByRole('link', { name: '0123456' })
    expect(link.getAttribute('href')).toBe(SOURCE.href)
    expect(link.parentElement?.textContent).toBe('source at 0123456')
  })

  it('shows a source with no lead words as the link alone', () => {
    render(
      <DetailByline
        author={AUTHOR}
        source={{ label: 'original source', href: 'https://example.com/x' }}
        license={null}
      />,
    )

    const link = screen.getByRole('link', { name: 'original source' })
    expect(link.parentElement?.textContent).toBe('original source')
  })

  it('keeps the facts in author, source, licence order', () => {
    const { container } = render(
      <DetailByline author={AUTHOR} source={SOURCE} license="MIT licence" />,
    )

    expect(container.textContent?.replace(/\s+/g, ' ')).toBe(
      'by@octocatsource at 0123456MIT licence',
    )
  })
})
