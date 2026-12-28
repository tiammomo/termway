import * as React from 'react'
import * as deskUI from '../packages/web/state'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpFromLine,
  ChevronRight,
  CircleAlert,
  Download,
  Eye,
  EyeOff,
  File,
  FileText,
  Folder,
  FolderOpen,
  House,
  Link2,
  Logs,
  LoaderCircle,
  LockKeyhole,
  PencilLine,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import UploadButton from './ssh-transfer'
import SshLogs from './ssh-logsPanel.tsx'
import { demoFiles } from './ssh-demo-files.js'
import { downloadLimit, formatBytes, joinPath, timeout, transferLimit, transferProgress, transferTimeout, validPath } from './ssh-files.js'
import { downloadCapacity, downloadSink, saveParts } from './ssh-download.js'
import './ssh-files.module-view.css'

export default deskUI.view(
  'ssh-files',
  ($input, $send) => {
    const props = $input
    const emit = $send
    const folder = deskUI.cell({
      entries: [],
      path: '',
    })
    const preview = deskUI.cell(null)
    const reading = deskUI.cell(false)
    const logs = deskUI.cell(null)
    const openLog = deskUI.cell(null)
    let listScroll = 0
    function readLog() {
      if (preview.value?.text == null || !props.active || uploading.value || saving.value) return
      cancel()
      dismiss()
      listScroll = list.value.scrollTop
      reading.value = true
    }
    async function returnToFile() {
      reading.value = false
      await deskUI.afterPaint()
      if (list.value) list.value.scrollTop = listScroll
      if (props.active) openLog.value?.focus()
    }
    const filter = deskUI.cell('')
    const hidden = deskUI.cell(false)
    const by = deskUI.cell('name')
    const desc = deskUI.cell(false)
    const panel = deskUI.cell(null)
    const search = deskUI.cell(null)
    const manual = deskUI.cell(false)
    const pathField = deskUI.cell(null)
    const pathText = deskUI.cell('')
    const trail = deskUI.cell(null)
    const list = deskUI.cell(null)
    const reader = deskUI.cell(null)
    const pending = deskUI.cell(null)
    const problem = deskUI.cell('')
    const failed = deskUI.cell(null)
    const uploader = deskUI.handle(null)
    const receipt = deskUI.cell('')
    const progress = deskUI.cell('')
    const limit = props.demo ? downloadLimit : downloadCapacity()
    let sink: ReturnType<typeof downloadSink> | undefined
    const doneBytes = deskUI.cell(0)
    const saving = deskUI.cell(false)
    const uploading = deskUI.cell(false)
    let refreshReceipt = ''
    let prepared = false
    let started = 0
    let drawn = 0
    const columns = {
      name: '名称',
      size: '大小',
      modified: '修改时间',
    }
    const collator = new Intl.Collator('zh-CN', {
      numeric: true,
    })
    const time = new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    const crumbs = deskUI.derive(() => {
      const parts = folder.value.path.split('/').filter(Boolean)
      return parts.map((name, i) => ({
        name,
        path: '/' + parts.slice(0, i + 1).join('/'),
      }))
    })
    const entries = deskUI.derive(() => {
      const term = filter.value.toLowerCase()
      return folder.value.entries
        .filter((row) => (hidden.value || !row.name.startsWith('.')) && row.name.toLowerCase().includes(term))
        .sort((a, b) => {
          const dir = Number(b.kind === 'dir') - Number(a.kind === 'dir')
          if (dir) return dir
          const name = collator.compare(a.name, b.name)
          const value = by.value === 'name' ? name : (a[by.value] ?? -1) - (b[by.value] ?? -1)
          return (desc.value ? -value : value) || name
        })
    })
    function sort(column) {
      desc.value = by.value === column ? !desc.value : column !== 'name'
      by.value = column
      list.value.scrollTop = 0
    }
    function allowed(entry) {
      return entry.size != null && entry.size <= limit
    }
    function dismiss() {
      problem.value = ''
      failed.value = null
      receipt.value = ''
    }
    function editPath() {
      if (uploading.value || saving.value) return
      const previous = failed.value?.action === 'list' ? failed.value.path : null
      pathText.value = previous && previous !== '.' ? previous : folder.value.path || '/'
      dismiss()
      manual.value = true
      deskUI.afterPaint(() => pathField.value?.select())
    }
    function focus() {
      if (reading.value) logs.value?.focus()
      else if (manual.value) pathField.value?.focus()
      else
        search.value?.focus({
          preventScroll: true,
        })
    }
    // When navigation or cancellation removes the focused control, keep Esc
    // and keyboard navigation inside this pane. Never steal focus from a PTY.
    let hadFocus = false
    deskUI.beforeCommit(() => {
      hadFocus = panel.value?.contains(document.activeElement)
    })
    deskUI.afterCommit(() => {
      if (hadFocus && props.active && document.activeElement === document.body) focus()
    })
    function closePath() {
      manual.value = false
      dismiss()
      focus()
    }
    function escape(event) {
      if (event.isComposing) return
      if (pending.value) cancel()
      else if (manual.value) closePath()
      else if (preview.value) {
        preview.value = null
        focus()
      } else emit('close', event)
    }
    let timer
    function cancel() {
      const job = pending.value
      if (!job || saving.value) return
      clearTimeout(timer)
      pending.value = null
      sink?.abort()
      sink = undefined
      if (!props.demo)
        props.send({
          type: 'files',
          id: job.id,
          action: 'cancel',
        })
    }
    async function request(action, path, name?: string, size?: number) {
      if (!props.active || saving.value || uploading.value) return
      cancel()
      dismiss()
      if (path !== '.' && !validPath(path)) {
        problem.value = '请使用绝对路径，去掉末尾斜线及 . 或 .. 路径段。'
        return
      }
      manual.value = false
      if (action === 'preview') preview.value = null
      const job = {
        id: crypto.randomUUID(),
        action,
        path,
        name,
        size,
      }
      pending.value = job
      progress.value = ''
      if (props.demo)
        return receive({
          id: job.id,
          ...demoFiles(job),
        })
      if (action === 'download') {
        prepared = false
        doneBytes.value = 0
        try {
          sink = downloadSink(name, size)
          if (sink.direct) progress.value = '请选择空白文件或使用新文件名…'
          await sink.prepare()
          if (pending.value?.id !== job.id) return
          prepared = true
          started = performance.now()
          drawn = 0
          progress.value = '正在下载…'
        } catch (error) {
          if (pending.value?.id !== job.id) return
          cancel()
          if (error.name !== 'AbortError') {
            problem.value = error.message === 'nonempty' ? '无法覆盖已有内容，请另选文件名。' : '无法打开本机文件，请检查浏览器权限与保存位置。'
            failed.value = job
          }
          return
        }
      }
      timer = setTimeout(() => {
        cancel()
        problem.value = '等待超时，请检查连接。'
        failed.value = job
      }, (action === 'download' ? transferTimeout : timeout) + 3000)
      if (
        !props.send({
          type: 'files',
          id: job.id,
          action: action === 'download' ? 'stream' : action,
          ...(action === 'download' ? { transfer: { size } } : {}),
          path,
        })
      )
        receive({
          id: job.id,
          error: '本机通道未连接。',
        })
    }
    async function download(job, frame) {
      const destination = sink
      try {
        if (frame.phase === 'data') {
          const offset = await destination.append(frame)
          if (pending.value?.id !== job.id) return
          if (!props.send({ type: 'files', id: job.id, action: 'received', transfer: { offset } })) throw Error()
          const now = performance.now()
          if (!drawn || now - drawn >= 180 || offset === job.size) {
            drawn = now
            doneBytes.value = offset
            progress.value = transferProgress(offset, job.size, started)
          }
          return
        }
        clearTimeout(timer)
        saving.value = true
        progress.value = '正在保存…'
        await destination.commit(frame)
        if (destination.direct) receipt.value = '已保存 ' + job.name
        sink = undefined
        pending.value = null
        saving.value = false
      } catch {
        if (pending.value?.id !== job.id) return
        saving.value = false
        cancel()
        problem.value = '文件读取或保存失败，请检查可用空间并刷新目录。'
        failed.value = job
      }
    }
    function receive(result) {
      if (uploader.value?.receive(result)) return
      if (reading.value) return logs.value?.receive(result)
      const job = pending.value
      if (!job || result.id !== job.id) return
      if (job.action === 'download' && !props.demo && !result.error) return void download(job, result)
      clearTimeout(timer)
      pending.value = null
      if (result.error) {
        problem.value = result.error
        failed.value = job
      } else if (job.action === 'list') {
        if (folder.value.path !== result.path) filter.value = ''
        folder.value = result
        preview.value = null
        deskUI.afterPaint(() => {
          if (trail.value) trail.value.scrollLeft = trail.value.scrollWidth
          if (list.value) list.value.scrollTop = 0
        })
      } else if (job.action === 'preview') {
        preview.value = {
          ...result,
          name: job.name,
          path: job.path,
        }
        deskUI.afterPaint(() => {
          if (reader.value) reader.value.scrollTop = 0
          if (props.active)
            reader.value?.scrollIntoView({
              block: 'nearest',
            })
        })
      } else if (props.active) {
        try {
          const data = Uint8Array.from(atob(result.data), c => c.charCodeAt(0))
          if (data.length > downloadLimit) throw Error()
          saveParts(job.name, [data])
        } catch {
          problem.value = '无法下载文件，请重试。'
          failed.value = job
        }
      }
      sink?.abort()
      sink = undefined
    }
    function open(row) {
      request(row.kind === 'dir' ? 'list' : 'preview', joinPath(folder.value.path, row.name), row.name)
    }
    deskUI.track(
      () => props.active,
      (active) => {
        if (!active && pending.value?.action === 'download' && !(prepared && sink?.direct)) cancel()
        if (active && refreshReceipt) {
          request('list', folder.value.path)
          receipt.value = refreshReceipt
          refreshReceipt = ''
        }
      },
    )
    deskUI.mountEffect(() => {
      focus()
      request('list', '.')
    })
    const transfer = deskUI.derive(() => uploading.value ? '上传中' : pending.value?.action === 'download' ? '下载中' : '')
    deskUI.track(transfer, status => emit('transfer', status))
    deskUI.cleanupEffect(() => {
      cancel()
      emit('transfer', '')
    })
    function showExample() {
      if (!props.demo || !props.active) return
      request('list', '/home/demo/logs')
      request('preview', '/home/demo/logs/access.log', 'access.log')
    }
    deskUI.publish({
      receive,
      focus,
      showExample,
      allowClose: () => !saving.value && (!uploading.value || window.confirm('关闭文件浏览器将停止当前上传。确定继续？')),
    })
    return () => (
      <>
        <section
          {...deskUI.attributeProps($input)}
          data-ui-30af64da={''}
          ref={deskUI.attach(panel)}
          aria-label={$input.demo ? '只读文件浏览器' : 'SFTP 文件浏览器'}
          className={deskUI.classes('ssh-files', {
            'sf-reading': reading.value,
          })}
          onKeyDown={($event: any) => {
            if ($event.key === 'Escape') {
              $event.stopPropagation()
              $event.preventDefault()
              deskUI.invoke(escape, $event)
            }
          }}
        >
          {reading.value ? (
            <SshLogs
              data-ui-30af64da={''}
              ref={deskUI.attach(logs)}
              source={preview.value}
              active={$input.active}
              demo={$input.demo}
              send={$input.send}
              reserveTail={$input.reserveTail}
              onClose={returnToFile}
            />
          ) : (
            <React.Fragment>
              <header data-ui-30af64da={''} className={'sf-title'}>
                <FolderOpen data-ui-30af64da={''} size={17} />
                <strong data-ui-30af64da={''}>{'文件'}</strong>
                <span data-ui-30af64da={''} className={'sf-mode'}>
                  <LockKeyhole data-ui-30af64da={''} size={11} />
                  {deskUI.text($input.demo ? '本地演示 · 只读' : 'SFTP')}
                </span>
                <span data-ui-30af64da={''} className={'spacer'} />
                {!$input.demo && (
                  <UploadButton
                    ref={deskUI.attach(uploader)}
                    active={$input.active}
                    directory={folder.value.path}
                    address={$input.address}
                    disabled={!!pending.value || manual.value || !!failed.value}
                    send={$input.send}
                    busyChange={busy => { uploading.value = busy }}
                    complete={(name, warning) => {
                      filter.value = ''
                      if (name.startsWith('.')) hidden.value = true
                      const text = warning || '已上传 ' + name
                      if (props.active) {
                        request('list', folder.value.path)
                        receipt.value = text
                      } else refreshReceipt = text
                    }}
                    error={(message) => {
                      dismiss()
                      problem.value = message
                    }}
                  />
                )}
                <button
                  data-ui-30af64da={''}
                  title={'刷新目录'}
                  disabled={uploading.value || saving.value}
                  className={'icon-btn'}
                  onClick={($event: any) => {
                    request('list', folder.value.path || '.')
                  }}
                >
                  <RefreshCw data-ui-30af64da={''} size={14} />
                </button>
                <button
                  data-ui-30af64da={''}
                  title={'关闭文件浏览器'}
                  className={'icon-btn'}
                  onClick={($event: any) => {
                    $send('close', $event)
                  }}
                >
                  <X data-ui-30af64da={''} size={16} />
                </button>
              </header>
              {uploading.value && <div className="sf-receipt" role="status">上传中 · 可切换会话，点击进度查看或取消</div>}
              <div data-ui-30af64da={''} className={'sf-nav'} inert={uploading.value || saving.value}>
                <button
                  data-ui-30af64da={''}
                  title={'返回主目录'}
                  className={'icon-btn'}
                  onClick={($event: any) => {
                    request('list', '.')
                  }}
                >
                  <House data-ui-30af64da={''} size={15} />
                </button>
                <button
                  data-ui-30af64da={''}
                  title={'上一级目录'}
                  disabled={!crumbs.value.length}
                  className={'icon-btn'}
                  onClick={($event: any) => {
                    request('list', crumbs.value.at(-2)?.path || '/')
                  }}
                >
                  <ArrowUpFromLine data-ui-30af64da={''} size={15} />
                </button>
                {manual.value ? (
                  <form
                    data-ui-30af64da={''}
                    onSubmit={($event: any) => {
                      $event.preventDefault()
                      request('list', pathText.value)
                    }}
                  >
                    <input
                      data-ui-30af64da={''}
                      ref={deskUI.attach(pathField)}
                      value={pathText.value ?? ''}
                      aria-label={'绝对路径'}
                      maxLength={4096}
                      spellCheck={'false'}
                      className={'mono'}
                      onChange={($event: any) => {
                        pathText.value = $event.target.value
                      }}
                    />
                    <button data-ui-30af64da={''} title={'前往目录'} className={'icon-btn'}>
                      <ChevronRight data-ui-30af64da={''} size={15} />
                    </button>
                  </form>
                ) : (
                  <nav
                    data-ui-30af64da={''}
                    ref={deskUI.attach(trail)}
                    aria-label={'目录路径'}
                    className={'mono'}
                  >
                    <button
                      data-ui-30af64da={''}
                      title={'根目录'}
                      onClick={($event: any) => {
                        request('list', '/')
                      }}
                    >
                      {'/'}
                    </button>
                    {deskUI.entries(crumbs.value).map(([part, i], $index0) => (
                      <React.Fragment key={part.path}>
                        {i ? <ChevronRight data-ui-30af64da={''} size={12} /> : null}
                        <button
                          data-ui-30af64da={''}
                          title={part.path}
                          onClick={($event: any) => {
                            request('list', part.path)
                          }}
                        >
                          {deskUI.text(part.name)}
                        </button>
                      </React.Fragment>
                    ))}
                  </nav>
                )}
                <button
                  data-ui-30af64da={''}
                  title={manual.value ? '取消编辑路径' : '输入路径'}
                  className={'icon-btn'}
                  onClick={($event: any) => {
                    manual.value ? closePath() : editPath()
                  }}
                >
                  <deskUI.Dynamic data-ui-30af64da={''} as={manual.value ? X : PencilLine} size={14} />
                </button>
              </div>
              <div data-ui-30af64da={''} className={'sf-search'}>
                <label data-ui-30af64da={''}>
                  <Search data-ui-30af64da={''} size={14} />
                  <input
                    data-ui-30af64da={''}
                    ref={deskUI.attach(search)}
                    type={'search'}
                    value={filter.value ?? ''}
                    placeholder={'筛选当前目录'}
                    aria-label={'筛选当前目录'}
                    maxLength={255}
                    onChange={($event: any) => {
                      filter.value = $event.target.value
                    }}
                  />
                </label>
                <button
                  data-ui-30af64da={''}
                  aria-pressed={hidden.value}
                  title={'显示隐藏文件'}
                  onClick={($event: any) => {
                    hidden.value = !hidden.value
                  }}
                >
                  <deskUI.Dynamic data-ui-30af64da={''} as={hidden.value ? Eye : EyeOff} size={14} />
                  {'隐藏项'}
                </button>
              </div>
              {receipt.value && (
                <div role="status" className="sf-receipt">
                  <span>{receipt.value}</span>
                  <button type="button" title="关闭传输提示" onClick={() => { receipt.value = '' }}>
                    <X size={15} />
                  </button>
                </div>
              )}
              {pending.value ? (
                <div data-ui-30af64da={''} role={'status'} className={'sf-status'}>
                  <LoaderCircle data-ui-30af64da={''} size={14} className={'sf-spin'} />
                  {deskUI.text(pending.value.action === 'download' ? progress.value || '正在下载…' : '正在读取…')}{' '}
                  <span data-ui-30af64da={''} className={'spacer'} />
                  <button data-ui-30af64da={''} disabled={saving.value} onClick={cancel}>
                    {'取消'}
                  </button>
                </div>
              ) : problem.value ? (
                <div data-ui-30af64da={''} role={'alert'} className={'sf-status sf-error'}>
                  <CircleAlert data-ui-30af64da={''} size={15} />
                  {deskUI.text(problem.value)}
                  <span data-ui-30af64da={''} className={'spacer'} />
                  {failed.value ? (
                    <button
                      data-ui-30af64da={''}
                      onClick={($event: any) => {
                        request(failed.value.action, failed.value.path, failed.value.name, failed.value.size)
                      }}
                    >
                      {'重试'}
                    </button>
                  ) : null}
                  <button data-ui-30af64da={''} title={'关闭提示'} onClick={dismiss}>
                    <X data-ui-30af64da={''} size={14} />
                  </button>
                </div>
              ) : null}
              {pending.value?.action === 'download' && !props.demo &&
                <progress className="sf-download-progress" aria-label="下载进度" max={pending.value.size || 1} value={doneBytes.value} />}
              <div data-ui-30af64da={''} className={'sf-head sf-row'}>
                {deskUI.entries(columns).map(([label, key], $index1) => (
                  <button
                    data-ui-30af64da={''}
                    key={key}
                    title={'按' + label + '排序'}
                    className={deskUI.classes('sf-' + key)}
                    onClick={($event: any) => {
                      sort(key)
                    }}
                  >
                    {deskUI.text(label)}
                    {by.value === key ? (
                      <deskUI.Dynamic data-ui-30af64da={''} as={desc.value ? ArrowDown : ArrowUp} size={12} />
                    ) : null}
                  </button>
                ))}
              </div>
              <div data-ui-30af64da={''} ref={deskUI.attach(list)} className={'sf-list'} inert={uploading.value || saving.value}>
                {deskUI.entries(entries.value).map(([row], $index2) => (
                  <div
                    data-ui-30af64da={''}
                    key={row.name}
                    className={deskUI.classes('sf-row', {
                      'sf-picked': preview.value?.name === row.name,
                    })}
                  >
                    <button
                      data-ui-30af64da={''}
                      title={row.name}
                      disabled={!['dir', 'file'].includes(row.kind)}
                      className={deskUI.classes('sf-open', row.kind)}
                      onClick={($event: any) => {
                        open(row)
                      }}
                    >
                      <deskUI.Dynamic
                        data-ui-30af64da={''}
                        as={
                          row.kind === 'dir'
                            ? Folder
                            : row.kind === 'link'
                              ? Link2
                              : row.kind === 'file'
                                ? FileText
                                : File
                        }
                        size={16}
                      />
                      <bdi data-ui-30af64da={''} className={'truncate'}>
                        {deskUI.text(row.name)}
                      </bdi>
                    </button>
                    <span data-ui-30af64da={''} className={'sf-size'}>
                      {deskUI.text(
                        row.kind === 'file' ? formatBytes(row.size) : row.kind === 'link' ? '链接' : '—',
                      )}
                    </span>
                    <span
                      data-ui-30af64da={''}
                      title={row.modified != null ? new Date(row.modified * 1000).toLocaleString() : ''}
                      className={'sf-modified'}
                    >
                      {deskUI.text(
                        row.modified != null ? deskUI.read(time).format(row.modified * 1000) : '—',
                      )}
                    </span>
                    {row.kind === 'file' ? (
                      <button
                        data-ui-30af64da={''}
                        title={allowed(row) ? '下载 ' + row.name : !$input.demo && limit < transferLimit && row.size <= transferLimit
                          ? '大文件请在支持本机文件保存的浏览器中单独打开 Termway'
                          : '只可下载已知大小且不超过 ' + formatBytes(limit) + ' 的文件'}
                        disabled={!allowed(row)}
                        className={'icon-btn'}
                        onClick={($event: any) => {
                          request('download', joinPath(folder.value.path, row.name), row.name, row.size)
                        }}
                      >
                        <Download data-ui-30af64da={''} size={14} />
                      </button>
                    ) : null}
                  </div>
                ))}
                {folder.value.path && !entries.value.length ? (
                  <p data-ui-30af64da={''} className={'sf-empty'}>
                    {deskUI.text(filter.value ? '没有匹配的文件' : '当前没有可见的文件')}
                  </p>
                ) : null}
                {folder.value.truncated || folder.value.skipped ? (
                  <p data-ui-30af64da={''} className={'sf-note'}>
                    {'列表不完整，最多检查 500 项，已跳过 '}
                    {deskUI.text(folder.value.skipped)}
                    {' 个无效名称。'}
                  </p>
                ) : null}
              </div>
              {preview.value ? (
                <section data-ui-30af64da={''} aria-label={'文件预览'} className={'sf-preview'} inert={uploading.value || saving.value}>
                  <header data-ui-30af64da={''}>
                    <FileText data-ui-30af64da={''} size={15} />
                    <strong data-ui-30af64da={''} title={preview.value.name} className={'truncate'}>
                      {deskUI.text(preview.value.name)}
                    </strong>
                    <span data-ui-30af64da={''} className={'spacer'} />
                    <span data-ui-30af64da={''}>{deskUI.text(formatBytes(preview.value.size))}</span>
                    {preview.value.text !== null ? (
                      <button
                        data-ui-30af64da={''}
                        ref={deskUI.attach(openLog)}
                        title={'打开日志阅读器'}
                        onClick={readLog}
                        className={'sf-reader-button'}
                      >
                        <Logs data-ui-30af64da={''} size={15} />
                        {'日志阅读'}
                      </button>
                    ) : null}
                    {allowed(preview.value) ? (
                      <button
                        data-ui-30af64da={''}
                        title={'下载原文件'}
                        className={'icon-btn'}
                        onClick={($event: any) => {
                          request('download', preview.value.path, preview.value.name, preview.value.size)
                        }}
                      >
                        <Download data-ui-30af64da={''} size={14} />
                      </button>
                    ) : null}
                    <button
                      data-ui-30af64da={''}
                      title={'关闭预览'}
                      className={'icon-btn'}
                      onClick={($event: any) => {
                        preview.value = null
                      }}
                    >
                      <X data-ui-30af64da={''} size={15} />
                    </button>
                  </header>
                  {preview.value.truncated ? (
                    <p data-ui-30af64da={''} className={'sf-note'}>
                      {'仅预览前 64 KiB'}
                    </p>
                  ) : null}
                  <pre data-ui-30af64da={''} ref={deskUI.attach(reader)} tabIndex={0}>
                    {deskUI.text(
                      preview.value.text === null
                        ? '二进制或非 UTF-8 文件，无法预览。'
                        : preview.value.text || '空文件',
                    )}
                  </pre>
                </section>
              ) : null}
              <footer data-ui-30af64da={''}>
                <span data-ui-30af64da={''}>
                  {deskUI.text(entries.value.length)}
                  {' 项'}
                </span>
                <span data-ui-30af64da={''} className={'spacer'} />
                {$input.demo ? '预览 64 KiB · 下载 ≤ 2 MiB' : limit === transferLimit ? '预览 64 KiB · 传输 ≤ 1 GiB' : '上传 ≤ 1 GiB · 下载 ≤ 32 MiB'}
              </footer>
            </React.Fragment>
          )}
        </section>
      </>
    )
  },
  () => ({ demo: false, active: false }),
)
