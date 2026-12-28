import * as React from 'react'
import * as deskUI from '../packages/web/state'
import { routeFields, validRoute } from './ssh-route'
import ProfilePicker from '../packages/web/ProfilePicker'
import { Eye, EyeOff, KeyRound, LockKeyhole, Save, Trash2, X } from 'lucide-react'

export default deskUI.view('ssh-profile', ($input, $send) => {
  const props = $input
  const emit = $send
  const modal = deskUI.cell(null)
  const form = deskUI.cell(null)
  const draft = deskUI.cell({})
  const saveHost = deskUI.cell(true)
  const showPassword = deskUI.cell(false)
  const password = deskUI.cell('')
  const key = deskUI.cell('')
  const selectedFile = deskUI.cell('')
  const readingKey = deskUI.cell(false)
  let fileContents = ''
  const passphrase = deskUI.cell('')
  const original = deskUI.cell(null)
  const canRemove = deskUI.cell(false)
  const error = deskUI.cell('')
  let keyRequest = 0
  const jumpSecret = deskUI.cell('')
  const jumpFile = deskUI.cell('')
  const jumpBusy = deskUI.cell(false)
  let jumpContents = ''
  let jumpRequest = 0
  function clearJump() {
    jumpRequest++
    jumpBusy.value = false
    jumpContents = ''
    jumpFile.value = ''
    jumpSecret.value = ''
  }
  async function loadJumpKey(event) {
    const selected = event.target.files?.[0]
    if (!selected) return
    event.target.value = ''
    clearJump()
    if (selected.size > 65535) return report('跳板机私钥文件过大。')
    const request = jumpRequest
    jumpBusy.value = true
    try {
      const data = await selected.text()
      if (request !== jumpRequest || !modal.value.open) return
      if (!data.trim()) return report('跳板机私钥文件为空。')
      jumpContents = data.trim() + '\n'
      jumpFile.value = selected.name
    } catch {
      if (request === jumpRequest) report('跳板机私钥读取失败。')
    } finally {
      if (request === jumpRequest) jumpBusy.value = false
    }
  }
  function report(message) {
    error.value = message
  }
  function clearKey() {
    ++keyRequest
    key.value = ''
    selectedFile.value = ''
    fileContents = ''
    readingKey.value = false
  }
  function resetSecrets() {
    clearKey()
    error.value = ''
    password.value = ''
    passphrase.value = ''
    showPassword.value = false
  }
  function open(profile, saved = true) {
    clearJump()
    original.value = profile
    canRemove.value = !!profile && saved
    resetSecrets()
    draft.value = profile
      ? {
          ...profile,
          jump: profile.jump ? routeFields(profile.jump) : undefined,
        }
      : {
          name: '',
          group: '',
          host: '',
          port: 22,
          username: '',
          auth: 'password',
        }
    saveHost.value = saved
    modal.value.showModal()
  }
  function save(connect) {
    if (!form.value.reportValidity()) return
    const { name, group, host, port, username, auth } = draft.value
    if (!host || !username) return report('请填写主机地址和用户名。')
    if (!/^[\da-z.:-]+$/i.test(host) || /\s/.test(username)) return report('请输入有效的主机和用户名。')
    if (connect && readingKey.value) return report('请等待私钥读取完成。')
    const privateKey = (fileContents || key.value).trim()
    if (connect && !(auth === 'password' ? password.value : privateKey)) {
      return report(auth === 'password' ? '请输入密码。' : '请提供私钥。')
    }
    const jump = draft.value.jump
    if (jump) {
      if (!validRoute(jump)) return report('请检查跳板机信息。')
      if (host.toLowerCase() === jump.host.toLowerCase() && port === jump.port)
        return report('跳板机不能是目标主机本身。')
      if (connect && (jump.auth === 'key' ? !jumpContents : !jumpSecret.value))
        return report('请提供跳板机凭据。')
    }
    // Persist only these explicitly selected public fields.
    const profile = {
      ...(jump ? { jump: routeFields(jump) } : {}),
      id: original.value?.id || crypto.randomUUID(),
      name: name || host,
      group: group || '我的主机',
      host: host.toLowerCase(),
      port,
      username,
      auth,
    }
    if (!connect || saveHost.value) emit('save', profile)
    if (connect) {
      const credentials =
        auth === 'password'
          ? {
              password: password.value,
            }
          : {
              privateKey: privateKey + '\n',
              passphrase: passphrase.value,
            }
      const authForJump = !jump ? {} : {
        jump: {
          ...profile.jump,
          ...(jump.auth === 'key' ? { privateKey: jumpContents, passphrase: jumpSecret.value } : { password: jumpSecret.value }),
        },
      }
      emit('connect', profile, { ...credentials, ...authForJump })
    }
    resetSecrets()
    clearJump()
    modal.value.close()
  }
  async function loadKey(event) {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = ''
    clearKey()
    const request = keyRequest
    if (file.size > 65535) return report('私钥文件过大。')
    readingKey.value = true
    try {
      const content = await file.text()
      if (request !== keyRequest || !modal.value.open || !event.target.isConnected) return
      if (!content.trim()) return report('私钥文件为空。')
      // Keep the uploaded private key out of the DOM and configuration objects.
      fileContents = content
      selectedFile.value = file.name
    } catch {
      if (request === keyRequest) report('私钥读取失败。')
    } finally {
      if (request === keyRequest) readingKey.value = false
    }
  }
  function remove() {
    if (!window.confirm('确定删除“' + original.value.name + '”的连接信息？已打开的会话和信任指纹会保留。'))
      return
    emit('remove', original.value.id)
    modal.value.close()
  }
  deskUI.publish({
    open,
  })
  return () => (
    <>
      <dialog
        {...deskUI.attributeProps($input)}
        ref={deskUI.attach(modal)}
        aria-label={'SSH 连接信息'}
        onClose={() => { resetSecrets(); clearJump() }}
        className={'modal ssh-dialog'}
      >
        <form
          ref={deskUI.attach(form)}
          autoComplete={'off'}
          onSubmit={($event: any) => {
            $event.preventDefault()
            save(true)
          }}
          onInput={($event: any) => {
            error.value = ''
          }}
        >
          <h2>
            {deskUI.text(original.value ? '连接到主机' : '新建连接')} <span className={'spacer'} />
            <button
              title={'关闭'}
              type={'button'}
              className={'icon-btn'}
              onClick={($event: any) => {
                modal.value.close()
              }}
            >
              <X size={18} />
            </button>
          </h2>
          <div className={'ssh-form-row'}>
            <label>
              {'连接名称'}
              <input
                value={draft.value.name ?? ''}
                placeholder={'默认使用主机地址'}
                maxLength={64}
                className={'input'}
                onChange={($event: any) => {
                  draft.value.name = $event.target.value.trim()
                }}
              />
            </label>
            <label>
              {'分组'}
              <input
                value={draft.value.group ?? ''}
                placeholder={'我的主机'}
                maxLength={32}
                list={'ssh-groups'}
                className={'input'}
                onChange={($event: any) => {
                  draft.value.group = $event.target.value.trim()
                }}
              />
            </label>
            <datalist id={'ssh-groups'}>
              {deskUI.entries($input.groups).map(([group], $index0) => (
                <option key={group} value={group} />
              ))}
            </datalist>
          </div>
          <div className={'ssh-form-row'}>
            <label>
              {'主机地址'}
              <input
                autoFocus={true}
                value={draft.value.host ?? ''}
                required={true}
                placeholder={'域名或 IP 地址'}
                maxLength={253}
                className={'input'}
                onChange={($event: any) => {
                  resetSecrets()
                  draft.value.host = $event.target.value.trim()
                }}
              />
            </label>
            <label className={'ssh-port'}>
              {'端口'}
              <input
                type={'number'}
                min={'1'}
                max={'65535'}
                value={draft.value.port ?? ''}
                required={true}
                className={'input mono'}
                onChange={($event: any) => {
                  resetSecrets()
                  draft.value.port = deskUI.numberInput($event.target.value)
                }}
              />
            </label>
          </div>
          <label>
            {'用户名'}
            <input
              value={draft.value.username ?? ''}
              required={true}
              maxLength={128}
              placeholder={'SSH 用户名'}
              className={'input'}
              onChange={($event: any) => {
                resetSecrets()
                draft.value.username = $event.target.value.trim()
              }}
            />
          </label>
          <div className={'ssh-auth'}>
            <button
              type={'button'}
              aria-pressed={draft.value.auth === 'password'}
              onClick={($event: any) => {
                draft.value.auth = 'password'
                resetSecrets()
              }}
            >
              <LockKeyhole size={15} />
              {'密码 '}
            </button>
            <button
              type={'button'}
              aria-pressed={draft.value.auth === 'key'}
              onClick={($event: any) => {
                draft.value.auth = 'key'
                resetSecrets()
              }}
            >
              <KeyRound size={15} />
              {'私钥 '}
            </button>
          </div>
          {draft.value.auth === 'password' ? (
            <label>
              {'密码 '}
              <span className={'ssh-password'}>
                <input
                  type={showPassword.value ? 'text' : 'password'}
                  value={password.value ?? ''}
                  autoComplete={'new-password'}
                  maxLength={4096}
                  placeholder={'连接时输入'}
                  className={'input'}
                  onChange={($event: any) => {
                    password.value = $event.target.value
                  }}
                />
                <button
                  type={'button'}
                  title={'显示或隐藏密码'}
                  className={'icon-btn'}
                  onClick={($event: any) => {
                    $event.preventDefault()
                    showPassword.value = !showPassword.value
                  }}
                >
                  <deskUI.Dynamic as={showPassword.value ? EyeOff : Eye} size={15} />
                </button>
              </span>
            </label>
          ) : (
            <React.Fragment>
              {selectedFile.value ? (
                <div className={'ssh-key-file'}>
                  <KeyRound size={15} />
                  <span className={'truncate'}>{deskUI.text(selectedFile.value)}</span>
                  <span className={'spacer'} />
                  <button type={'button'} title={'移除私钥文件'} onClick={clearKey} className={'icon-btn'}>
                    <X size={15} />
                  </button>
                </div>
              ) : (
                <label>
                  {'私钥文件'}
                  <input type={'file'} onChange={loadKey} />
                </label>
              )}
              {!selectedFile.value ? (
                <label>
                  {'或粘贴私钥'}
                  <textarea
                    disabled={readingKey.value}
                    value={key.value ?? ''}
                    maxLength={65535}
                    spellCheck={'false'}
                    placeholder={'OpenSSH / PEM'}
                    className={'input mono ssh-private'}
                    onChange={($event: any) => {
                      key.value = $event.target.value
                    }}
                  />
                </label>
              ) : null}
              <label>
                {'私钥口令'}
                <input
                  type={'password'}
                  value={passphrase.value ?? ''}
                  autoComplete={'new-password'}
                  maxLength={4096}
                  placeholder={'未加密的私钥可留空'}
                  className={'input'}
                  onChange={($event: any) => {
                    passphrase.value = $event.target.value
                  }}
                />
              </label>
            </React.Fragment>
          )}
          <label className="ssh-save">
            <input type="checkbox" checked={!!draft.value.jump} onChange={event => {
              clearJump()
              draft.value.jump = event.target.checked ? { host: '', port: 22, username: '', auth: 'password' } : undefined
            }} />
            通过 SSH 跳板机连接
          </label>
          {draft.value.jump && <div className="ssh-jump">
            <div className="ssh-form-row">
              <label>跳板机地址
                <input className="input" required maxLength={253} placeholder="域名或 IP"
                  value={draft.value.jump.host} onChange={e => { clearJump(); draft.value.jump.host = e.target.value.trim() }} />
              </label>
              <label className="ssh-port">跳板机端口
                <input className="input mono" required type="number" min={1} max={65535}
                  value={draft.value.jump.port} onChange={e => { clearJump(); draft.value.jump.port = deskUI.numberInput(e.target.value) }} />
              </label>
            </div>
            <label>跳板机用户名
              <input className="input" required maxLength={128} value={draft.value.jump.username}
                onChange={e => { clearJump(); draft.value.jump.username = e.target.value.trim() }} />
            </label>
            <div className="ssh-auth">
              {['password','key'].map(mode => (
                <button key={mode} type="button" aria-pressed={draft.value.jump.auth === mode}
                  onClick={() => { clearJump(); draft.value.jump.auth = mode }}>
                  {mode === 'password' ? '跳板机密码' : '跳板机私钥'}
                </button>
              ))}
            </div>
            {draft.value.jump.auth === 'key' && (
              jumpFile.value ? <div className="ssh-key-file">
                <KeyRound size={15} />
                <span className="truncate">{jumpFile.value}</span>
                <span className="spacer" />
                <button type="button" title="移除跳板机私钥" onClick={clearJump} className="icon-btn"><X size={15} /></button>
              </div> : <label>跳板机私钥文件<input type="file" onChange={loadJumpKey} /></label>
            )}
            <label>{draft.value.jump.auth === 'key' ? '跳板机私钥口令' : '跳板机密码'}
              <input type="password" className="input" autoComplete="new-password" maxLength={4096}
                placeholder="仅本次使用" value={jumpSecret.value} onChange={e => { jumpSecret.value = e.target.value }} />
            </label>
            <small>逐跳核对指纹。跳板机凭据仅用于本次连接。</small>
          </div>}
          {draft.value.auth === 'password' && (
            <ProfilePicker
              kind="shell"
              value={{
                host: draft.value.host,
                port: draft.value.port,
                username: draft.value.username,
                password: password.value,
                name: draft.value.name,
                group: draft.value.group,
                jump: draft.value.jump && routeFields(draft.value.jump),
              }}
              onLoad={(saved) => {
                if (typeof saved.host !== 'string' || !Number.isInteger(saved.port) ||
                    typeof saved.username !== 'string' || typeof saved.password !== 'string' ||
                    typeof saved.name !== 'string' || typeof saved.group !== 'string') throw new Error()
                if (saved.jump != null && !validRoute(saved.jump)) throw new Error()
                clearJump()
                resetSecrets()
                original.value = null
                canRemove.value = false
                saveHost.value = false
                draft.value = {
                  jump: saved.jump && routeFields(saved.jump),
                  name: saved.name,
                  group: saved.group,
                  host: saved.host,
                  port: saved.port,
                  username: saved.username,
                  auth: 'password',
                }
                password.value = saved.password
              }}
            />
          )}
          <label className={'ssh-save'}>
            <input
              type={'checkbox'}
              checked={!!saveHost.value}
              onChange={($event: any) => {
                saveHost.value = $event.target.checked
              }}
            />
            {' 将主机信息加入本地列表（不含登录凭据）'}
          </label>
          {error.value ? (
            <p role={'alert'} className={'ssh-danger'}>
              {deskUI.text(error.value)}
            </p>
          ) : null}
          <div className={'ssh-actions'}>
            {canRemove.value ? (
              <button title={'删除连接'} type={'button'} onClick={remove} className={'icon-btn ssh-danger'}>
                <Trash2 size={16} />
              </button>
            ) : null}
            <span className={'spacer'} />
            <button
              type={'button'}
              className={'btn'}
              onClick={($event: any) => {
                modal.value.close()
              }}
            >
              {'取消'}
            </button>
            <button
              type={'button'}
              className={'btn'}
              onClick={($event: any) => {
                save(false)
              }}
            >
              <Save size={14} />
              {'仅保存'}
            </button>
            <button type={'submit'} disabled={readingKey.value || jumpBusy.value} className={'btn primary'}>
              {'连接'}
            </button>
          </div>
        </form>
      </dialog>
    </>
  )
})
