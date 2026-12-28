import * as React from 'react'
import * as deskUI from '../packages/web/state'
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpToLine,
  Bookmark,
  Download,
  CornerDownLeft,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Copy,
  FileText,
  ListFilter,
  LoaderCircle,
  Pause,
  Play,
  Search,
  TableProperties,
  X,
} from 'lucide-react'
import { demoFiles } from './ssh-demo-files.js'
import { formatBytes, timeout } from './ssh-files.js'
import { logContext, logLines, logMatches, retainBookmarks, tailChange } from './ssh-logs.js'
import './ssh-logs.module-view.css'

type LineProps = {
  row: ReturnType<typeof logContext>[number]
  index: number
  active: boolean
  highlighted: boolean
  marked: boolean
  moveLine: (event: React.KeyboardEvent, index: number) => void
  toggleBookmark: (number: number) => void
}

// Poll status, cursor updates and bookmark toggles do not change the source
// lines. Keep their text, marks and icons out of unrelated render passes.
const LogLine = React.memo(function LogLine({
  row, index, active, highlighted, marked, moveLine, toggleBookmark,
}: LineProps) {
  return (
    <>
      {row.skipped > 0 && <div className="log-gap">省略 {row.skipped} 行</div>}
      <div
        data-ui-78400a2a=""
        data-line={row.number}
        className={deskUI.classes('line', row.level, {
          current: highlighted,
          'is-context': row.matchIndex === -1,
          'is-marked': marked,
        })}
      >
        <button
          type="button"
          data-ui-78400a2a=""
          className="ln"
          tabIndex={active ? 0 : -1}
          aria-label={'第 ' + row.number + ' 行书签'}
          aria-pressed={marked}
          title={marked ? '移除书签' : '添加书签'}
          onKeyDown={event => moveLine(event, index)}
          onClick={() => toggleBookmark(row.number)}
        >
          <Bookmark size={12} aria-hidden="true" fill="currentColor" />
          {row.number}
        </button>
        <span data-ui-78400a2a="" className="content">
          {row.parts.map((part, j) => part.mark ? (
            <mark key={j} data-ui-78400a2a="">{part.text}</mark>
          ) : part.tone ? (
            <b key={j} data-ui-78400a2a="">{part.text}</b>
          ) : (
            <React.Fragment key={j}>{part.text}</React.Fragment>
          ))}
        </span>
      </div>
    </>
  )
})

export default deskUI.view(
  'ssh-logs',
  ($input, $send) => {
    const props = $input
    const emit = $send
    const area = deskUI.cell(null)
    const field = deskUI.cell(null)
    const view = deskUI.cell(null)
    const term = deskUI.cell('')
    const selected = deskUI.cell('all')
    const radius = deskUI.cell(0)
    const bookmarks = deskUI.handle(new Set<number>())
    const markedOnly = deskUI.cell(false)
    const jumping = deskUI.cell(false)
    const jumpField = deskUI.handle(null)
    const jumpError = deskUI.cell('')
    const target = deskUI.cell(null)
    const cursor = deskUI.cell(0)
    const tail = deskUI.handle(null)
    const following = deskUI.cell(false)
    const busy = deskUI.cell(false)
    const error = deskUI.cell('')
    const notice = deskUI.cell('')
    const status = deskUI.cell('')
    const feedback = deskUI.cell('')
    const refreshed = deskUI.cell('')
    const interval = 2000
    const labels = {
      all: '全部',
      info: 'INFO',
      warn: 'WARN',
      error: 'ERROR',
      debug: 'DEBUG',
      other: '其他',
    }
    const frame = deskUI.derive(() => tail.value ?? props.source)
    const lines = deskUI.derive(() => logLines(frame.value.text, !!tail.value))
    const matches = deskUI.derive(() => {
      const rows = lines.value.rows
      const candidates = markedOnly.value ? rows.filter((row) => bookmarks.value.has(row.number)) : rows
      return logMatches(candidates, term.value, selected.value)
    })
    const visible = deskUI.derive(() => logContext(lines.value.rows, matches.value, radius.value))
    const currentNumber = deskUI.derive(() => target.value ?? matches.value[cursor.value]?.number)
    const filtered = deskUI.derive(() => !!term.value || selected.value !== 'all' || markedOnly.value)
    const range = deskUI.derive(() => {
      const sample = frame.value
      if (!tail.value) return sample.truncated ? '开头 64 KiB' : '完整预览'
      if (!sample.size) return '空文件'
      const positions =
        sample.end > sample.start
          ? (sample.start + 1).toLocaleString() + '–' + sample.end.toLocaleString()
          : '0'
      return '末尾 · 字节 ' + positions + ' / ' + sample.size.toLocaleString()
    })
    const lineRange = deskUI.derive(() => {
      const { rows, total } = lines.value
      if (!total) return '0 行'
      const prefix = tail.value?.start ? '片段行号 ' : '行号 '
      return prefix + rows[0].number + '–' + rows.at(-1).number + (total > rows.length ? ' / ' + total : '')
    })
    let activeId, poll, deadline, feedbackTimer
    let tick = 0
    let previous =
      !props.source.truncated && Number.isSafeInteger(props.source.size)
        ? {
            ...props.source,
            start: 0,
            end: props.source.size,
          }
        : null
    function pause(message = '') {
      clearTimeout(poll)
      clearTimeout(deadline)
      following.value = false
      busy.value = false
      status.value = message
      if (activeId && !props.demo)
        props.send({
          type: 'files',
          action: 'cancel',
          id: activeId,
        })
      activeId = null
    }
    function leave() {
      pause()
      emit('close')
    }
    function focus() {
      field.value?.focus({
        preventScroll: true,
      })
    }
    // Keep keyboard navigation in the reader when its focused action disappears.
    let hadFocus = false
    deskUI.beforeCommit(() => {
      hadFocus = area.value?.contains(document.activeElement)
    })
    deskUI.afterCommit(() => {
      if (hadFocus && props.active && document.activeElement === document.body) focus()
    })
    function closeOrPause(event) {
      if (event.isComposing) return
      if (jumping.value) {
        jumping.value = false
        focus()
      } else if (following.value || busy.value) pause('已暂停')
      else if (term.value) {
        term.value = ''
        focus()
      } else leave()
    }
    function suspend() {
      if (following.value || busy.value) pause('已暂停，返回后可手动继续')
    }
    function visibility() {
      if (document.hidden) suspend()
    }
    function focusChanged(event) {
      if (area.value && !area.value.closest('.ssh-pane')?.contains(event.target)) suspend()
    }
    function receive(result) {
      if (!activeId || result.id !== activeId) return
      clearTimeout(deadline)
      activeId = null
      busy.value = false
      if (result.error || typeof result.text !== 'string') {
        pause()
        error.value = result.error || '读取失败，请重试。'
        return
      }
      const change = tailChange(previous, result)
      if (change) notice.value = change
      previous = result
      refreshed.value = new Date().toLocaleTimeString('zh-CN', {
        hour12: false,
      })
      // Do not move a user's selected hit or viewport on an unchanged poll.
      const current = tail.value
      if (
        !current ||
        current.start !== result.start ||
        current.end !== result.end ||
        current.text !== result.text ||
        current.size !== result.size
      ) {
        if (bookmarks.value.size) {
          const kept = change ? new Set() : retainBookmarks(bookmarks.value, frame.value, result)
          const lost = bookmarks.value.size - kept.size
          if (lost) {
            bookmarks.value = kept
            notice.value = (change || '') + lost + ' 条书签已超出片段或内容发生变化，已移除。'
          }
        }
        target.value = null
        tail.value = result
        cursor.value = Math.max(0, matches.value.length - 1)
        deskUI.afterPaint(() => {
          if (view.value) view.value.scrollTop = view.value.scrollHeight
        })
      }
      if (following.value) poll = setTimeout(load, interval)
    }
    function load() {
      if (!props.active || document.hidden) return suspend()
      if (activeId) return
      busy.value = true
      const wait = props.reserveTail()
      if (wait > 0) {
        poll = setTimeout(load, wait)
        return
      }
      const id = (activeId = crypto.randomUUID())
      const job = {
        type: 'files',
        action: 'tail',
        id,
        path: props.source.path,
      }
      if (props.demo) {
        if (following.value) tick++
        receive({
          id,
          ...demoFiles({
            ...job,
            tick,
          }),
        })
        return
      }
      deadline = setTimeout(() => {
        pause()
        error.value = '等待网关超时，已停止读取。'
      }, timeout + 3000)
      if (!props.send(job))
        receive({
          id,
          error: '本机通道未连接。',
        })
    }
    function start(follow) {
      if (!props.active || document.hidden) return
      pause()
      error.value = ''
      jumping.value = false
      following.value = follow
      load()
    }
    function showStart() {
      pause()
      jumping.value = false
      error.value = notice.value = refreshed.value = ''
      if (bookmarks.value.size) {
        notice.value = '已返回打开时的预览，末尾片段的书签已清除。'
        bookmarks.value = new Set()
      }
      target.value = null
      tail.value = null
      cursor.value = 0
      if (view.value) view.value.scrollTop = 0
    }
    function find(step) {
      const n = matches.value.length
      if (!filtered.value || !n) return
      cursor.value = (cursor.value + step + n) % n
      target.value = null
      reveal(currentNumber.value)
    }
    function reveal(number, takeFocus = false) {
      const line = view.value?.querySelector('[data-line="' + number + '"]')
      if (takeFocus) line?.querySelector('button')?.focus({ preventScroll: true })
      line?.scrollIntoView({ block: 'nearest' })
    }
    function moveLine(event, index) {
      const rows = visible.value
      const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1 }[event.key]
      if (next == null) return
      event.preventDefault()
      if (rows[next]) reveal(rows[next].number, true)
    }
    function resetFilters() {
      term.value = ''
      selected.value = 'all'
      markedOnly.value = false
    }
    function toggleBookmark(number) {
      if (following.value || busy.value) pause('已暂停，正在标记日志')
      const marks = new Set(bookmarks.value)
      if (!marks.delete(number)) marks.add(number)
      bookmarks.value = marks
      if (markedOnly.value) {
        cursor.value = Math.min(cursor.value, Math.max(0, matches.value.length - 1))
        target.value = null
        deskUI.afterPaint(() => {
          if (currentNumber.value) reveal(currentNumber.value, true)
          else focus()
        })
      }
    }
    function openJump() {
      if (!lines.value.rows.length) return
      if (following.value || busy.value) pause('已暂停，正在定位')
      jumpError.value = ''
      jumping.value = true
      deskUI.afterPaint(() => jumpField.value?.select())
    }
    function jump(event) {
      event.preventDefault()
      const text = jumpField.value?.value.trim()
      const number = Number(text)
      const rows = lines.value.rows
      if (!rows.length) return
      if (!/^\d+$/.test(text) || !rows.some((row) => row.number === number)) {
        jumpError.value = '请输入 ' + rows[0].number + '–' + rows.at(-1).number + ' 之间的行号'
        jumpField.value?.select()
        return
      }
      if (following.value || busy.value) pause('已暂停')
      if (!visible.value.some((row) => row.number === number)) {
        resetFilters()
        flash('已清除筛选并定位到第 ' + number + ' 行')
      }
      jumping.value = false
      deskUI.afterPaint(() => {
        cursor.value = Math.max(
          0,
          matches.value.findIndex((row) => row.number === number),
        )
        target.value = number
        reveal(number, true)
      })
    }
    function exportMarks() {
      if (!markedOnly.value || !matches.value.length) return
      if (following.value || busy.value) pause('已暂停')
      const text = matches.value.map((row) => row.number + '\t' + row.text).join('\n')
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
      link.download = 'termway-bookmarks.txt'
      try {
        link.click()
      } finally {
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      }
    }
    function matchText() {
      return matches.value.map((row) => row.text).join('\n')
    }
    async function copy() {
      try {
        await navigator.clipboard.writeText(matchText())
        flash('已复制匹配行')
      } catch {
        flash('无法复制，请选择文本手动复制。')
      }
    }
    function flash(message) {
      feedback.value = message
      clearTimeout(feedbackTimer)
      feedbackTimer = setTimeout(() => {
        feedback.value = ''
      }, 2200)
    }
    function inspect() {
      if (following.value || busy.value) pause('已暂停')
      window.dispatchEvent(
        new CustomEvent('desk-inspect', {
          detail: {
            text: matchText(),
            label: '日志匹配行',
            format: 'lines',
          },
        }),
      )
    }
    function shortcut(event) {
      if (!(event.ctrlKey || event.metaKey) || event.isComposing) return
      if (event.key.toLowerCase() === 'g') {
        event.preventDefault()
        event.stopPropagation()
        openJump()
      }
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault()
        event.stopPropagation()
        field.value?.select()
      }
    }
    deskUI.track([term, selected, markedOnly], () => {
      target.value = null
      cursor.value = 0
      if (view.value) view.value.scrollTop = 0
    })
    deskUI.track(
      () => props.active,
      (active) => {
        if (!active) suspend()
      },
    )
    deskUI.mountEffect(() => {
      focus()
      document.addEventListener('visibilitychange', visibility)
      document.addEventListener('focusin', focusChanged)
      window.addEventListener('pagehide', suspend)
    })
    deskUI.cleanupEffect(() => {
      pause()
      clearTimeout(feedbackTimer)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('focusin', focusChanged)
      window.removeEventListener('pagehide', suspend)
    })
    deskUI.publish({
      receive,
      focus,
    })
    return () => (
      <>
        <section
          {...deskUI.attributeProps($input)}
          data-ui-78400a2a={''}
          ref={deskUI.attach(area)}
          aria-label={'日志阅读器'}
          className={'sf-log'}
          onKeyDown={($event: any) => {
            deskUI.invoke(shortcut, $event)
            if ($event.key === 'Escape') {
              $event.stopPropagation()
              $event.preventDefault()
              deskUI.invoke(closeOrPause, $event)
            }
          }}
        >
          <header data-ui-78400a2a={''}>
            <button data-ui-78400a2a={''} title={'返回文件预览'} onClick={leave} className={'tool'}>
              <ArrowLeft data-ui-78400a2a={''} size={17} />
            </button>
            <FileText data-ui-78400a2a={''} size={17} className={'file-icon'} />
            <strong data-ui-78400a2a={''} title={$input.source.name} className={'truncate mono'}>
              {deskUI.text($input.source.name)}
            </strong>
            <span data-ui-78400a2a={''} className={'origin'}>
              {deskUI.text($input.demo ? '本地演示' : 'SFTP')}
              {' · 只读'}
            </span>
            <span data-ui-78400a2a={''} className={'spacer'} />
            {tail.value ? (
              <button
                data-ui-78400a2a={''}
                title={'回到打开时的文件预览'}
                onClick={showStart}
                className={'tool head'}
              >
                <ArrowUpToLine data-ui-78400a2a={''} size={15} />
                <span data-ui-78400a2a={''}>{'开头'}</span>
              </button>
            ) : null}
            <button
              data-ui-78400a2a={''}
              disabled={busy.value || following.value}
              title={'查看末尾'}
              className={'tool read'}
              onClick={($event: any) => {
                start(false)
              }}
            >
              <ArrowDownToLine data-ui-78400a2a={''} size={15} />
              <span data-ui-78400a2a={''}>{'查看末尾'}</span>
            </button>
            {busy.value && !following.value ? (
              <button
                data-ui-78400a2a={''}
                className={'action'}
                onClick={($event: any) => {
                  pause('已取消读取')
                }}
              >
                <X data-ui-78400a2a={''} size={14} />
                {'取消读取'}
              </button>
            ) : (
              <button
                data-ui-78400a2a={''}
                title={following.value ? '暂停跟随' : '每 2 秒检查一次日志末尾'}
                className={deskUI.classes('action', {
                  live: following.value,
                })}
                onClick={($event: any) => {
                  following.value ? pause('已暂停') : start(true)
                }}
              >
                <deskUI.Dynamic
                  data-ui-78400a2a={''}
                  as={following.value ? Pause : Play}
                  size={13}
                  fill={'currentColor'}
                />
                {deskUI.text(following.value ? '暂停跟随' : '开始跟随')}
              </button>
            )}
          </header>
          <div data-ui-78400a2a={''} className={'tools'}>
            <label data-ui-78400a2a={''} className={'query'}>
              <Search data-ui-78400a2a={''} size={15} />
              <input
                data-ui-78400a2a={''}
                type={'search'}
                ref={deskUI.attach(field)}
                value={term.value ?? ''}
                spellCheck={'false'}
                autoComplete={'off'}
                maxLength={200}
                placeholder={'搜索当前片段'}
                aria-label={'搜索日志'}
                onChange={($event: any) => {
                  term.value = $event.target.value
                }}
                onKeyDown={($event: any) => {
                  if ($event.key === 'Enter' && !$event.nativeEvent.isComposing) {
                    $event.preventDefault()
                    find($event.shiftKey ? -1 : 1)
                  }
                }}
              />
              {filtered.value ? (
                <span data-ui-78400a2a={''}>
                  {deskUI.text(matches.value.length ? cursor.value + 1 : 0)}
                  {'/'}
                  {deskUI.text(matches.value.length)}
                </span>
              ) : null}
            </label>
            <button
              data-ui-78400a2a={''}
              title={'上一匹配行 (Shift + Enter)'}
              disabled={!filtered.value || !matches.value.length}
              className={'tool'}
              onClick={($event: any) => {
                find(-1)
              }}
            >
              <ChevronUp data-ui-78400a2a={''} size={16} />
            </button>
            <button
              data-ui-78400a2a={''}
              title={'下一匹配行 (Enter)'}
              disabled={!filtered.value || !matches.value.length}
              className={'tool'}
              onClick={($event: any) => {
                find(1)
              }}
            >
              <ChevronDown data-ui-78400a2a={''} size={16} />
            </button>
            <span data-ui-78400a2a={''} className={'spacer'} />
            <button
              data-ui-78400a2a={''}
              title={'复制匹配行'}
              disabled={!matches.value.length}
              onClick={copy}
              className={'tool'}
            >
              <Copy data-ui-78400a2a={''} size={15} />
              <span data-ui-78400a2a={''}>{'复制匹配行'}</span>
            </button>
            <button
              data-ui-78400a2a={''}
              title={'在数据查看器中打开匹配行'}
              disabled={!matches.value.length}
              onClick={inspect}
              className={'tool'}
            >
              <TableProperties data-ui-78400a2a={''} size={16} />
              <span data-ui-78400a2a={''}>{'数据查看器'}</span>
            </button>
          </div>
          <div data-ui-78400a2a={''} role={'group'} aria-label={'日志筛选和上下文'} className={'levels'}>
            <ListFilter data-ui-78400a2a={''} size={15} />
            {deskUI.entries(labels).map(([label, key], $index0) => (
              <React.Fragment key={key}>
                {key !== 'other' || lines.value.counts.other || selected.value === 'other' ? (
                  <button
                    data-ui-78400a2a={''}
                    aria-pressed={selected.value === key}
                    aria-label={'筛选 ' + label}
                    className={deskUI.classes(key)}
                    onClick={($event: any) => {
                      selected.value = key
                    }}
                  >
                    {key !== 'all' ? <i data-ui-78400a2a={''} /> : null}
                    {deskUI.text(label)}
                    <b data-ui-78400a2a={''}>{deskUI.text(lines.value.counts[key])}</b>
                  </button>
                ) : null}
              </React.Fragment>
            ))}
            <div className="log-options">
              <label>
                上下文
                <select
                  aria-label="上下文，匹配行前后各显示"
                  value={radius.value}
                  onChange={(event) => {
                    radius.value = Number(event.target.value)
                    if (!visible.value.some((row) => row.number === target.value)) target.value = null
                    deskUI.afterPaint(() => reveal(currentNumber.value))
                  }}
                >
                  <option value="0">关闭</option>
                  {[1, 2, 5].map((n) => (
                    <option value={n} key={n}>
                      ±{n} 行
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                data-ui-78400a2a=""
                className="tool log-marks"
                aria-pressed={markedOnly.value}
                aria-label="只看书签"
                title="只看书签 · 点击日志行号添加或移除书签"
                disabled={!bookmarks.value.size && !markedOnly.value}
                onClick={() => {
                  if (following.value || busy.value) pause('已暂停，正在查看书签')
                  markedOnly.value = !markedOnly.value
                }}
              >
                <Bookmark size={13} fill={markedOnly.value ? 'currentColor' : 'none'} />
                {bookmarks.value.size || markedOnly.value ? (
                  <>
                    书签 <b>{bookmarks.value.size}</b>
                  </>
                ) : (
                  '点行号加书签'
                )}
              </button>
              {markedOnly.value && (
                <button
                  className="tool"
                  data-ui-78400a2a=""
                  type="button"
                  onClick={exportMarks}
                  title="导出匹配书签的行号和原文，不包含上下文"
                  disabled={!matches.value.length}
                >
                  <Download size={13} />
                  导出书签
                </button>
              )}
            </div>
          </div>
          <div
            data-ui-78400a2a={''}
            role={'status'}
            className={deskUI.classes('strip', {
              live: following.value,
            })}
          >
            {busy.value ? (
              <LoaderCircle data-ui-78400a2a={''} size={13} className={'spin'} />
            ) : (
              <i data-ui-78400a2a={''} />
            )}
            <span data-ui-78400a2a={''}>
              {deskUI.text(
                feedback.value ||
                  status.value ||
                  (busy.value ? '读取中…' : following.value ? '跟随中 · 每 2 秒' : '静态快照'),
              )}
            </span>
            <span data-ui-78400a2a={''} className={'spacer'} />
            {refreshed.value ? (
              <span data-ui-78400a2a={''} className={'stamp mono'}>
                {deskUI.text(refreshed.value)}
              </span>
            ) : null}
            {visible.value.length > matches.value.length && (
              <span className="context-count">上下文 +{visible.value.length - matches.value.length}</span>
            )}
            <span data-ui-78400a2a={''}>
              {deskUI.text(matches.value.length)}
              {' / '}
              {deskUI.text(lines.value.counts.all)}
              {' 行'}
            </span>
          </div>
          {error.value || notice.value ? (
            <div data-ui-78400a2a={''} role={'alert'} className={'alert'}>
              <CircleAlert data-ui-78400a2a={''} size={15} />
              {deskUI.text(error.value || notice.value)}
              <span data-ui-78400a2a={''} className={'spacer'} />
              {error.value ? (
                <button
                  data-ui-78400a2a={''}
                  className={'tool'}
                  onClick={($event: any) => {
                    start(false)
                  }}
                >
                  {'重试'}
                </button>
              ) : null}
              <button
                data-ui-78400a2a={''}
                title={'关闭日志提示'}
                className={'tool'}
                onClick={($event: any) => {
                  error.value = notice.value = ''
                }}
              >
                <X data-ui-78400a2a={''} size={14} />
              </button>
            </div>
          ) : null}
          <div
            data-ui-78400a2a={''}
            tabIndex={0}
            ref={deskUI.attach(view)}
            role={'region'}
            aria-label={'日志文本'}
            className={'log-body mono'}
          >
            {visible.value.map((row, index) => (
              <LogLine
                key={row.number}
                row={row}
                index={index}
                active={row.number === currentNumber.value}
                highlighted={!!(filtered.value || target.value) && row.number === currentNumber.value}
                marked={bookmarks.value.has(row.number)}
                moveLine={moveLine}
                toggleBookmark={toggleBookmark}
              />
            ))}
            {!matches.value.length ? (
              <div data-ui-78400a2a={''} className={'empty'}>
                {deskUI.text(lines.value.total ? '没有匹配的日志行' : '文件为空')}{' '}
                {filtered.value ? (
                  <button data-ui-78400a2a={''} className={'tool'} onClick={resetFilters}>
                    {'重置筛选'}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {jumping.value && (
            <form className="log-jump" onSubmit={jump}>
              <label>
                跳到行{' '}
                <input
                  aria-label="跳到行"
                  ref={deskUI.attach(jumpField)}
                  type="text"
                  maxLength={6}
                  autoComplete="off"
                  inputMode="numeric"
                  aria-invalid={!!jumpError.value}
                  onChange={() => {
                    jumpError.value = ''
                  }}
                />
              </label>
              <button data-ui-78400a2a="" type="submit" className="tool">
                <CornerDownLeft size={13} />
                定位
              </button>
              <button
                data-ui-78400a2a=""
                type="button"
                className="tool"
                onClick={() => {
                  jumping.value = false
                  focus()
                }}
              >
                取消
              </button>
              {jumpError.value ? (
                <span role="alert">{jumpError.value}</span>
              ) : (
                <span>定位隐藏行将清除筛选</span>
              )}
            </form>
          )}
          <footer data-ui-78400a2a={''}>
            <span data-ui-78400a2a={''}>{deskUI.text(range.value)}</span>
            {tail.value?.start ? <span data-ui-78400a2a={''}>{'首行可能不完整'}</span> : null}
            {tail.value && tail.value.end < tail.value.size ? (
              <span data-ui-78400a2a={''}>{'末尾字符待写完'}</span>
            ) : null}
            <span data-ui-78400a2a={''} className={'spacer'} />
            <button
              data-ui-78400a2a=""
              type="button"
              className="tool locate"
              onClick={openJump}
              title="跳到行 (Ctrl / ⌘ + G)"
              disabled={!lines.value.rows.length}
            >
              {lineRange.value} <CornerDownLeft size={13} />
            </button>
            {!tail.value ? (
              <span data-ui-78400a2a={''}>{deskUI.text(formatBytes(frame.value.size))}</span>
            ) : null}
          </footer>
        </section>
      </>
    )
  },
  () => ({ demo: false, active: false }),
)
