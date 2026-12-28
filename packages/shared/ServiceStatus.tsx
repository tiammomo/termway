import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { observer } from 'mobx-react-lite'
import * as Tooltip from '@radix-ui/react-tooltip'
import { Activity, CheckCircle2, CircleAlert, Copy, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { version } from '../../package.json'
import { appName, checkService, checkedAt, serviceState, type ServiceState } from './client'
import { observeVisibility } from '../web/visibility'
import './ServiceStatus.module-view.css'

export interface StatusHandle {
  open(): void
}
const labels: Record<ServiceState, string> = {
  online: '本地服务',
  checking: '检查中',
  offline: '服务离线',
  expired: '重新验证',
}
const hints: Record<string, string> = {
  RowVista: '服务重启后请重新连接数据库。',
  Termway: '请手动重连已断开的 SSH 会话。',
}

export default observer(function ServiceStatus({ ref, ...props }: { ref?: Ref<StatusHandle> }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const details = useRef<HTMLDetailsElement>(null)
  const [busy, setBusy] = useState(false)
  const [restored, setRestored] = useState(false)
  const [copied, setCopied] = useState('')
  const [display, setDisplay] = useState('')
  const state: ServiceState = serviceState.value
  const ready = state === 'online'
  const expired = state === 'expired'
  const label = labels[state]
  const host = location.host
  const summary = [appName + ' v' + version, host + ' · ' + state, display].join('\n')
  const open = useCallback(() => {
    setRestored(false)
    setCopied('')
    details.current.open = false
    setDisplay(
      window.innerWidth + ' × ' + window.innerHeight + ' · ' + document.documentElement.dataset.theme,
    )
    dialog.current.showModal()
  }, [])
  useImperativeHandle(ref, () => ({ open }), [open])
  useEffect(() => {
    let timer: number | undefined
    const check = () => {
      if (!dialog.current?.open) void checkService()
    }
    const stop = observeVisibility((visible) => {
      window.clearInterval(timer)
      if (visible) {
        check()
        timer = window.setInterval(check, 45000)
      }
    })
    return () => {
      window.clearInterval(timer)
      stop()
    }
  }, [])
  async function copy() {
    try {
      await navigator.clipboard.writeText(summary)
      setCopied('已复制')
    } catch {
      setCopied('请手动选择并复制')
    }
  }
  async function refresh() {
    setBusy(true)
    setCopied('')
    try {
      const result = await checkService(expired)
      setRestored(expired && result === 'online')
    } finally {
      setBusy(false)
    }
  }
  const Indicator = ready || state === 'checking' ? Activity : CircleAlert
  const StatusIcon = ready ? CheckCircle2 : CircleAlert
  const RefreshIcon = busy ? LoaderCircle : RefreshCw
  return (
    <>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button {...props} aria-label="本地服务状态" className={'service-button ' + state} onClick={open}>
            <Indicator size={14} />
            <span aria-live="polite">{label}</span>
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content sideOffset={6} className="service-tip">
            {label} · {host}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
      {createPortal(
        <dialog
          ref={dialog}
          aria-labelledby="service-title"
          className="modal service-details"
          onClick={(e) => {
            if (e.target === e.currentTarget) dialog.current.close()
          }}
        >
          <div className="title">
            <strong id="service-title">本地服务状态</strong>
            <button className="icon-btn" aria-label="关闭" onClick={() => dialog.current.close()}>
              <X size={16} />
            </button>
          </div>
          <div className={'service-card ' + state}>
            <StatusIcon size={23} />
            <div>
              <b>{ready ? '本机连接正常' : expired ? '本地会话已过期' : label}</b>
              <div className="mono muted">{host}</div>
            </div>
            <div className="spacer" />
            {checkedAt.value && <small className="muted">最近检查 {checkedAt.value}</small>}
          </div>
          {restored && ready ? (
            <p role="status">已重新验证，编辑内容仍在。{hints[appName]}没有自动重发操作。</p>
          ) : (
            <p>
              {state === 'checking'
                ? '正在检查浏览器与本地工作台的连接。'
                : ready
                  ? '检查范围仅限浏览器与本机工作台之间的连接，不会探测远程服务。'
                  : expired
                    ? '确认当前端口运行的是自己的 ' +
                      appName +
                      ' 后重新验证。编辑内容会保留，之前的操作不会重发。'
                    : '请在项目目录启动服务并确认地址与上方一致。恢复连接后再检查当前操作的结果，避免重复提交。'}
            </p>
          )}
          <details ref={details}>
            <summary>查看诊断信息</summary>
            <pre>{summary}</pre>
            <div className="diagnostics">
              <button onClick={copy} className="btn sm">
                <Copy size={13} />
                复制诊断信息
              </button>
              <span role="status">{copied}</span>
            </div>
          </details>
          <div className="actions">
            {expired && (
              <button className="btn" onClick={() => dialog.current.close()}>
                稍后处理
              </button>
            )}
            <button className="btn primary" disabled={busy} onClick={refresh}>
              <RefreshIcon size={14} /> {busy ? '检查中' : expired ? '重新验证' : '重新检查'}
            </button>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  )
})
