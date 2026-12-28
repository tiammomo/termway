import * as React from 'react'
import * as deskUI from '../packages/web/state'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import '@xterm/xterm/css/xterm.css'
import {
  ArrowDown,
  ArrowUp,
  CaseSensitive,
  Copy,
  Eraser,
  FolderOpen,
  Maximize,
  Minimize,
  Minus,
  Plus,
  Power,
  RotateCw,
  Search,
  ShieldCheck,
  WholeWord,
  X,
  Zap,
} from 'lucide-react'
import { notify, socket } from '../packages/shared/client'
import { demoShell } from './ssh-demo.js'
import { palettes, xtermOptions } from './ssh-themes.js'
import { tailInterval } from './ssh-logs.js'

export default deskUI.view(
  'ssh-terminal',
  ($input, $send) => {
    const props = $input
    const emit = $send
    const area = deskUI.cell(null)
    const challenge = deskUI.cell(null)
    const fingerprint = deskUI.cell('')
    const trustJump = deskUI.cell(false)
    const verifying = deskUI.derive(() => trustJump.value ? props.profile.jump : props.profile)
    const state = deskUI.cell('connecting')
    const fullscreen = deskUI.cell(false)
    const filePanel = deskUI.handle(null)
    const files = deskUI.cell(null)
    const filesOpen = deskUI.cell(false)
    const fileToggle = deskUI.cell(null)
    // The gateway rate-limits tail reads per SSH transport. Keep the same
    // boundary even if a file browser or its reader is closed and reopened.
    let nextTailAt = 0
    function reserveTail() {
      const now = performance.now()
      if (now < nextTailAt) return Math.ceil(nextTailAt - now)
      nextTailAt = now + tailInterval + 100
      return 0
    }
    const searchOpen = deskUI.cell(false)
    const searchInput = deskUI.cell(null)
    const query = deskUI.cell('')
    const noMatches = deskUI.cell(false)
    const caseSensitive = deskUI.cell(false)
    const wholeWord = deskUI.cell(false)
    const reason = deskUI.cell('')
    const fontSize = deskUI.cell(props.prefs.fontSize)
    const visible = deskUI.derive(() => props.index >= 0)
    const address = deskUI.derive(
      () => props.profile.username + '@' + (props.profile.demo ? props.profile.name : props.profile.host),
    )
    const themeStyle = deskUI.derive(() => ({
      '--ssh-bg': palettes[props.prefs.theme].colors.background,
    }))
    const label = deskUI.derive(
      () =>
        ({
          connecting: '正在连接',
          verify: '核对指纹',
          ready: props.profile.demo ? '本地演示' : 'SSH 已连接',
          closed: '已断开',
        })[state.value],
    )
    const term = new Terminal({
      ...xtermOptions(props.prefs),
      fontWeightBold: 650,
      allowProposedApi: false,
      rightClickSelectsWord: true,
      disableStdin: true,
    })
    const fit = new FitAddon()
    const search = new SearchAddon()
    let observer,
      socketClient,
      demoInput,
      deadline,
      disposed = false,
      untouched = true
    let bytesInFlight = 0
    function setState(value) {
      state.value = value
      emit('state', value)
    }
    function send(data) {
      if (socketClient?.readyState !== WebSocket.OPEN) return false
      if (socketClient.bufferedAmount > 1024 * 1024) {
        disconnect('本机服务未能及时接收输入，请检查连接。')
        return false
      }
      socketClient.send(JSON.stringify(data))
      return true
    }
    function waitFor(ms, message) {
      clearTimeout(deadline)
      deadline = setTimeout(() => disconnect(message), ms)
    }
    function disconnect(message = '') {
      if (state.value === 'closed') return
      clearTimeout(deadline)
      setState('closed')
      challenge.value?.close()
      demoInput = null
      filesOpen.value = false
      const ws = socketClient
      socketClient = null
      if (ws) {
        ws.onopen = ws.onclose = ws.onmessage = ws.onerror = null
        if (ws.readyState === WebSocket.OPEN)
          ws.send(
            JSON.stringify({
              type: 'disconnect',
            }),
          )
        ws.close()
      }
      term.options.disableStdin = true
      reason.value = message || '会话已结束'
    }
    function trust() {
      const pin = trustJump.value ? props.jumpPin : props.pin
      if (pin && pin !== fingerprint.value) return disconnect('主机密钥冲突，已取消连接。')
      if (
        !send({
          type: 'trust',
          trustJump: trustJump.value,
          fingerprint: fingerprint.value,
        })
      )
        return disconnect('本机服务连接中断。')
      emit(trustJump.value ? 'jumpPin' : 'pin', fingerprint.value)
      challenge.value.close()
      setState('connecting')
    }
    function receive({ data }) {
      if (data instanceof ArrayBuffer) {
        if (bytesInFlight + data.byteLength > 8 * 1024 * 1024) return disconnect('终端输出过快，已停止接收。')
        bytesInFlight += data.byteLength
        term.write(new Uint8Array(data), () => {
          bytesInFlight -= data.byteLength
        })
        return
      }
      const msg = JSON.parse(data)
      if (msg.type === 'files') return files.value?.receive(msg)
      if (msg.type === 'verify') {
        if (msg.jump && !props.profile.jump) return disconnect('未请求跳板机，已取消连接。')
        trustJump.value = !!msg.jump
        setState('verify')
        fingerprint.value = msg.fingerprint
        challenge.value.showModal()
      } else if (msg.type === 'ready') {
        clearTimeout(deadline)
        term.options.disableStdin = false
        setState('ready')
        if (document.activeElement === document.body) focus()
      } else if (msg.type === 'error') {
        notify(msg.message, 'error')
        disconnect(msg.message)
      } else if (msg.type === 'closed') disconnect('远程主机已结束会话。')
    }
    function launchDemo() {
      demoInput = demoShell(term, props.profile, disconnect)
    }
    function start(credentials = undefined) {
      nextTailAt = 0
      setState('connecting')
      searchOpen.value = false
      query.value = ''
      noMatches.value = false
      term.reset()
      term.options.disableStdin = !props.profile.demo
      reason.value = ''
      measure()
      if (props.profile.demo) {
        untouched = true
        launchDemo()
        setState('ready')
        focus()
        return
      }
      let ws
      try {
        ws = socket('/api/ssh')
      } catch {
        return disconnect('无法打开本机连接，请在底栏检查本地服务。')
      }
      waitFor(8_000, '本机服务没有响应，请在底栏检查服务后重连。')
      ws.binaryType = 'arraybuffer'
      socketClient = ws
      ws.onopen = () => {
        if (socketClient !== ws) return
        waitFor(props.profile.jump ? 160_000 : 80_000, '等待 SSH 服务响应超时，请检查远端状态后重连。')
        const { username, host, port, auth } = props.profile
        const message = {
          type: 'connect',
          username,
          host,
          port,
          auth,
          fingerprint: props.pin,
          ...credentials,
          rows: term.rows,
          cols: term.cols,
        }
        if (message.jump) message.jump.fingerprint = props.jumpPin
        if (new TextEncoder().encode(JSON.stringify(message)).length > 128 * 1024)
          return disconnect('连接参数超过 128 KiB，请检查私钥文件大小。')
        send(message)
        credentials = null
        ws.onopen = null
      }
      ws.onmessage = (event) => {
        if (socketClient === ws) receive(event)
      }
      ws.onerror = ws.onclose = () => {
        if (socketClient === ws) disconnect('本机通道已断开，请在底栏检查服务后重连。')
      }
    }
    function input(data, binary = false) {
      if (state.value !== 'ready' || !props.active || !visible.value) return
      if (demoInput) {
        untouched = false
        return demoInput(data)
      }
      if (
        !send({
          type: 'input',
          data,
          binary,
        })
      )
        disconnect('本机连接已关闭，请重新连接。')
    }
    function paste(event) {
      if (!props.active || !visible.value) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      const text = event.clipboardData?.getData('text/plain') || ''
      if (text.length > 16000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(text)) {
        event.preventDefault()
        event.stopPropagation()
        notify('已阻止过长或包含控制字符的粘贴。', 'error')
      } else if (
        /[\r\n]/.test(text) &&
        (props.profile.demo ||
          !window.confirm('粘贴内容包含换行，可能立即执行命令。确认要发送到 ' + props.profile.host + ' 吗？'))
      ) {
        event.preventDefault()
        event.stopPropagation()
        if (props.profile.demo) notify('演示会话请逐行输入命令。', 'info')
      }
    }
    // A held activation key must never dismiss another layer, activate the
    // returning toggle or reach the PTY. Normal xterm key repeat is independent.
    function guardFileKeys(event) {
      if (!event.repeat || !event.target.closest('.ssh-files, .ssh-file-toggle')) return
      if (
        event.key === 'Escape' ||
        event.key === 'Enter' ||
        (event.key === ' ' && event.target.closest('button'))
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    async function toggleFiles(open, event = undefined) {
      if (state.value !== 'ready') return notify('请先连接终端。', 'info')
      if (!open && files.value?.allowClose?.() === false) return
      filesOpen.value = open
      searchOpen.value = false
      if (open && !filePanel.value) {
        try {
          const panel = await import('./ssh-filesPanel.tsx')
          if (disposed || !filesOpen.value) return
          if (!props.active) {
            filesOpen.value = false
            return
          }
          filePanel.value = panel.default
        } catch {
          filesOpen.value = false
          notify('文件浏览器加载失败，请检查本机服务后重试。', 'error')
        }
      }
      await deskUI.afterPaint()
      if (!open && event?.detail === 0) {
        if (props.active && visible.value)
          fileToggle.value?.focus({
            preventScroll: true,
          })
      } else focus()
    }
    function insert(command, clickCount = 1) {
      if (!props.active || !visible.value) return
      if (state.value !== 'ready') return notify('请先连接终端。', 'info')
      if (filesOpen.value) return notify('请先关闭文件浏览器，再插入命令。', 'info')
      // Subsequent clicks focus the button again. Restore the terminal without
      // inserting the same snippet twice. Keyboard activations have detail 0.
      if (clickCount > 1) return focus()
      if (/[\x00-\x1f\x7f-\x9f]/u.test(command)) return notify('命令不能包含控制字符。', 'error')
      if (props.profile.demo) {
        if (command.length > 1024) return notify('演示命令最多 1024 个字符。', 'error')
        if (
          demoInput?.(command, {
            requireEmpty: true,
          })
        )
          untouched = false
        else notify('当前行已有输入。请先执行，或按 Ctrl+C 清空后再填入。', 'info')
      } else {
        // Only the remote shell knows its current line. Insert without a newline.
        term.paste(command)
      }
      searchOpen.value = false
      focus()
    }
    async function quickInsert(command, clickCount) {
      emit('choose')
      await deskUI.afterPaint()
      insert(command, clickCount)
    }
    async function copy() {
      if (!term.hasSelection()) return notify('请先在终端中选中文本。', 'info')
      try {
        await navigator.clipboard.writeText(term.getSelection())
        notify('已复制选中内容')
      } catch {
        notify('无法访问剪贴板，请检查浏览器权限。', 'error')
      }
    }
    function find(previous = false, incremental = false) {
      if (!query.value) {
        term.clearSelection()
        noMatches.value = false
      } else {
        const options = {
          caseSensitive: caseSensitive.value,
          wholeWord: wholeWord.value,
          incremental,
        }
        noMatches.value = !(previous
          ? search.findPrevious(query.value, options)
          : search.findNext(query.value, options))
      }
    }
    async function toggleSearch(open) {
      filesOpen.value = false
      searchOpen.value = open
      await deskUI.afterPaint()
      if (open) {
        searchInput.value?.select()
        if (query.value) find()
      } else focus()
    }
    function focus() {
      if (disposed || !props.active || !visible.value || document.querySelector('dialog[open]')) return
      if (filesOpen.value) files.value?.focus()
      else if (searchOpen.value) searchInput.value?.focus()
      else term.focus()
    }
    function measure() {
      if (disposed || !visible.value || !area.value?.offsetWidth || !term.element) return
      const breakpoint = () => [term.cols >= 60, term.cols >= 56 && term.rows > 20, term.rows < 16].join()
      const before = breakpoint()
      fit.fit()
      if (demoInput && untouched && before !== breakpoint()) {
        term.write('\x1b[2J\x1b[3J\x1b[H')
        launchDemo()
      }
      emit('size', {
        cols: term.cols,
        rows: term.rows,
      })
    }
    function zoom(by) {
      fontSize.value = Math.min(24, Math.max(10, fontSize.value + by))
      term.options.fontSize = fontSize.value
      measure()
      focus()
    }
    function keyHandler(event) {
      if (event.type !== 'keydown') return true
      if ((event.ctrlKey || event.metaKey) && event.shiftKey) {
        const key = event.key.toLowerCase()
        if (key === 'arrowleft' || key === 'arrowright') {
          event.preventDefault()
          emit('cycle', key === 'arrowleft' ? -1 : 1)
          return false
        }
        if (key === 'f' || key === 'c') {
          event.preventDefault()
          key === 'f' ? toggleSearch(true) : copy()
          return false
        }
      }
      if (fullscreen.value && event.key === 'Escape') {
        fullscreen.value = false
        return false
      }
      return true
    }
    deskUI.track(
      () => props.active,
      (active) => {
        if (!active) {
          fullscreen.value = false
          term.blur()
        }
      },
    )
    deskUI.track(visible, async (shown) => {
      if (shown) {
        await deskUI.afterPaint()
        measure()
      }
    })
    deskUI.track(
      () => props.prefs,
      async (value) => {
        fontSize.value = value.fontSize
        term.options = xtermOptions(value)
        await deskUI.afterPaint()
        measure()
      },
    )
    deskUI.mountEffect(async () => {
      // Measure only after the bundled monospace face is available to xterm.
      if (props.profile.demo) {
        await document.fonts.load('14px "JetBrains Mono Variable"', 'W').catch(() => {})
        if (disposed) return
      }
      term.options.fontFamily = getComputedStyle(area.value).getPropertyValue('--mono').trim() || 'monospace'
      term.loadAddon(fit)
      term.loadAddon(search)
      term.open(area.value)
      term.attachCustomKeyEventHandler(keyHandler)
      term.onData((data) => input(data))
      term.onBinary((data) => input(data, true))
      term.onResize(({ cols, rows }) =>
        send({
          type: 'resize',
          cols,
          rows,
        }),
      )
      observer = new ResizeObserver(measure)
      observer.observe(area.value)
      document.fonts.ready.then(() => {
        if (disposed) return
        term.clearTextureAtlas()
        measure()
      })
      if (props.profile.demo) {
        start()
        if (props.profile.exampleLog && props.active) {
          await toggleFiles(true)
          files.value?.showExample()
        }
      }
    })
    deskUI.cleanupEffect(() => {
      observer?.disconnect()
      disconnect()
      disposed = true
      term.dispose()
    })
    deskUI.publish({
      start,
      insert,
      focus,
      toggleFiles,
      selection: () => term.getSelection(),
    })
    return () => (
      <>
        <section
          {...deskUI.attributeProps($input)}
          aria-label={$input.name + ' · ' + address.value}
          onKeyDownCapture={guardFileKeys}
          className={deskUI.classes('ssh-pane', [
            'ssh-' + $input.prefs.theme,
            {
              'ssh-max': fullscreen.value,
              'ssh-focused': $input.active,
              'ssh-second': $input.index === 1,
            },
          ])}
          style={deskUI.styles(visible.value ? {} : { display: 'none' }, themeStyle.value)}
          onPointerDownCapture={($event: any) => {
            $send('choose')
          }}
          onFocusCapture={($event: any) => {
            $send('choose')
          }}
        >
          <div
            className={'ssh-toolbar'}
            onClick={($event: any) => {
              if ($event.target === $event.currentTarget) {
                deskUI.invoke(focus, $event)
              }
            }}
          >
            {$input.split ? (
              <button title={$input.name + ' · 点击切换输入目标'} onClick={focus} className={'ssh-position'}>
                {deskUI.text($input.index + 1)}
              </button>
            ) : null}
            <span className={deskUI.classes('ssh-indicator', state.value)} />
            <button
              title={address.value + ' · 双击重命名标签'}
              onClick={focus}
              className={'ssh-user mono truncate'}
              onDoubleClick={($event: any) => {
                $send('rename')
              }}
            >
              {deskUI.text(address.value)}
            </button>
            <span className={deskUI.classes('ssh-label', state.value)}>{deskUI.text(label.value)}</span>

            <span className={'spacer'} />
            {state.value === 'ready' ? (
              <button
                ref={deskUI.attach(fileToggle)}
                title={'文件浏览器'}
                aria-label={'文件浏览器'}
                aria-expanded={filesOpen.value}
                className={'ssh-file-toggle'}
                onClick={($event: any) => {
                  toggleFiles(!filesOpen.value, $event)
                }}
              >
                <FolderOpen size={16} />
                <span>{'文件'}</span>
              </button>
            ) : null}
            <button
              title={'搜索终端 (Ctrl + Shift + F)'}
              className={'icon-btn'}
              onClick={($event: any) => {
                toggleSearch(!searchOpen.value)
              }}
            >
              <Search size={16} />
            </button>
            <button title={'复制选中内容'} onClick={copy} className={'icon-btn ssh-wider'}>
              <Copy size={15} />
            </button>
            <button
              title={'清除滚动记录'}
              className={'icon-btn ssh-wider'}
              onClick={($event: any) => {
                term.clear()
                focus()
              }}
            >
              <Eraser size={16} />
            </button>
            <span className={'ssh-divider ssh-wider'} />
            <button
              title={'缩小字号'}
              disabled={fontSize.value === 10}
              className={'icon-btn ssh-wider'}
              onClick={($event: any) => {
                zoom(-1)
              }}
            >
              <Minus size={14} />
            </button>
            <span className={'mono ssh-wider'}>{deskUI.text(fontSize.value)}</span>
            <button
              title={'放大字号'}
              disabled={fontSize.value === 24}
              className={'icon-btn ssh-wider'}
              onClick={($event: any) => {
                zoom(1)
              }}
            >
              <Plus size={14} />
            </button>
            <span className={'ssh-divider ssh-wider'} />
            <button
              title={fullscreen.value ? '退出全屏' : '全屏终端'}
              className={'icon-btn'}
              onClick={($event: any) => {
                fullscreen.value = !fullscreen.value
                focus()
              }}
            >
              <deskUI.Dynamic as={fullscreen.value ? Minimize : Maximize} size={15} />
            </button>
            {state.value !== 'closed' ? (
              <button
                title={'断开连接'}
                className={'icon-btn ssh-power'}
                onClick={($event: any) => {
                  disconnect()
                }}
              >
                <Power size={16} />
              </button>
            ) : (
              <button
                title={'重新连接'}
                className={'icon-btn'}
                onClick={($event: any) => {
                  $input.profile.demo ? start() : $send('reconnect')
                }}
              >
                <RotateCw size={15} />
              </button>
            )}
          </div>
          {searchOpen.value ? (
            <div
              role={'search'}
              className={'ssh-find'}
              onKeyDown={($event: any) => {
                if ($event.key === 'Escape') {
                  toggleSearch(false)
                }
              }}
            >
              <input
                ref={deskUI.attach(searchInput)}
                value={query.value ?? ''}
                placeholder={'查找终端文本'}
                aria-label={'查找终端文本'}
                maxLength={512}
                className={deskUI.classes({
                  'no-match': noMatches.value,
                })}
                onChange={($event: any) => {
                  deskUI.invoke(($event: any) => {
                    query.value = $event.target.value
                  }, $event)
                  deskUI.invoke(($event: any) => {
                    find(false, true)
                  }, $event)
                }}
                onKeyDown={($event: any) => {
                  if ($event.key === 'Enter') {
                    find($event.shiftKey)
                  }
                }}
              />
              <span
                role={'status'}
                className={deskUI.classes({
                  missing: noMatches.value,
                })}
              >
                {deskUI.text(query.value ? (noMatches.value ? '未找到' : '已定位') : '')}
              </span>
              <button
                title={'区分大小写'}
                aria-pressed={caseSensitive.value}
                className={'icon-btn'}
                onClick={($event: any) => {
                  caseSensitive.value = !caseSensitive.value
                  find(false, true)
                  searchInput.value?.focus()
                }}
              >
                <CaseSensitive size={17} />
              </button>
              <button
                title={'全字匹配'}
                aria-pressed={wholeWord.value}
                className={'icon-btn'}
                onClick={($event: any) => {
                  wholeWord.value = !wholeWord.value
                  find(false, true)
                  searchInput.value?.focus()
                }}
              >
                <WholeWord size={16} />
              </button>
              <button
                title={'上一处'}
                disabled={!query.value}
                className={'icon-btn'}
                onClick={($event: any) => {
                  find(true)
                }}
              >
                <ArrowUp size={15} />
              </button>
              <button
                title={'下一处'}
                disabled={!query.value}
                className={'icon-btn'}
                onClick={($event: any) => {
                  find()
                }}
              >
                <ArrowDown size={15} />
              </button>
              <button
                title={'关闭搜索'}
                className={'icon-btn'}
                onClick={($event: any) => {
                  toggleSearch(false)
                }}
              >
                <X size={15} />
              </button>
            </div>
          ) : null}
          <div className={'ssh-content'}>
            <div ref={deskUI.attach(area)} onPasteCapture={paste} className={'ssh-xterm'} />
            {filesOpen.value && filePanel.value ? (
              <deskUI.Dynamic
                as={filePanel.value}
                ref={deskUI.attach(files)}
                send={send}
                address={address.value + ' · ' + $input.profile.port +
                  ($input.profile.jump ? '（经 ' + $input.profile.jump.host + ':' + $input.profile.jump.port + '）' : '')}
                demo={$input.profile.demo}
                active={$input.active}
                reserveTail={reserveTail}
                onTransfer={value => emit('transfer', value)}
                onClose={($event: any) => {
                  toggleFiles(false, $event)
                }}
              />
            ) : null}
          </div>
          {!$input.profile.demo && state.value === 'connecting' ? (
            <div role={'status'} className={'ssh-connecting'}>
              <span className={'truncate'}>
                {'正在建立 SSH 会话 · '}
                {deskUI.text(address.value)}
              </span>
              <button
                className={'btn sm'}
                onClick={($event: any) => {
                  disconnect('已取消连接。')
                }}
              >
                {'取消连接'}
              </button>
            </div>
          ) : null}

          {state.value === 'closed' ? (
            <div className={'ssh-disconnected'}>
              <span role={'status'}>{deskUI.text(reason.value)}</span>
              <button
                className={'btn primary'}
                onClick={($event: any) => {
                  $input.profile.demo ? start() : $send('reconnect')
                }}
              >
                <RotateCw size={14} />
                {'重新连接'}
              </button>
            </div>
          ) : null}
          {$input.prefs.shortcuts && !filesOpen.value ? (
            <div className={'ssh-commands'}>
              <span className={'ssh-quick'}>
                <Zap size={15} />
                {'快捷命令'}
              </span>
              {deskUI.entries($input.snippets).map(([item], $index0) => (
                <button
                  key={item.id}
                  title={item.label + ' · 插入命令，回车执行'}
                  disabled={state.value !== 'ready'}
                  className={'mono'}
                  onClick={($event: any) => {
                    quickInsert(item.command, $event.detail)
                  }}
                >
                  {deskUI.text(item.command)}
                </button>
              ))}
            </div>
          ) : null}
        </section>
        <deskUI.Portal>
          <dialog
            ref={deskUI.attach(challenge)}
            aria-label={'核对主机指纹'}
            className={'modal ssh-dialog'}
            onCancel={($event: any) => {
              $event.preventDefault()
              disconnect('已取消连接。')
            }}
          >
            <h2>
              <ShieldCheck size={20} />
              {trustJump.value ? '核对跳板机指纹' : '核对主机指纹'}
            </h2>
            <p>
              {trustJump.value ? '跳板机 ' : $input.profile.jump ? '经跳板机连接目标主机 ' : '首次连接 '}
              {deskUI.text(verifying.value.host)}
              {':'}
              {deskUI.text(verifying.value.port)}
              {'。请通过可信渠道向管理员核对 SHA256 指纹，确认一致后再继续认证。'}
            </p>
            <code>{deskUI.text(fingerprint.value)}</code>
            <div className={'ssh-actions'}>
              <button
                autoFocus={true}
                className={'btn'}
                onClick={($event: any) => {
                  disconnect('已取消连接。')
                }}
              >
                {'取消'}
              </button>
              <button onClick={trust} className={'btn primary'}>
                {'信任并连接'}
              </button>
            </div>
          </dialog>
        </deskUI.Portal>
      </>
    )
  },
  () => ({ active: false, split: false }),
)
