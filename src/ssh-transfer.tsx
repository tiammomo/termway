import * as React from 'react'
import { FileUp, LoaderCircle, ShieldCheck, Upload } from 'lucide-react'
import { confirmationTimeout, formatBytes, joinPath, transferProgress, transferLimit, transferTimeout, validName } from './ssh-files.js'
import './ssh-transfer.css'

type Upload = {
  id: string
  path: string
  file: File
  ticket?: string
  started?: number
  drawn?: number
  offset: number
  phase: 'prepare' | 'confirm' | 'sending' | 'publishing'
}
type Props = {
  directory: string
  address: string
  active: boolean
  disabled: boolean
  send: (message: object) => boolean
  error: (message: string) => void
  busyChange: (busy: boolean) => void
  complete: (name: string, warning?: string) => void
  ref?: React.Ref<{ receive: (value: any) => boolean }>
}

// A File stays in this mounted tab. Read exactly the block requested by Go
// after the preceding write was acknowledged. No persistent transfer queue.
export default function UploadButton({ active, disabled, directory, address, send, complete, error, busyChange, ref }: Props) {
  const picker = React.useRef<HTMLInputElement>(null)
  const dialog = React.useRef<HTMLDialogElement>(null)
  const pending = React.useRef<Upload | null>(null)
  const timer = React.useRef<number>(undefined)
  const [view, setView] = React.useState<Upload | null>(null)
  const title = React.useId()
  const [minimized, minimize] = React.useState(false)
  const open = !!view && !minimized

  function update(job: Upload) {
    pending.current = job
    setView({ ...job })
  }

  function close(cancel = true) {
    const job = pending.current
    window.clearTimeout(timer.current)
    pending.current = null
    setView(null)
    minimize(false)
    busyChange(false)
    if (cancel && job) send({ type: 'files', action: 'cancel', id: job.id })
  }
  function fail(message: string) {
    close()
    error(message)
  }
  function startTimer(job: Upload) {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      if (pending.current === job) fail(job.phase === 'confirm' ? '确认已超时，请重新选择文件。' : '上传等待超时。请刷新目录核对文件。')
    }, (job.phase === 'sending' ? transferTimeout : confirmationTimeout) + 3000)
  }

  React.useLayoutEffect(() => {
    const node = dialog.current
    if (!open || !node) return
    node.showModal()
    return () => node.close()
  }, [open])

  React.useEffect(() => {
    if (!active && pending.current) {
      if (pending.current.phase === 'prepare' || pending.current.phase === 'confirm') close()
      else minimize(true)
    }
  }, [active])

  React.useEffect(() => () => {
    const job = pending.current
    window.clearTimeout(timer.current)
    pending.current = null
    if (job) send({ type: 'files', action: 'cancel', id: job.id })
  }, [send])

  function begin(file: File) {
    if (!file || pending.current || !active || disabled || !directory) return
    if (file.size > transferLimit) return error('单个文件不能超过 1 GiB。')
    if (!validName(file.name)) return error('文件名包含路径或不可见字符，请重命名。')
    const job: Upload = { id: crypto.randomUUID(), path: directory, file, offset: 0, phase: 'prepare' }
    update(job)
    startTimer(job)
    if (!send({
      type: 'files', action: 'prepare', id: job.id, path: job.path,
      transfer: { name: file.name, size: file.size },
    })) fail('本机通道未连接。')
  }

  function confirmUpload() {
    const job = pending.current
    if (!job?.ticket || job.phase !== 'confirm') return
    if (!active || disabled || directory !== job.path) return fail('当前会话或目录已切换，请重新选择文件。')
    job.phase = 'sending'
    busyChange(true)
    job.started = performance.now()
    update(job)
    startTimer(job)
    if (!send({
      type: 'files', id: job.id, path: job.path, action: 'upload',
      transfer: { ticket: job.ticket, name: job.file.name, size: job.file.size },
    })) fail('本机通道未连接。')
  }

  async function sendChunk(job: Upload, offset: number, length: number) {
    if (job.phase !== 'sending' || offset !== job.offset || length !== Math.min(32768, job.file.size - offset) || length <= 0)
      return fail('分片顺序异常，已取消上传。')
    try {
      const data = await job.file.slice(offset, offset + length).arrayBuffer()
      if (pending.current !== job) return
      if (data.byteLength !== length) return fail('文件大小已变化，请重新选择。')
      const bytes = new Uint8Array(data) as Uint8Array & { toBase64?: () => string }
      const chunk = bytes.toBase64 ? bytes.toBase64() : btoa(String.fromCharCode(...bytes))
      if (!send({ type: 'files', id: job.id, action: 'chunk', transfer: { offset, chunk } }))
        return fail('本机通道未连接。')
      job.offset += length
      // Display acknowledged bytes, not merely queued bytes.
      const now = performance.now()
      if (!job.drawn || now - job.drawn > 180) {
        job.drawn = now
        setView({ ...job, offset })
      }
    } catch {
      if (pending.current === job) fail('无法读取所选文件，请重新选择。')
    }
  }

  React.useImperativeHandle(ref, () => ({
    receive(result) {
      const job = pending.current
      if (!job || result.id !== job.id) return false
      if (result.error) fail(result.error)
      else if (result.phase === 'confirm' && job.phase === 'prepare' && result.ticket) {
        job.ticket = result.ticket
        job.phase = 'confirm'
        update(job)
      } else if (result.phase === 'chunk') {
        void sendChunk(job, result.offset, result.length)
      } else if (result.phase === 'publishing' && job.phase === 'sending') {
        job.phase = 'publishing'
        update(job)
        if (!send({ type: 'files', id: job.id, action: 'publish', transfer: { ticket: job.ticket } }))
          fail('通道已断开，请刷新目录核对文件。')
      } else if (result.phase === 'complete' && job.phase === 'publishing' && result.size === job.file.size) {
        close(false)
        complete(job.file.name, result.warning)
      } else fail('上传状态异常，请刷新目录。')
      return true
    },
  }))

  const busy = view?.phase === 'sending' || view?.phase === 'publishing'
  return <>
    <input ref={picker} type="file" aria-label="选择上传文件" hidden onChange={(event) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (file) begin(file)
    }} />
    {busy && minimized ?
      <button type="button" className="sf-upload" title="查看上传进度" onClick={() => minimize(false)}>
        <Upload size={14} /> 上传 {Math.floor(view.offset * 100 / (view.file.size || 1))}%
      </button> :
      <button type="button" className="sf-upload" title="上传新文件到当前目录" disabled={!directory || disabled || !active}
      onClick={() => picker.current?.click()}>
      <Upload size={14} /> 上传
    </button>}
    {open && <dialog className="sf-confirm" ref={dialog} aria-labelledby={title}
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => {
        event.preventDefault()
        if (view.phase !== 'publishing') close()
      }}>
      <h2 id={title}><FileUp size={19} />{busy ? '正在上传' : '确认上传新文件'}</h2>
      <dl>
        <dt>SSH 会话</dt><dd><bdi>{address}</bdi></dd>
        <dt>目标路径</dt><dd><bdi>{joinPath(view.path, view.file.name)}</bdi></dd>
        <dt>文件大小</dt><dd>{formatBytes(view.file.size)} · {view.file.size.toLocaleString()} 字节</dd>
      </dl>
      {busy ? <div role="status">
        <progress aria-label="上传进度" max={view.file.size || 1} value={view.offset} />
        {view.phase === 'publishing' ? '正在确认远端文件…' : transferProgress(view.offset, view.file.size, view.started)}
      </div> : <p><ShieldCheck size={16} />仅新增，同名文件或链接不会被覆盖。需要服务器支持 OpenSSH 硬链接扩展。</p>}
      <div className="sf-actions">
        <button type="button" disabled={view.phase === 'publishing'} onClick={() => close()}>
          {busy ? '取消上传' : '取消'}
        </button>
        {busy && <button type="button" onClick={() => minimize(true)}>后台传输</button>}
        {!busy && <button type="button" disabled={view.phase !== 'confirm'} onClick={confirmUpload}>
          {view.phase === 'prepare' ? <LoaderCircle size={15} /> : <Upload size={15} />}
          确认上传
        </button>}
      </div>
    </dialog>}
  </>
}
