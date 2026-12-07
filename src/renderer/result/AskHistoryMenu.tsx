import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { History, Plus, Trash2 } from 'lucide-react'

import type { AskConversationSummary } from '../../shared'
import { getErrorMessage } from '../lib/errors'

interface AskHistoryMenuProps {
  onOpenConversation: (conversationId: string) => Promise<void>
  onNewConversation: () => Promise<void>
}

/**
 * Header popover listing stored Ask conversations. Clicking one loads it into
 * this window in place; nothing is recreated, so there is no reveal/focus
 * handshake to lose. "新对话" clears the same window back to a fresh chat.
 */
export function AskHistoryMenu({
  onOpenConversation,
  onNewConversation
}: AskHistoryMenuProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<AskConversationSummary[] | null>(null)
  const [error, setError] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    setError('')
    try {
      setItems((await window.textLens.listAskConversations?.()) ?? [])
    } catch (loadError) {
      setError(getErrorMessage(loadError, '无法读取历史对话'))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void refresh()
    setConfirmClear(false)
  }, [open, refresh])

  useEffect(() => {
    if (!open) return
    const closeOnOutside = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', closeOnOutside)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  const openConversation = useCallback((id: string): void => {
    void onOpenConversation(id)
      .then(() => setOpen(false))
      .catch((openError) => {
        setError(getErrorMessage(openError, '无法打开历史对话'))
      })
  }, [onOpenConversation])

  const startNewConversation = useCallback((): void => {
    void onNewConversation()
      .then(() => setOpen(false))
      .catch((newError) => {
        setError(getErrorMessage(newError, '无法新建对话'))
      })
  }, [onNewConversation])

  const deleteConversation = useCallback(async (id: string): Promise<void> => {
    try {
      await window.textLens.deleteAskConversation?.(id)
      setItems((current) => (current ?? []).filter((item) => item.id !== id))
    } catch (deleteError) {
      setError(getErrorMessage(deleteError, '无法删除历史对话'))
    }
  }, [])

  const clearAll = useCallback(async (): Promise<void> => {
    if (!confirmClear) {
      setConfirmClear(true)
      return
    }
    try {
      await window.textLens.clearAskConversations?.()
      setItems([])
      setConfirmClear(false)
    } catch (clearError) {
      setError(getErrorMessage(clearError, '无法清空历史对话'))
    }
  }, [confirmClear])

  return (
    <div className="result-history" ref={rootRef} data-no-drag>
      <button
        className={`icon-button result-history__trigger ${open ? 'is-open' : ''}`}
        type="button"
        aria-label="历史对话"
        title="历史对话"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <History size={14} aria-hidden="true" />
      </button>
      {open && (
        <div
          className="result-history__menu"
          role="menu"
          aria-label="历史对话"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="result-history__head">
            <span>历史对话</span>
            <span className="result-history__privacy">本机明文保存</span>
          </div>
          <div className="result-history__list">
            {error ? (
              <p className="result-history__state" role="alert">{error}</p>
            ) : items === null ? (
              <p className="result-history__state">正在读取…</p>
            ) : items.length === 0 ? (
              <p className="result-history__state">还没有历史对话</p>
            ) : (
              items.map((item) => (
                <div className="result-history__row" key={item.id}>
                  <button
                    className="result-history__open"
                    type="button"
                    role="menuitem"
                    onClick={() => openConversation(item.id)}
                  >
                    <span className="result-history__title" title={item.title}>
                      {item.title || '问 AI 对话'}
                    </span>
                    <span className="result-history__meta">
                      {formatHistoryTime(item.updatedAt)}
                      {item.modelId ? ` · ${item.modelId}` : ''}
                      {` · ${item.turnCount} 轮`}
                      {item.hasImages ? ' · 含图' : ''}
                    </span>
                  </button>
                  <button
                    className="result-history__delete"
                    type="button"
                    aria-label={`删除 ${item.title || '这条对话'}`}
                    title="删除"
                    onClick={() => void deleteConversation(item.id)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="result-history__footer">
            <button
              className="result-history__new"
              type="button"
              onClick={startNewConversation}
            >
              <Plus size={13} aria-hidden="true" />
              新对话
            </button>
            {items !== null && items.length > 0 && (
              <button
                className={`result-history__clear ${confirmClear ? 'is-confirming' : ''}`}
                type="button"
                onClick={() => void clearAll()}
              >
                {confirmClear ? '再点一次清空全部' : '清空历史'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function formatHistoryTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((startOfToday - startOfDate) / 86_400_000)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (days === 0) return `今天 ${time}`
  if (days === 1) return `昨天 ${time}`
  return `${date.getMonth() + 1}月${date.getDate()}日`
}
