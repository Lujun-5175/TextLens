import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AskHistoryMenu } from './AskHistoryMenu'

const listAskConversations = vi.fn()
const openConversation = vi.fn()
const newConversation = vi.fn()
const exportConversation = vi.fn()
const exportAll = vi.fn()
const openArchive = vi.fn()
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
  exportConversation.mockResolvedValue('C:/Downloads/single')
  exportAll.mockResolvedValue('C:/Downloads/all')
  openArchive.mockResolvedValue(undefined)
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

function renderMenu() {
  return render(
    <AskHistoryMenu
      onOpenConversation={openConversation}
      onNewConversation={newConversation}
      onExportConversation={exportConversation}
      onExportAll={exportAll}
      onOpenArchive={openArchive}
    />
  )
}

describe('AskHistoryMenu', () => {
  it('lists stored conversations and opens one', async () => {
    renderMenu()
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
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '新对话' }))
    await waitFor(() => expect(newConversation).toHaveBeenCalledOnce())
    expect(openConversation).not.toHaveBeenCalled()
  })

  it('offers a new conversation even when the history is empty', async () => {
    listAskConversations.mockResolvedValueOnce([])
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    expect(await screen.findByText('还没有历史对话')).toBeInTheDocument()
    // The archive can still hold conversations when the live list is empty;
    // export/clear must remain available for that case.
    expect(screen.getByRole('button', { name: '导出全部' })).not.toBeDisabled()
    expect(screen.getByRole('button', { name: '清空历史' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '新对话' }))
    await waitFor(() => expect(newConversation).toHaveBeenCalledOnce())
  })

  it('exports one conversation as markdown without opening it', async () => {
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '导出 第一问' }))
    await waitFor(() => {
      expect(exportConversation).toHaveBeenCalledWith('conversation-1')
    })
    expect(openConversation).not.toHaveBeenCalled()
    expect(await screen.findByText(/已导出到下载目录/)).toBeInTheDocument()
  })

  it('exports everything and opens the eviction archive', async () => {
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '导出全部' }))
    await waitFor(() => expect(exportAll).toHaveBeenCalledOnce())
    expect(await screen.findByText(/已导出到下载目录/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '归档' }))
    await waitFor(() => expect(openArchive).toHaveBeenCalledOnce())
  })

  it('deletes one conversation without opening it', async () => {
    renderMenu()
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
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '清空历史' }))
    expect(clearAskConversations).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '再点一次清空全部' }))
    await waitFor(() => expect(clearAskConversations).toHaveBeenCalledOnce())
    expect(await screen.findByText('还没有历史对话')).toBeInTheDocument()
  })

  it('closes on Escape', async () => {
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByText('第一问')).not.toBeInTheDocument()
    })
  })
})
