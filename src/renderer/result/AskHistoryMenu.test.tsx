import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AskHistoryMenu } from './AskHistoryMenu'

const listAskConversations = vi.fn()
const listArchivedAskConversations = vi.fn()
const currentAskConversation = vi.fn()
const openConversation = vi.fn()
const newConversation = vi.fn()
const exportConversation = vi.fn()
const exportAll = vi.fn()
const openArchive = vi.fn()
const deleteAskConversation = vi.fn()
const deleteArchivedAskConversation = vi.fn()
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
  listArchivedAskConversations.mockResolvedValue([])
  currentAskConversation.mockResolvedValue(null)
  openConversation.mockResolvedValue(undefined)
  newConversation.mockResolvedValue(undefined)
  exportConversation.mockResolvedValue('C:/Downloads/single')
  exportAll.mockResolvedValue('C:/Downloads/all')
  openArchive.mockResolvedValue(undefined)
  deleteAskConversation.mockResolvedValue(true)
  deleteArchivedAskConversation.mockResolvedValue(true)
  clearAskConversations.mockResolvedValue(undefined)
  window.textLens = {
    listAskConversations,
    listArchivedAskConversations,
    currentAskConversation,
    deleteAskConversation,
    deleteArchivedAskConversation,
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
    currentAskConversation.mockResolvedValue('conversation-1')
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))

    expect(await screen.findByText('第一问')).toBeInTheDocument()
    expect(screen.getByText(/含图/)).toBeInTheDocument()
    expect(screen.getByText(/2 轮/)).toBeInTheDocument()
    // The record this window updates is marked, so deleting it asks first.
    expect(screen.getByText('当前')).toBeInTheDocument()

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

  it('exports everything and opens the eviction archive folder', async () => {
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '导出全部' }))
    await waitFor(() => expect(exportAll).toHaveBeenCalledOnce())
    expect(await screen.findByText(/已导出到下载目录/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '归档' }))
    expect(await screen.findByText('归档为空')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '打开文件夹' }))
    await waitFor(() => expect(openArchive).toHaveBeenCalledOnce())
  })

  it('requires a second click before deleting a conversation', async () => {
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '删除 第一问' }))
    expect(deleteAskConversation).not.toHaveBeenCalled()
    expect(await screen.findByText('再点一次确认删除')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '确认删除 第一问' }))
    await waitFor(() => {
      expect(deleteAskConversation).toHaveBeenCalledWith('conversation-1')
    })
    expect(openConversation).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.queryByText('第一问')).not.toBeInTheDocument()
    })
  })

  it('warns that deleting the current conversation keeps the window content', async () => {
    currentAskConversation.mockResolvedValue('conversation-1')
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('当前')

    fireEvent.click(screen.getByRole('button', { name: '删除 第一问' }))
    expect(await screen.findByText(/正在当前窗口使用/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认删除 第一问' }))
    await waitFor(() => expect(deleteAskConversation).toHaveBeenCalledOnce())
    expect(await screen.findByText(/继续提问会另存为新对话/)).toBeInTheDocument()
  })

  it('lists archived conversations and deletes one after confirmation', async () => {
    listArchivedAskConversations.mockResolvedValue([
      item({
        id: 'archived-1',
        title: '旧对话',
        updatedAt: '2026-11-01T08:00:00Z',
        turnCount: 6
      })
    ])
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
    await screen.findByText('第一问')

    fireEvent.click(screen.getByRole('button', { name: '归档（1）' }))
    expect(await screen.findByText('旧对话')).toBeInTheDocument()
    expect(screen.getByText(/6 轮/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '删除归档 旧对话' }))
    expect(deleteArchivedAskConversation).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认删除归档 旧对话' }))
    await waitFor(() => {
      expect(deleteArchivedAskConversation).toHaveBeenCalledWith('archived-1')
    })
    await waitFor(() => {
      expect(screen.queryByText('旧对话')).not.toBeInTheDocument()
    })
    expect(await screen.findByText('已删除归档对话')).toBeInTheDocument()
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
