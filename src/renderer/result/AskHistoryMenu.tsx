import { useCallback, useEffect, useId, useRef, useState, type JSX } from 'react'
import { Download, FolderOpen, History, Plus, Trash2 } from 'lucide-react'

import type { AskConversationSummary } from '../../shared'
import { getErrorMessage } from '../lib/errors'

interface AskHistoryMenuProps {
  onOpenConversation: (conversationId: string) => Promise<void>
  onNewConversation: () => Promise<void>
  onExportConversation: (conversationId: string) => Promise<string>
  onExportAll: () => Promise<string>
  onOpenArchive: () => Promise<void>
}

/**
 * Header popover listing stored Ask conversations. Clicking one loads it into
 * this window in place; nothing is recreated, so there is no reveal/focus
 * handshake to lose. "新对话" clears the same window back to a fresh chat.
 * The visible list is capped, but evicted conversations are archived, not
 * deleted; export writes a Markdown copy with its images.
 */
export function AskHistoryMenu({
  onOpenConversation,
  onNewConversation,
  onExportConversation,
  onExportAll,
  onOpenArchive
}: AskHistoryMenuProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<AskConversationSummary[] | null>(null)
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [archiveItems, setArchiveItems] = useState<AskConversationSummary[] | null>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [archiveError, setArchiveError] = useState('')
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState('')
  const [confirmArchiveDeleteId, setConfirmArchiveDeleteId] = useState('')
  const [busy, setBusy] = useState('')
  const archivePanelId = useId()
  const rootRef = useRef<HTMLDivElement | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    setError('')
    setArchiveError('')
    try {
      const [live, current] = await Promise.all([
        (async () => (await window.textLens.listAskConversations?.()) ?? [])(),
        (async () => (
          window.textLens.currentAskConversation
            ? await window.textLens.currentAskConversation()
            : null
        ))()
      ])
      setItems(live)
      setCurrentId(current)
    } catch (loadError) {
      setError(getErrorMessage(loadError, '无法读取历史对话'))
    }
    // The archive is optional and a failure there must not blank the live list.
    try {
      setArchiveItems((await window.textLens.listArchivedAskConversations?.()) ?? [])
    } catch (loadError) {
      setArchiveError(getErrorMessage(loadError, '无法读取归档对话'))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void refresh()
    setConfirmClear(false)
    setConfirmDeleteId('')
    setConfirmArchiveDeleteId('')
    setArchiveOpen(false)
    setBusy('')
    setNotice('')
    setActionError('')
  }, [open, refresh])

  useEffect(() => {
    if (!open) return
    const closeOnOutside = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        // The result window also listens for Escape to close itself. Consume
        // this one in the capture phase so dismissing the popover cannot
        // destroy the window and the unsent draft.
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', closeOnOutside)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [open])

  const openConversation = useCallback((id: string): void => {
    if (busy) return
    setBusy(`open:${id}`)
    setActionError('')
    setNotice('')
    void onOpenConversation(id)
      .then(() => setOpen(false))
      .catch((openError) => {
        setError(getErrorMessage(openError, '无法打开历史对话'))
      })
      .finally(() => setBusy(''))
  }, [busy, onOpenConversation])

  const startNewConversation = useCallback((): void => {
    if (busy) return
    setBusy('new')
    setActionError('')
    setNotice('')
    void onNewConversation()
      .then(() => setOpen(false))
      .catch((newError) => {
        setError(getErrorMessage(newError, '无法新建对话'))
      })
      .finally(() => setBusy(''))
  }, [busy, onNewConversation])

  const deleteConversation = useCallback(async (item: AskConversationSummary): Promise<void> => {
    if (busy) return
    if (confirmDeleteId !== item.id) {
      setConfirmDeleteId(item.id)
      setActionError('')
      setNotice(
        item.id === currentId
          ? '这条对话正在当前窗口使用；再点一次确认删除（窗口内容仍会保留）'
          : '再点一次确认删除'
      )
      return
    }
    setBusy(`delete:${item.id}`)
    setActionError('')
    setNotice('')
    try {
      await window.textLens.deleteAskConversation?.(item.id)
      setItems((current) => (current ?? []).filter((entry) => entry.id !== item.id))
      setArchiveItems((current) => (current ?? []).filter((entry) => entry.id !== item.id))
      setConfirmDeleteId('')
      if (item.id === currentId) {
        setCurrentId(null)
        setNotice('已从历史删除当前对话；窗口里的内容仍保留，继续提问会另存为新对话')
      } else {
        setNotice('已删除对话')
      }
    } catch (deleteError) {
      setActionError(getErrorMessage(deleteError, '无法删除历史对话'))
    } finally {
      setBusy('')
    }
  }, [busy, confirmDeleteId, currentId])

  const deleteArchivedConversation = useCallback(async (item: AskConversationSummary): Promise<void> => {
    if (busy) return
    if (confirmArchiveDeleteId !== item.id) {
      setConfirmArchiveDeleteId(item.id)
      setActionError('')
      setNotice('再点一次确认删除归档')
      return
    }
    setBusy(`archive-delete:${item.id}`)
    setActionError('')
    setNotice('')
    try {
      await window.textLens.deleteArchivedAskConversation?.(item.id)
      setArchiveItems((current) => (current ?? []).filter((entry) => entry.id !== item.id))
      setConfirmArchiveDeleteId('')
      setNotice('已删除归档对话')
    } catch (deleteError) {
      setActionError(getErrorMessage(deleteError, '无法删除归档对话'))
    } finally {
      setBusy('')
    }
  }, [busy, confirmArchiveDeleteId])

  const exportConversation = useCallback(async (id: string): Promise<void> => {
    if (busy) return
    setBusy(`export:${id}`)
    setActionError('')
    setNotice('')
    try {
      await onExportConversation(id)
      setNotice('已导出到下载目录/TextLens-ask-export')
    } catch (exportError) {
      setActionError(getErrorMessage(exportError, '无法导出对话'))
    } finally {
      setBusy('')
    }
  }, [busy, onExportConversation])

  const exportAll = useCallback(async (): Promise<void> => {
    if (busy) return
    setBusy('export-all')
    setActionError('')
    setNotice('')
    try {
      await onExportAll()
      setNotice('已导出到下载目录/TextLens-ask-export')
    } catch (exportError) {
      setActionError(getErrorMessage(exportError, '无法导出全部对话'))
    } finally {
      setBusy('')
    }
  }, [busy, onExportAll])

  const openArchiveFolder = useCallback(async (): Promise<void> => {
    if (busy) return
    setBusy('archive-folder')
    setActionError('')
    try {
      await onOpenArchive()
    } catch (archiveError) {
      setActionError(getErrorMessage(archiveError, '无法打开归档目录'))
    } finally {
      setBusy('')
    }
  }, [busy, onOpenArchive])

  const clearAll = useCallback(async (): Promise<void> => {
    if (busy) return
    if (!confirmClear) {
      setConfirmClear(true)
      return
    }
    setBusy('clear')
    setActionError('')
    setNotice('')
    try {
      await window.textLens.clearAskConversations?.()
      setItems([])
      setArchiveItems([])
      setArchiveOpen(false)
      setConfirmClear(false)
      setConfirmDeleteId('')
      // Every open session was detached natively; the next answer starts a
      // fresh record, so nothing is "current" until then.
      setCurrentId(null)
    } catch (clearError) {
      setActionError(getErrorMessage(clearError, '无法清空历史对话'))
    } finally {
      setBusy('')
    }
  }, [busy, confirmClear])

  return (
    <div className="result-history" ref={rootRef} data-no-drag>
      <button
        className={`icon-button result-history__trigger ${open ? 'is-open' : ''}`}
        type="button"
        aria-label="历史对话"
        title="历史对话"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <History size={14} aria-hidden="true" />
      </button>
      {open && (
        <div
          className="result-history__menu"
          role="dialog"
          aria-label="历史对话"
          aria-busy={busy !== '' || items === null}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="result-history__head">
            <span>历史对话</span>
            <span className="result-history__privacy">本机明文保存</span>
          </div>
          <div className="result-history__list" role="list">
            {error ? (
              <p className="result-history__state" role="alert">{error}</p>
            ) : items === null ? (
              <p className="result-history__state">正在读取…</p>
            ) : items.length === 0 ? (
              <p className="result-history__state">还没有历史对话</p>
            ) : (
              items.map((item) => {
                const current = item.id === currentId
                const confirming = item.id === confirmDeleteId
                const deleting = busy === `delete:${item.id}`
                return (
                  <div
                    className={`result-history__row ${current ? 'is-current' : ''}`}
                    key={item.id}
                    role="listitem"
                  >
                    <button
                      className="result-history__open"
                      type="button"
                      aria-current={current ? 'true' : undefined}
                      disabled={busy !== ''}
                      onClick={() => openConversation(item.id)}
                    >
                      <span className="result-history__title-line">
                        <span className="result-history__title" title={item.title}>
                          {item.title || '问 AI 对话'}
                        </span>
                        {current && <span className="result-history__current">当前</span>}
                      </span>
                      <span className="result-history__meta">
                        {formatHistoryTime(item.updatedAt)}
                        {item.modelId ? ` · ${item.modelId}` : ''}
                        {` · ${item.turnCount} 轮`}
                        {item.hasImages ? ' · 含图' : ''}
                      </span>
                    </button>
                    <button
                      className="result-history__export"
                      type="button"
                      disabled={busy !== ''}
                      aria-label={`导出 ${item.title || '这条对话'}`}
                      title="导出对话（Markdown + 图片）"
                      onClick={() => void exportConversation(item.id)}
                    >
                      <Download size={13} aria-hidden="true" />
                    </button>
                    <button
                      className={`result-history__delete ${confirming ? 'is-confirming' : ''}`}
                      type="button"
                      disabled={busy !== ''}
                      aria-label={confirming
                        ? `确认删除 ${item.title || '这条对话'}`
                        : `删除 ${item.title || '这条对话'}`}
                      title={
                        deleting ? '删除中…'
                          : confirming ? '再点一次确认删除'
                            : current ? '删除当前对话' : '删除'
                      }
                      onClick={() => void deleteConversation(item)}
                    >
                      {confirming ? <span>确认</span> : <Trash2 size={13} aria-hidden="true" />}
                    </button>
                  </div>
                )
              })
            )}
          </div>
          {archiveOpen && (
            <div
              className="result-history__archive-panel"
              id={archivePanelId}
              aria-label="归档对话"
            >
              <div className="result-history__archive-head">
                <span>更早的对话会自动归档到这里</span>
                <button
                  className="result-history__archive-folder"
                  type="button"
                  disabled={busy !== ''}
                  title="在文件管理器中打开归档目录"
                  onClick={() => void openArchiveFolder()}
                >
                  <FolderOpen size={12} aria-hidden="true" />
                  打开文件夹
                </button>
              </div>
              {archiveError ? (
                <p className="result-history__state" role="alert">{archiveError}</p>
              ) : archiveItems === null ? (
                <p className="result-history__state">正在读取…</p>
              ) : archiveItems.length === 0 ? (
                <p className="result-history__state">归档为空</p>
              ) : (
                <div className="result-history__list" role="list">
                  {archiveItems.map((item) => {
                    const confirming = item.id === confirmArchiveDeleteId
                    return (
                      <div
                        className="result-history__row result-history__row--archived"
                        key={item.id}
                        role="listitem"
                      >
                        <div className="result-history__open result-history__open--static">
                          <span className="result-history__title" title={item.title}>
                            {item.title || '问 AI 对话'}
                          </span>
                          <span className="result-history__meta">
                            {formatHistoryTime(item.updatedAt)}
                            {` · ${item.turnCount} 轮`}
                            {item.hasImages ? ' · 含图' : ''}
                          </span>
                        </div>
                        <button
                          className={`result-history__delete ${confirming ? 'is-confirming' : ''}`}
                          type="button"
                          disabled={busy !== ''}
                          aria-label={confirming
                            ? `确认删除归档 ${item.title || '这条对话'}`
                            : `删除归档 ${item.title || '这条对话'}`}
                          title={confirming ? '再点一次确认删除' : '删除归档对话'}
                          onClick={() => void deleteArchivedConversation(item)}
                        >
                          {confirming
                            ? <span>确认</span>
                            : <Trash2 size={13} aria-hidden="true" />}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
          {(actionError || notice) && (
            <p
              className={`result-history__state ${actionError ? '' : 'result-history__notice'}`}
              role={actionError ? 'alert' : 'status'}
            >
              {actionError || notice}
            </p>
          )}
          <div className="result-history__footer">
            <button
              className="result-history__new"
              type="button"
              disabled={busy !== ''}
              onClick={startNewConversation}
            >
              <Plus size={13} aria-hidden="true" />
              新对话
            </button>
            <button
              className="result-history__export-all"
              type="button"
              disabled={items === null || busy !== ''}
              onClick={() => void exportAll()}
            >
              <Download size={13} aria-hidden="true" />
              {busy === 'export-all' ? '导出中…' : '导出全部'}
            </button>
            <button
              className={`result-history__archive ${archiveOpen ? 'is-open' : ''}`}
              type="button"
              disabled={busy !== ''}
              aria-expanded={archiveOpen}
              aria-controls={archivePanelId}
              title="查看或清理归档对话"
              onClick={() => setArchiveOpen((current) => !current)}
            >
              <FolderOpen size={13} aria-hidden="true" />
              {archiveItems && archiveItems.length > 0
                ? `归档（${archiveItems.length}）`
                : '归档'}
            </button>
            {items !== null && (
              <button
                className={`result-history__clear ${confirmClear ? 'is-confirming' : ''}`}
                type="button"
                disabled={busy !== ''}
                title="同时清除归档对话"
                onClick={() => void clearAll()}
              >
                {busy === 'clear'
                  ? '清空中…'
                  : confirmClear ? '再点一次清空全部' : '清空历史'}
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
