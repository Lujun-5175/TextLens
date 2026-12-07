import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ContextRing } from './ContextRing'

describe('ContextRing', () => {
  it('opens the compact usage card on click and closes on an outside press', () => {
    render(<ContextRing usedTokens={402_000} limitTokens={1_000_000} source="usage" />)

    expect(screen.queryByTestId('context-popover')).not.toBeInTheDocument()
    const trigger = screen.getByRole('button', { name: '查看上下文容量' })
    expect(trigger).toHaveAttribute(
      'title',
      '上下文容量（按上次请求与当前输入估算）'
    )

    fireEvent.click(trigger)

    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('context-value')).toHaveTextContent('40.2万/100万（40.2%）')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '402000')

    fireEvent.mouseDown(document.body)
    expect(screen.queryByTestId('context-popover')).not.toBeInTheDocument()
  })

  it('clamps an over-limit value and closes on Escape', () => {
    render(<ContextRing usedTokens={1_200_000} limitTokens={1_000_000} />)

    fireEvent.click(screen.getByRole('button', { name: '查看上下文容量' }))
    expect(screen.getByTestId('context-value')).toHaveTextContent('120万/100万（100%）')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1000000')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('context-popover')).not.toBeInTheDocument()
  })
})
