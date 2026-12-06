import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Link2, MessageCircle, Unlink, X } from 'lucide-react'
import { useAuth } from '../contexts/auth'
import { useDialog } from '../contexts/dialog'
import { supabase } from '../services/auth/supabaseClient'

type ConnectionState = { owner: string; linked: boolean }

export function LineConnectionStatus() {
  const { user } = useAuth()
  const dialog = useDialog()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [state, setState] = useState<ConnectionState | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    setState(null)
    setError('')
    if (!user || !supabase) return () => { active = false }

    void (async () => {
      try {
        const { data } = await supabase.auth.getSession()
        if (data.session?.user.id !== user.id) return
        const response = await fetch('/api/bind-line', {
          headers: { Authorization: `Bearer ${data.session.access_token}` },
          cache: 'no-store',
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || '暫時無法讀取 LINE 連接狀態。')
        if (active) setState({ owner: user.id, linked: result.linked === true })
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : '暫時無法讀取 LINE 連接狀態。')
      }
    })()

    return () => { active = false }
  }, [user])

  useEffect(() => {
    if (!open) return
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  async function refreshStatus() {
    if (!user || !supabase) return
    setBusy(true)
    setError('')
    try {
      const { data } = await supabase.auth.getSession()
      if (data.session?.user.id !== user.id) throw new Error('登入狀態已變更，請重新登入。')
      const response = await fetch('/api/bind-line', {
        headers: { Authorization: `Bearer ${data.session.access_token}` },
        cache: 'no-store',
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || '暫時無法讀取 LINE 連接狀態。')
      setState({ owner: user.id, linked: result.linked === true })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '暫時無法讀取 LINE 連接狀態。')
    } finally {
      setBusy(false)
    }
  }

  async function unlink() {
    if (!user || !await dialog.confirm({
      title: '解除 LINE 連接',
      message: '解除後，LINE 將無法再使用此 TripNeeder 帳號的點數與行程紀錄。確定解除嗎？',
      confirmLabel: '解除連接',
      cancelLabel: '保留連接',
    })) return
    setBusy(true)
    setError('')
    try {
      const { data } = await supabase!.auth.getSession()
      if (data.session?.user.id !== user.id) throw new Error('登入狀態已變更，請重新登入。')
      const response = await fetch('/api/bind-line', {
        method: 'POST',
        headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unbind' }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || '解除失敗，請稍後再試。')
      setState({ owner: user.id, linked: false })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '解除失敗，請稍後再試。')
    } finally {
      setBusy(false)
    }
  }

  if (!user) return null
  const current = state?.owner === user.id ? state : null

  return (
    <div className="line-connection-menu" ref={rootRef}>
      <button
        className={`line-connection-status${current?.linked ? ' is-linked' : ''}`}
        type="button"
        aria-label={current?.linked ? 'LINE 已連接，開啟帳號管理' : 'LINE 帳號管理'}
        aria-expanded={open}
        aria-controls="line-connection-popover"
        onClick={() => setOpen(value => !value)}
      >
        <span className="line-connection-status-icon" aria-hidden="true"><MessageCircle size={15} strokeWidth={2.3} /></span>
        <span className="line-connection-status-copy">
          {current?.linked ? <><Check size={13} strokeWidth={3} /> LINE 已連接</> : <>LINE 帳號</>}
        </span>
        <ChevronDown className="line-connection-chevron" size={14} aria-hidden="true" />
      </button>

      {open ? (
        <section className="line-connection-popover" id="line-connection-popover" aria-label="LINE 帳號管理">
          <div className="line-connection-popover-heading">
            <span className={`line-connection-popover-icon${current?.linked ? ' is-linked' : ''}`} aria-hidden="true">
              {current?.linked ? <Check size={18} strokeWidth={2.8} /> : <Link2 size={18} />}
            </span>
            <div>
              <h2>LINE 帳號</h2>
              <p>{current?.linked ? '已安全連接至此 TripNeeder 帳號' : '連接後即可在 LINE 使用行程助理'}</p>
            </div>
            <button className="line-connection-close" type="button" aria-label="關閉 LINE 帳號選單" onClick={() => setOpen(false)}><X size={17} /></button>
          </div>

          {error ? <p className="line-connection-error" role="alert">{error}</p> : null}
          {!current ? <p className="line-connection-message" role="status">{error ? '連接狀態暫時無法確認。' : '正在確認連接狀態…'}</p> : current.linked ? (
            <>
              <div className="line-connection-success"><Check size={16} /> LINE 已連接</div>
              <button className="line-connection-action line-connection-unlink" type="button" disabled={busy} onClick={() => void unlink()}>
                <Unlink size={16} />{busy ? '處理中…' : '解除 LINE 連接'}
              </button>
            </>
          ) : (
            <>
              <div className="line-connection-message">
                <strong>如何連接</strong>
                <span>請在 LINE 開啟 TripNeeder 官方帳號並傳送訊息，取得專屬連接連結；接著登入並確認連接即可。</span>
              </div>
              <button className="line-connection-action" type="button" disabled={busy} onClick={() => void refreshStatus()}>
                <Link2 size={16} />{busy ? '確認中…' : '重新確認連接狀態'}
              </button>
            </>
          )}
        </section>
      ) : null}
    </div>
  )
}
