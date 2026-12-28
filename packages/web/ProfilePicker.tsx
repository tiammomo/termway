import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FolderKey, LockKeyhole, Trash2, X } from 'lucide-react'
import { environments, listProfiles, profileKey, sealProfile, unlockProfile } from './profiles.mjs'
import './profiles.css'

type Picker<T> = { kind: string; value: T; canSave?: boolean; onLoad: (saved: T) => boolean | void }
export default function ProfilePicker<T extends object>({
  kind,
  value,
  canSave = true,
  onLoad,
}: Picker<T>) {
  const [mode, setMode] = useState<'save' | 'load' | null>(null)
  const [entries, update] = useState<any[]>([])
  const [selected, select] = useState('')
  const [busy, pending] = useState(false)
  const [notice, say] = useState('')
  const [failure, fail] = useState('')
  const [removing, remove] = useState(false)
  const modal = useRef<HTMLDialogElement>(null)
  const generation = useRef(0)
  const title = React.useId()
  useEffect(() => {
    if (!mode) return
    const el = modal.current
    el.showModal()
    return () => {
      generation.current++
      el.close()
    }
  }, [mode])
  function close() {
    generation.current++
    setMode(null)
    pending(false)
    remove(false)
    fail('')
  }
  function open(next: 'save' | 'load') {
    say('')
    try {
      const items = listProfiles(localStorage, kind)
      update(items)
      select(items[0]?.id || '')
      setMode(next)
    } catch {
      say('浏览器存储不可用。')
    }
  }
  const active = entries.find((p) => p.id === selected)
  const save = mode === 'save'
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    e.stopPropagation()
    if (busy || (save && !canSave)) return
    const id = ++generation.current
    const form = new FormData(e.currentTarget)
    const phrase = String(form.get('phrase') || '')
    pending(true)
    fail('')
    try {
      if (save) {
        if (phrase !== form.get('again')) throw Error('两次输入的口令不一致。')
        const profile = await sealProfile(
          kind,
          String(form.get('label')),
          String(form.get('env')),
          value,
          phrase,
        )
        if (id !== generation.current) return
        if (listProfiles(localStorage, kind).length >= 40) throw Error('每个工具最多 40 份配置。')
        localStorage.setItem(profileKey(profile.id), JSON.stringify(profile))
        say('已加密保存')
      } else if (removing) {
        localStorage.removeItem(profileKey(active.id))
        say('已移除本地配置')
      } else {
        const data = await unlockProfile(active, kind, phrase)
        if (id !== generation.current) return
        if (onLoad(data as T) === false) {
          fail('配置与当前请求目标或环境不匹配，未回填。')
          pending(false)
          return
        }
        say('已回填 · ' + active.env + ' / ' + active.name)
      }
      close()
    } catch (error) {
      if (id === generation.current) {
        fail(
          save
            ? error instanceof DOMException
              ? '保存失败，请检查浏览器存储。'
              : error.message
            : removing
              ? '删除失败，请检查浏览器存储。'
              : '口令错误或配置已损坏。',
        )
        pending(false)
      }
    }
  }
  return (
    <div className="mp-profile">
      <button type="button" onClick={() => open('load')}>
        <FolderKey size={14} />
        连接配置
      </button>
      <button type="button" disabled={!canSave} onClick={() => open('save')}>
        <LockKeyhole size={14} />
        加密保存
      </button>
      {notice && <small role="status">{notice}</small>}
      {mode &&
        createPortal(
          <dialog
            className="mp-vault"
            ref={modal}
            aria-labelledby={title}
            onCancel={(e) => {
              e.preventDefault()
              e.stopPropagation()
              close()
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <form autoComplete="off" onSubmit={submit}>
              <header>
                <LockKeyhole size={18} />
                <h2 id={title}>{save ? '加密保存连接' : removing ? '删除本地配置' : '载入连接配置'}</h2>
                <button type="button" aria-label="关闭连接配置" onClick={close}>
                  <X size={17} />
                </button>
              </header>
              {save ? (
                <>
                  <label>
                    项目或配置名
                    <input name="label" required maxLength={48} placeholder="例如 订单服务" />
                  </label>
                  <label>
                    环境
                    <select name="env">
                      {environments.map((item) => (
                        <option key={item}>{item}</option>
                      ))}
                    </select>
                  </label>
                  <p>
                    连接参数和密码加密保存在当前浏览器。名称和环境可见，请勿在名称中填写密码。忘记口令无法恢复。
                  </p>
                </>
              ) : active ? (
                <>
                  <label>
                    已保存的配置
                    <select
                      disabled={busy || removing}
                      value={selected}
                      onChange={(e) => {
                        select(e.target.value)
                        fail('')
                      }}
                    >
                      {entries.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.env} / {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>
                    {removing
                      ? '此操作无法撤销，不影响远端服务。'
                      : '解锁后回填当前表单。请核对环境和地址，再手动发起连接。'}
                  </p>
                </>
              ) : (
                <p>还没有连接配置。填写连接信息后，点击「加密保存」。</p>
              )}
              {(save || active) && !removing && (
                <label>
                  解锁口令
                  <input
                    name="phrase"
                    type="password"
                    required
                    minLength={12}
                    maxLength={256}
                    autoComplete="new-password"
                    placeholder="至少 12 个字符，建议使用独立口令"
                  />
                </label>
              )}
              {save && (
                <label>
                  确认口令
                  <input
                    type="password"
                    required
                    name="again"
                    autoComplete="new-password"
                    maxLength={256}
                  />
                </label>
              )}
              {failure && <p role="alert">{failure}</p>}
              <footer>
                {!save && active && !removing && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      remove(true)
                      fail('')
                    }}
                  >
                    <Trash2 size={14} />
                    删除
                  </button>
                )}
                <button type="button" onClick={close}>
                  取消
                </button>
                {(save || active) && (
                  <button type="submit" disabled={busy || (save && !canSave)}>
                    {busy ? '处理中…' : save ? '保存配置' : removing ? '确认删除' : '解锁并回填'}
                  </button>
                )}
              </footer>
            </form>
          </dialog>,
          document.body,
        )}
    </div>
  )
}
