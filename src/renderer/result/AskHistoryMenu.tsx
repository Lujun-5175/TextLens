import { useCallback, useEffect, useId, useRef, useState, type JSX } from 'react'
import { Download, FolderOpen, History, Pencil, Pin, Plus, Search, Trash2 } from 'lucide-react'

import type { AskConversationSummary } from '../../shared'
import { getErrorMessage } from '../lib/errors'

interface AskHistoryMenuProps {
  onOpenConversation: (conversationId: string) => Promise<void>
  onRestoreArchivedConversation: (conversationId: string) => Promise<void>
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
  onRestoreArchivedConversation,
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
  const [query, setQuery] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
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
    setQuery('')
    setConfirmClear(false)
    setConfirmDeleteId('')
    setConfirmArchiveDeleteId('')
    setArchiveOpen(false)
    setBusy('')
    setNotice('')
    setActionError('')
    setRenamingId(null)
    setRenameDraft('')
    setRenameBusy(false)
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

  const restoreArchivedConversation = useCallback((id: string): void => {
    if (busy) return
    setBusy(`restore:${id}`)
    setActionError('')
    setNotice('')
    void onRestoreArchivedConversation(id)
      .then(() => setOpen(false))
      .catch((restoreError) => {
        setActionError(getErrorMessage(restoreError, '无法恢复归档对话'))
      })
      .finally(() => setBusy(''))
  }, [busy, onRestoreArchivedConversation])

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

  const togglePinned = useCallback(async (item: AskConversationSummary): Promise<void> => {
    if (busy) return
    const setPinned = window.textLens.setAskConversationPinned
    if (!setPinned) {
      setActionError('当前版本不支持置顶对话')
      return
    }
    setBusy(`pin:${item.id}`)
    setActionError('')
    setNotice('')
    try {
      const updated = await setPinned(item.id, !item.pinned)
      setItems((current) => current?.map((entry) => entry.id === updated.id ? updated : entry) ?? current)
      setArchiveItems((current) => current?.map((entry) => entry.id === updated.id ? updated : entry) ?? current)
      setNotice(updated.pinned ? '已置顶对话；置顶不会被自动归档' : '已取消置顶')
      await refresh()
    } catch (pinError) {
      setActionError(getErrorMessage(pinError, '无法更新置顶状态'))
    } finally {
      setBusy('')
    }
  }, [busy, refresh])

  const beginRename = useCallback((item: AskConversationSummary): void => {
    if (busy) return
    setRenamingId(item.id)
    setRenameDraft(item.title)
    setActionError('')
    setNotice('')
  }, [busy])

  const saveRename = useCallback(async (): Promise<void> => {
    if (!renamingId || renameBusy) return
    const rename = window.textLens.renameAskConversation
    if (!rename) {
      setActionError('当前版本不支持重命名对话')
      return
    }
    setRenameBusy(true)
    setActionError('')
    setNotice('')
    try {
      const updated = await rename(renamingId, renameDraft)
      setItems((current) => current?.map((entry) => entry.id === updated.id ? updated : entry) ?? current)
      setArchiveItems((current) => current?.map((entry) => entry.id === updated.id ? updated : entry) ?? current)
      setRenamingId(null)
      setRenameDraft('')
      setNotice('已重命名对话')
    } catch (renameError) {
      setActionError(getErrorMessage(renameError, '无法重命名对话'))
    } finally {
      setRenameBusy(false)
    }
  }, [renameDraft, renameBusy, renamingId])

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matchesQuery = (item: AskConversationSummary): boolean =>
    normalizedQuery === ''
    || `${item.title} ${item.modelId}`.toLocaleLowerCase().includes(normalizedQuery)
  const visibleItems = items?.filter(matchesQuery) ?? null
  const visibleArchiveItems = archiveItems?.filter(matchesQuery) ?? null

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
          <div className="result-history__search">
            <Search size={13} aria-hidden="true" />
            <input
              className="result-history__search-input"
              type="search"
              aria-label="搜索历史对话"
              placeholder="搜索标题或模型…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {renamingId && (
            <form
              className="result-history__rename"
              onSubmit={(event) => {
                event.preventDefault()
                void saveRename()
              }}
            >
              <input
                className="result-history__rename-input"
                aria-label="对话标题"
                maxLength={80}
                autoFocus
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setRenamingId(null)
                    setRenameDraft('')
                  }
                }}
              />
              <button className="result-history__rename-save" type="submit" disabled={renameBusy}>
                {renameBusy ? '保存中…' : '保存'}
              </button>
              <button
                className="result-history__rename-cancel"
                type="button"
                disabled={renameBusy}
                onClick={() => {
                  setRenamingId(null)
                  setRenameDraft('')
                }}
              >
                取消
              </button>
            </form>
          )}
          <div className="result-history__list" role="list">
            {error ? (
              <p className="result-history__state" role="alert">{error}</p>
            ) : visibleItems === null ? (
              <p className="result-history__state">正在读取…</p>
            ) : items?.length === 0 ? (
              <p className="result-history__state">还没有历史对话</p>
            ) : visibleItems.length === 0 ? (
              <p className="result-history__state">没有匹配的对话</p>
            ) : (
              visibleItems.map((item) => {
                const current = item.id === currentId
                const confirming = item.id === confirmDeleteId
                const deleting = busy === `delete:${item.id}`
                return (
                  <div
                    className={`result-history__row ${current ? 'is-current' : ''} ${item.pinned ? 'is-pinned' : ''}`}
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
                      className={`result-history__pin ${item.pinned ? 'is-pinned' : ''}`}
                      type="button"
                      disabled={busy !== ''}
                      aria-label={item.pinned
                        ? `取消置顶 ${item.title || '这条对话'}`
                        : `置顶 ${item.title || '这条对话'}`}
                      title={item.pinned ? '取消置顶（置顶不会被自动归档）' : '置顶（不会被自动归档）'}
                      onClick={() => void togglePinned(item)}
                    >
                      <Pin size={13} aria-hidden="true" />
                    </button>
                    <button
                      className="result-history__rename-trigger"
                      type="button"
                      disabled={busy !== ''}
                      aria-label={`重命名 ${item.title || '这条对话'}`}
                      title="重命名对话"
                      onClick={() => beginRename(item)}
                    >
                      <Pencil size={13} aria-hidden="true" />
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
              ) : visibleArchiveItems === null ? (
                <p className="result-history__state">正在读取…</p>
              ) : archiveItems?.length === 0 ? (
                <p className="result-history__state">归档为空</p>
              ) : visibleArchiveItems.length === 0 ? (
                <p className="result-history__state">没有匹配的归档</p>
              ) : (
                <div className="result-history__list" role="list">
                  {visibleArchiveItems.map((item) => {
                    const confirming = item.id === confirmArchiveDeleteId
                    return (
                      <div
                        className="result-history__row result-history__row--archived"
                        key={item.id}
                        role="listitem"
                      >
                        <button
                          className="result-history__open"
                          type="button"
                          disabled={busy !== ''}
                          aria-label={`恢复归档 ${item.title || '这条对话'}`}
                          title="恢复到当前窗口"
                          onClick={() => restoreArchivedConversation(item.id)}
                        >
                          <span className="result-history__title" title={item.title}>
                            {item.title || '问 AI 对话'}
                          </span>
                          <span className="result-history__meta">
                            {formatHistoryTime(item.updatedAt)}
                            {` · ${item.turnCount} 轮`}
                            {item.hasImages ? ' · 含图' : ''}
                          </span>
                        </button>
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
