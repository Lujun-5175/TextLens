import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AskHistoryMenu } from './AskHistoryMenu'

const listAskConversations = vi.fn()
const openConversation = vi.fn()
const newConversation = vi.fn()
const deleteAskConversation = vi.fn()
const clearAskConversations = vi.fn()

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conversation-1',
    title: '第一问',
    createdAt: '2026-12-05T08:00:00Z',
    updatedAt: '2026-12-05T08:00:00Z',
    providerId: 'openai-compatible',
    modelId: 'model-1',
    turnCount: 2,
    hasImages: false,
    ...overrides
  }
}

beforeEach(() => {
  listAskConversations.mockResolvedValue([
    item(),
    item({ id: 'conversation-2', title: '第二问', turnCount: 4, hasImages: true })
  ])
  openConversation.mockResolvedValue(undefined)
  newConversation.mockResolvedValue(undefined)
  deleteAskConversation.mockResolvedValue(true)
  clearAskConversations.mockResolvedValue(undefined)
  window.textLens = {
    listAskConversations,
    deleteAskConversation,
    clearAskConversations
  } as never
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('AskHistoryMenu', () => {
  it('lists stored conversations and opens one', async () => {
    render(<AskHistoryMenu onOpenConversation={openConversation} onNewConversation={newConversation} />)
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))

    expect(await screen.findByText('第一问')).toBeInTheDocument()
    expect(screen.getByText(/含图/)).toBeInTheDocument()
    expect(screen.getByText(/2 轮/)).toBeInTheDocument()

    fireEvent.click(screen.getByText('第一问'))
    await waitFor(() => {
      expect(openConversation).toHaveBeenCalledWith('conversation-1')
    })
  })

  it('starts a new conversation in the same window', async () => {
    render(
      <AskHistoryMenu
        onOpenConversation={openConversation}
        onNewConversation={newConversation}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '新对话' }))
    await waitFor(() => expect(newConversation).toHaveBeenCalledOnce())
    expect(openConversation).not.toHaveBeenCalled()
  })

  it('offers a new conversation even when the history is empty', async () => {
    listAskConversations.mockResolvedValueOnce([])
    render(
      <AskHistoryMenu
        onOpenConversation={openConversation}
        onNewConversation={newConversation}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    expect(await screen.findByText('还没有历史对话')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '新对话' }))
    await waitFor(() => expect(newConversation).toHaveBeenCalledOnce())
  })

  it('deletes one conversation without opening it', async () => {
    render(<AskHistoryMenu onOpenConversation={openConversation} onNewConversation={newConversation} />)
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '删除 第一问' }))
    await waitFor(() => {
      expect(deleteAskConversation).toHaveBeenCalledWith('conversation-1')
    })
    expect(openConversation).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.queryByText('第一问')).not.toBeInTheDocument()
    })
  })

  it('requires a second click to clear every conversation', async () => {
    render(<AskHistoryMenu onOpenConversation={openConversation} onNewConversation={newConversation} />)
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '清空历史' }))
    expect(clearAskConversations).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '再点一次清空全部' }))
    await waitFor(() => expect(clearAskConversations).toHaveBeenCalledOnce())
    expect(await screen.findByText('还没有历史对话')).toBeInTheDocument()
  })

  it('closes on Escape', async () => {
    render(<AskHistoryMenu onOpenConversation={openConversation} onNewConversation={newConversation} />)
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByText('第一问')).not.toBeInTheDocument()
    })
  })
})
