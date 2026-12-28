import * as React from 'react'
import * as deskUI from '../web/state'
import {
  Table2,
  GitCompareArrows,
  Activity,
  Monitor,
  Sun,
  Moon,
  RotateCcw,
  Check,
  ChevronDown,
  Database,
  Layers,
  SquareTerminal,
  ArrowUpRight,
  CircleHelp,
  CircleCheck,
  CircleAlert,
  Info,
  Keyboard,
  X,
  Settings2,
  Search,
  PanelsTopLeft,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react'
import { version } from '../../package.json'
import { appName, suite, orderExample } from '../shared/client'
import CommandPalette from './CommandPalette.tsx'
import Comparison from './Comparison.tsx'
import ServiceStatus from '../shared/ServiceStatus.tsx'
import './Shell.module-view.css'

export default deskUI.view(
  'Shell',
  ($input, $send) => {
    const props = $input
    const palette = deskUI.cell(null)
    const service = deskUI.cell(null)
    const comparison = deskUI.cell(null)
    const hasDraft = deskUI.cell(false)
    const DataViewer = deskUI.handle(null)
    const viewer = deskUI.cell(null)
    const hasData = deskUI.cell(false)
    const tableReady = deskUI.cell(false)
    const readTable = () => viewer.value.snapshot()
    async function inspectData(source = undefined) {
      dismiss()
      try {
        DataViewer.value ??= (await import('./DataViewer.tsx')).default
        await deskUI.afterPaint()
        await viewer.value.open(source)
      } catch {
        onNotice({
          detail: {
            type: 'error',
            message: '无法打开查看器，请检查本机服务。',
          },
        })
      }
    }
    function compare() {
      dismiss()
      comparison.value.open()
    }
    const appearance = [
      {
        value: 'system',
        label: '跟随系统',
        icon: Monitor,
      },
      {
        value: 'light',
        label: '浅色',
        icon: Sun,
      },
      {
        value: 'dark',
        label: '深色',
        icon: Moon,
      },
    ]
    const systemTheme = matchMedia('(prefers-color-scheme: dark)')
    const systemDark = deskUI.cell(systemTheme.matches)
    const panel = deskUI.binding($input, 'panel')
    const smallScreen = matchMedia('(max-width: 899px)')
    const mobile = deskUI.cell(smallScreen.matches)
    const open = deskUI.cell(!mobile.value)
    const side = deskUI.cell(null)
    const showExample = deskUI.cell(orderExample)
    function hideExample() {
      showExample.value = false
      if (location.hash === '#example-order')
        history.replaceState(history.state, '', location.pathname + location.search)
    }
    const tools = [
      {
        name: 'ReqTide',
        port: 4311,
        step: '接口',
        label: '接口调试',
        icon: Layers,
        color: '#5655df',
      },
      {
        name: 'RowVista',
        port: 4312,
        step: 'SQL',
        label: '数据库浏览',
        icon: Database,
        color: '#087f78',
      },
      {
        name: 'Termway',
        port: 4313,
        step: '日志',
        label: 'SSH 终端',
        icon: SquareTerminal,
        color: '#5862dc',
      },
    ]
    const otherTools = tools.filter((t) => t.name !== appName)
    const exampleUrl = (tool) => 'http://127.0.0.1:' + tool.port + '/#example-order'
    const dialog = deskUI.cell(null)
    const section = deskUI.cell('')
    const toast = deskUI.cell(null)
    const captureLabel =
      appName === 'ReqTide' ? '取当前响应' : appName === 'Termway' ? '取当前选区' : '取当前内容'
    const accents = [
      { ReqTide: '#5655df', RowVista: '#087f78', Termway: '#5862dc' }[appName],
      '#2465c6',
      '#8050c8',
      '#078263',
      '#c55523',
    ]
    const prefKey = appName + '.ui'
    const pinKey = prefKey + '.pins'
    const pins = deskUI.cell([])
    try {
      const stored = JSON.parse(localStorage.getItem(pinKey))
      if (Array.isArray(stored))
        pins.value = [
          ...new Set(stored.filter((id) => typeof id === 'string' && /^[a-z0-9-]{1,48}$/.test(id))),
        ].slice(0, 4)
    } catch {
      /* Command pins are optional. */
    }
    function togglePin(id) {
      if (pins.value.includes(id)) pins.value = pins.value.filter((x) => x !== id)
      else if (pins.value.length < 4 && commands.value.some((c) => c.id === id))
        pins.value = [...pins.value, id]
      else return
      try {
        localStorage.setItem(pinKey, JSON.stringify(pins.value))
      } catch {
        onNotice({
          detail: {
            type: 'info',
            message: '当前浏览器无法保存固定操作，仅在本页生效。',
          },
        })
      }
    }
    const quick = deskUI.derive(() =>
      pins.value.map((id) => commands.value.find((c) => c.id === id && !c.disabled)).filter(Boolean),
    )
    let saved
    try {
      saved = JSON.parse(localStorage.getItem(prefKey))
    } catch {
      /* Use defaults in private browsing. */
    }
    const mode = deskUI.cell(appearance.some((t) => t.value === saved?.mode) ? saved.mode : 'system')
    const dark = deskUI.derive(() => (mode.value === 'system' ? systemDark.value : mode.value === 'dark'))
    const sideWidth = deskUI.cell(
      Number.isFinite(saved?.width) && saved.width >= 214 && saved.width <= 430 ? saved.width : 254,
    )
    function clampSide(value) {
      sideWidth.value = Math.max(214, Math.min(430, Math.round(value)))
    }
    function keyboardResize(e) {
      if (e.key === 'ArrowLeft') clampSide(sideWidth.value - 12)
      else if (e.key === 'ArrowRight') clampSide(sideWidth.value + 12)
      else if (e.key === 'Home') clampSide(214)
      else if (e.key === 'End') clampSide(430)
      else if (e.key === 'Enter') clampSide(254)
      else return
      e.preventDefault()
    }
    function resize(evt) {
      if (evt.type === 'pointerdown') {
        if (evt.button !== 0) return
        evt.currentTarget.setPointerCapture(evt.pointerId)
      }
      if (evt.currentTarget.hasPointerCapture(evt.pointerId)) {
        clampSide(evt.clientX - 54)
      }
    }
    const accent = deskUI.cell(accents.includes(saved?.accent) ? saved.accent : accents[0])
    const tight = deskUI.cell(saved?.tight === true)
    const font = deskUI.cell([13, 14, 15].includes(saved?.font) ? saved.font : 13)
    const cmd = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
    const keymap = [
      ['命令面板', cmd + ' + Shift + P'],
      ['在命令面板固定操作', cmd + ' + Enter'],
      ['上一个 / 下一个标签', 'Alt + PgUp / PgDn'],
      ['搜索侧栏', cmd + ' + K'],
      ['展开或收起侧栏', cmd + ' + B'],
      ['打开快捷键', 'F1'],
      ['关闭对话框', 'Esc'],
    ]
    let timer
    let saveTimer
    function resetPrefs() {
      mode.value = 'system'
      accent.value = accents[0]
      font.value = 13
      tight.value = false
      sideWidth.value = 254
    }
    function assignTheme() {
      systemDark.value = systemTheme.matches
    }
    function toggleTheme() {
      mode.value = dark.value ? 'light' : 'dark'
    }
    function cycleTab(step) {
      const current = props.openTabs.findIndex((t) => t.active)
      const length = props.openTabs.length
      if (length > 1) props.openTabs[(current + length + step) % length].run()
    }
    const commands = deskUI.derive(() => [
      ...props.actions.map((item) => ({
        ...item,
        group: '常用操作',
      })),
      {
        id: 'inspect',
        label: '数据查看器',
        alias: '表格 转换 JSON CSV TSV 查看数据 解析 日志',
        group: '常用操作',
        icon: Table2,
        run: () => inspectData(),
      },
      {
        id: 'compare',
        label: '内容对比',
        alias: 'diff compare 比较 变化 文本 JSON',
        group: '常用操作',
        icon: GitCompareArrows,
        run: compare,
      },
      ...props.nav.map((item) => ({
        ...item,
        id: 'nav-' + item.id,
        label: '打开' + item.label + '侧栏',
        group: '导航',
        run() {
          panel.value = item.id
          open.value = true
        },
      })),
      {
        id: 'search',
        label: '搜索侧栏',
        group: '导航',
        icon: Search,
        shortcut: cmd + ' + K',
        run: search,
      },
      {
        id: 'sidebar',
        label: open.value ? '收起侧栏' : '展开侧栏',
        group: '导航',
        icon: PanelLeftOpen,
        shortcut: cmd + ' + B',
        run: () => {
          open.value = !open.value
        },
      },
      {
        id: 'theme',
        label: dark.value ? '切换到浅色模式' : '切换到深色模式',
        alias: '外观 主题',
        group: '工作区',
        icon: dark.value ? Sun : Moon,
        run: toggleTheme,
      },
      {
        id: 'settings',
        label: '界面设置',
        group: '工作区',
        icon: Settings2,
        run: () => show('prefs'),
      },
      {
        id: 'service',
        label: '本地服务状态与诊断',
        alias: '重新验证 重连 离线 status',
        group: '工作区',
        icon: Activity,
        run: () => service.value.open(),
      },
      {
        id: 'help',
        label: '快捷键与帮助',
        shortcut: 'F1',
        group: '工作区',
        icon: CircleHelp,
        run: () => show('help'),
      },
    ])
    deskUI.track(
      [dark, accent, tight, font],
      () => {
        document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
        const style = document.documentElement.style
        style.setProperty('--brand', accent.value)
        style.setProperty('--tree-height', tight.value ? '28px' : '33px')
        style.fontSize = font.value + 'px'
      },
      {
        immediate: true,
      },
    )
    function savePrefs() {
      clearTimeout(saveTimer)
      try {
        localStorage.setItem(
          prefKey,
          JSON.stringify({
            mode: mode.value,
            accent: accent.value,
            tight: tight.value,
            font: font.value,
            width: sideWidth.value,
          }),
        )
      } catch {
        /* Private browsing may block storage. */
      }
    }
    deskUI.track([mode, accent, tight, font], savePrefs)
    deskUI.track(sideWidth, () => {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(savePrefs, 150)
    })
    function mediaChange() {
      mobile.value = smallScreen.matches
      open.value = !mobile.value
    }
    function dismiss() {
      if (mobile.value) open.value = false
    }
    function pick(id) {
      if (panel.value === id && open.value) open.value = false
      else {
        panel.value = id
        open.value = true
      }
    }
    async function search() {
      open.value = true
      await deskUI.afterPaint()
      let input = side.value.querySelector('.side-search input')
      if (!input) {
        panel.value = props.nav[0].id
        await deskUI.afterPaint()
        input = side.value.querySelector('.side-search input')
      }
      input?.focus()
      input?.select()
    }
    function show(name) {
      section.value = name
      dialog.value.showModal()
    }
    function onKey(evt) {
      if (evt.defaultPrevented || evt.isComposing || document.querySelector('dialog[open], .overlay')) return
      const mod = (evt.ctrlKey || evt.metaKey) && !evt.shiftKey && !evt.altKey
      if (evt.key === 'Escape' && mobile.value && open.value) return dismiss()
      if (evt.target.closest?.('.xterm')) return
      if ((evt.ctrlKey || evt.metaKey) && evt.shiftKey && !evt.altKey && evt.key.toLowerCase() === 'p')
        palette.value.open()
      else if (evt.altKey && !evt.ctrlKey && !evt.metaKey && ['PageUp', 'PageDown'].includes(evt.key))
        cycleTab(evt.key === 'PageUp' ? -1 : 1)
      else if (mod && evt.key.toLowerCase() === 'k') search()
      else if (mod && evt.key.toLowerCase() === 'b') open.value = !open.value
      else if (evt.key === 'F1') show('help')
      else return
      evt.preventDefault()
    }
    function onSideClick(evt) {
      if (evt.target.closest('.tree-row:not([aria-expanded])')) dismiss()
    }
    function onNotice(event) {
      toast.value = event.detail
      clearTimeout(timer)
      timer = setTimeout(() => {
        toast.value = null
      }, 4000)
    }
    const events = {
      ...(appName === 'Termway' ? { 'desk-inspect': (event) => inspectData(event.detail) } : {}),
      pagehide: savePrefs,
      keydown: onKey,
      'desk-notice': onNotice,
      'desk-dismiss-sidebar': dismiss,
    }
    deskUI.mountEffect(() => {
      systemTheme.addEventListener('change', assignTheme)
      smallScreen.addEventListener('change', mediaChange)
      for (const [key, fn] of Object.entries(events)) window.addEventListener(key, fn)
    })
    deskUI.cleanupEffect(() => {
      savePrefs()
      clearTimeout(timer)
      systemTheme.removeEventListener('change', assignTheme)
      smallScreen.removeEventListener('change', mediaChange)
      for (const [key, fn] of Object.entries(events)) window.removeEventListener(key, fn)
    })
    return () => (
      <>
        <div
          {...deskUI.attributeProps($input)}
          data-ui-05cf74f0={''}
          className={deskUI.classes('desk', {
            expanded: open.value,
          })}
          style={deskUI.styles({
            '--side-width': sideWidth.value + 'px',
          })}
        >
          <header data-ui-05cf74f0={''} className={'desk-head'}>
            <div data-ui-05cf74f0={''} className={'wordmark'}>
              <img data-ui-05cf74f0={''} width={'31'} height={'31'} src={'/mark.svg'} alt={''} />
              <strong data-ui-05cf74f0={''}>{appName}</strong>
            </div>
            {suite ? (
              <React.Fragment>
                <button
                  data-ui-05cf74f0={''}
                  popoverTarget={'workspace-apps'}
                  aria-label={'切换工具'}
                  className={'switcher'}
                >
                  <PanelsTopLeft data-ui-05cf74f0={''} size={16} />
                  <span data-ui-05cf74f0={''}>{'本地工作区'}</span>
                  <ChevronDown data-ui-05cf74f0={''} size={12} />
                </button>
                <div data-ui-05cf74f0={''} id={'workspace-apps'} popover={''}>
                  <strong data-ui-05cf74f0={''}>{'墨圆基础工具'}</strong>
                  {deskUI.entries(otherTools).map(([tool], $index0) => (
                    <a
                      data-ui-05cf74f0={''}
                      key={tool.name}
                      href={'http://127.0.0.1:' + tool.port}
                      target={'_blank'}
                      rel={'noopener noreferrer'}
                      onClick={($event: any) => {
                        $event.currentTarget.parentElement.hidePopover()
                      }}
                    >
                      <span
                        data-ui-05cf74f0={''}
                        className={'app-icon'}
                        style={deskUI.styles({
                          background: tool.color,
                        })}
                      >
                        <deskUI.Dynamic data-ui-05cf74f0={''} as={tool.icon} size={16} />
                      </span>
                      <span data-ui-05cf74f0={''}>
                        {deskUI.text(tool.name)}{' '}
                        <small data-ui-05cf74f0={''}>{deskUI.text(tool.label)}</small>
                      </span>
                      <ArrowUpRight data-ui-05cf74f0={''} size={14} className={'muted'} />
                    </a>
                  ))}
                  <strong data-ui-05cf74f0={''} className={'example-title'}>
                    {'示例订单联查'}
                  </strong>
                  <div data-ui-05cf74f0={''} className={'example-links'}>
                    {deskUI.entries(tools).map(([tool], $index1) => (
                      <a
                        data-ui-05cf74f0={''}
                        key={tool.name}
                        href={exampleUrl(tool)}
                        target={'_blank'}
                        rel={'noopener noreferrer'}
                        onClick={($event: any) => {
                          $event.currentTarget.closest('[popover]').hidePopover()
                        }}
                      >
                        {deskUI.text(tool.step)} <ArrowUpRight data-ui-05cf74f0={''} size={12} />
                      </a>
                    ))}
                  </div>
                </div>
              </React.Fragment>
            ) : (
              <div data-ui-05cf74f0={''} className={'location'}>
                <PanelsTopLeft data-ui-05cf74f0={''} size={15} />
                {' 本地工作区'}
              </div>
            )}
            <button
              data-ui-05cf74f0={''}
              title={'切换侧栏'}
              aria-label={'切换侧栏'}
              aria-expanded={open.value}
              className={'icon-btn collapse'}
              onClick={($event: any) => {
                open.value = !open.value
              }}
            >
              <deskUI.Dynamic
                data-ui-05cf74f0={''}
                as={open.value ? PanelLeftClose : PanelLeftOpen}
                size={17}
              />
            </button>
            <div data-ui-05cf74f0={''} className={'spacer'} />
            <button
              data-ui-05cf74f0={''}
              aria-label={'命令面板'}
              title={'命令面板 (' + cmd + ' + Shift + P)'}
              className={'command-trigger'}
              onClick={($event: any) => {
                palette.value.open()
              }}
            >
              <Search data-ui-05cf74f0={''} size={15} />
              <span data-ui-05cf74f0={''}>{'搜索操作和标签'}</span>
              <kbd data-ui-05cf74f0={''}>
                {deskUI.text(cmd)}
                {' ⇧ P'}
              </kbd>
            </button>
            <div data-ui-05cf74f0={''} className={'spacer second-space'} />
            <div data-ui-05cf74f0={''} className={'desk-tools'}>
              {$input.tools}
            </div>
            <div data-ui-05cf74f0={''} className={'utilities'}>
              <button
                data-ui-05cf74f0={''}
                title={dark.value ? '切换到浅色模式' : '切换到深色模式'}
                aria-label={dark.value ? '切换到浅色模式' : '切换到深色模式'}
                onClick={toggleTheme}
                className={'icon-btn'}
              >
                <deskUI.Dynamic data-ui-05cf74f0={''} as={dark.value ? Sun : Moon} size={17} />
              </button>
              <button
                data-ui-05cf74f0={''}
                title={'快捷键与帮助'}
                aria-label={'快捷键与帮助'}
                className={'icon-btn'}
                onClick={($event: any) => {
                  show('help')
                }}
              >
                <CircleHelp data-ui-05cf74f0={''} size={18} />
              </button>
              <button
                data-ui-05cf74f0={''}
                title={'界面设置'}
                aria-label={'界面设置'}
                className={'icon-btn'}
                onClick={($event: any) => {
                  show('prefs')
                }}
              >
                <Settings2 data-ui-05cf74f0={''} size={18} />
              </button>
            </div>
          </header>
          {mobile.value && open.value ? (
            <button data-ui-05cf74f0={''} aria-label={'收起菜单'} onClick={dismiss} className={'veil'} />
          ) : null}
          <nav data-ui-05cf74f0={''} aria-label={'工作区导航'} className={'rail'}>
            {deskUI.entries($input.nav).map(([item], $index2) => (
              <button
                data-ui-05cf74f0={''}
                key={item.id}
                aria-pressed={open.value && item.id === panel.value}
                title={item.label}
                onClick={($event: any) => {
                  pick(item.id)
                }}
              >
                <deskUI.Dynamic data-ui-05cf74f0={''} as={item.icon} size={19} strokeWidth={1.8} />
                {deskUI.text(item.label)}
              </button>
            ))}
            <div data-ui-05cf74f0={''} className={'rule'} />
            <button
              data-ui-05cf74f0={''}
              aria-label={'数据查看器'}
              title={hasData.value ? '继续查看数据 · 本页有草稿' : '数据查看器'}
              className={deskUI.classes('compare-action', {
                draft: hasData.value,
              })}
              onClick={($event: any) => {
                inspectData()
              }}
            >
              <Table2 data-ui-05cf74f0={''} size={19} />
              {'查看'}
            </button>
            <button
              data-ui-05cf74f0={''}
              aria-label={'内容对比'}
              title={hasDraft.value ? '继续对比 · 本页有草稿' : '内容对比'}
              onClick={compare}
              className={deskUI.classes('compare-action', {
                draft: hasDraft.value,
              })}
            >
              <GitCompareArrows data-ui-05cf74f0={''} size={19} />
              {'对比'}
            </button>
            <button data-ui-05cf74f0={''} title={'搜索侧栏'} onClick={search}>
              <Search data-ui-05cf74f0={''} size={18} />
              {'搜索'}
            </button>
            <div data-ui-05cf74f0={''} className={'spacer'} />
            {quick.value.length ? (
              <div data-ui-05cf74f0={''} role={'group'} aria-label={'已固定操作'} className={'rail-pins'}>
                {deskUI.entries(quick.value).map(([item], $index3) => (
                  <button
                    data-ui-05cf74f0={''}
                    key={item.id}
                    title={item.label}
                    aria-label={'固定操作 · ' + item.label}
                    onClick={item.run}
                  >
                    <deskUI.Dynamic data-ui-05cf74f0={''} as={item.icon} size={17} />
                  </button>
                ))}
              </div>
            ) : null}
            <button
              data-ui-05cf74f0={''}
              className={'rail-settings'}
              onClick={($event: any) => {
                dismiss()
                palette.value.open()
              }}
            >
              <Keyboard data-ui-05cf74f0={''} size={18} />
              {'操作'}
            </button>
            <button
              data-ui-05cf74f0={''}
              className={'rail-settings'}
              onClick={($event: any) => {
                show('prefs')
              }}
            >
              <Settings2 data-ui-05cf74f0={''} size={18} />
              {'界面'}
            </button>
            <span data-ui-05cf74f0={''} title={'墨圆基础工具'} className={'seal'}>
              {'墨'}
            </span>
          </nav>
          <aside
            data-ui-05cf74f0={''}
            ref={deskUI.attach(side)}
            onClick={onSideClick}
            className={'desk-sidebar'}
            style={deskUI.styles(open.value ? {} : { display: 'none' })}
          >
            {$input.sidebar}
          </aside>
          {open.value && !mobile.value ? (
            <div
              data-ui-05cf74f0={''}
              title={'拖动调整侧栏宽度，双击恢复'}
              tabIndex={0}
              role={'separator'}
              aria-label={'侧栏宽度'}
              aria-orientation={'vertical'}
              aria-valuemin={214}
              aria-valuemax={430}
              aria-valuenow={sideWidth.value}
              onKeyDown={keyboardResize}
              onPointerDown={resize}
              onPointerMove={resize}
              className={'desk-grip'}
              onDoubleClick={($event: any) => {
                sideWidth.value = 254
              }}
            />
          ) : null}
          <main data-ui-05cf74f0={''} inert={mobile.value && open.value} className={'desk-main'}>
            {showExample.value ? (
              <nav data-ui-05cf74f0={''} aria-label={'示例订单联查'} className={'example-nav'}>
                <strong data-ui-05cf74f0={''}>{'示例联查'}</strong>
                <span data-ui-05cf74f0={''} className={'mono example-number'}>
                  {'MO20261208108'}
                </span>
                <span data-ui-05cf74f0={''} className={'spacer'} />
                {deskUI.entries(tools).map(([tool], $index4) => (
                  <React.Fragment key={tool.name}>
                    {tool.name === appName ? (
                      <span data-ui-05cf74f0={''} aria-current={'step'}>
                        {deskUI.text(tool.step)}
                      </span>
                    ) : (
                      <a
                        data-ui-05cf74f0={''}
                        href={exampleUrl(tool)}
                        target={'_blank'}
                        rel={'noopener noreferrer'}
                        title={'新标签页打开示例' + tool.step}
                      >
                        {deskUI.text(tool.step)} <ArrowUpRight data-ui-05cf74f0={''} size={12} />
                      </a>
                    )}
                  </React.Fragment>
                ))}
                <button
                  data-ui-05cf74f0={''}
                  title={'关闭联查导航'}
                  onClick={hideExample}
                  className={'icon-btn'}
                >
                  <X data-ui-05cf74f0={''} size={14} />
                </button>
              </nav>
            ) : null}
            {$input.children}
          </main>
          <footer data-ui-05cf74f0={''} className={'desk-status'}>
            <div data-ui-05cf74f0={''} className={'metrics'}>
              {$input.status}
            </div>
            <div data-ui-05cf74f0={''} className={'spacer'} />
            <ServiceStatus data-ui-05cf74f0={''} ref={deskUI.attach(service)} />
            <button
              data-ui-05cf74f0={''}
              title={'快捷键与帮助'}
              onClick={($event: any) => {
                show('help')
              }}
            >
              <Keyboard data-ui-05cf74f0={''} size={14} />
              {' 快捷键'}
            </button>
          </footer>
        </div>
        {DataViewer.value ? (
          <deskUI.Dynamic
            {...deskUI.attributeProps($input)}
            data-ui-05cf74f0={''}
            as={DataViewer.value}
            ref={deskUI.attach(viewer)}
            read={$input.readComparison}
            captureLabel={captureLabel}
            onDraft={($event: any) => {
              hasData.value = $event
            }}
            onReady={($event: any) => {
              tableReady.value = $event
            }}
            onCompare={($event: any) => {
              comparison.value.open(true)
            }}
          />
        ) : null}
        <Comparison
          {...deskUI.attributeProps($input)}
          data-ui-05cf74f0={''}
          ref={deskUI.attach(comparison)}
          fromViewer={tableReady.value ? readTable : undefined}
          read={$input.readComparison}
          captureLabel={captureLabel}
          onDraft={($event: any) => {
            hasDraft.value = $event
          }}
        />
        <CommandPalette
          {...deskUI.attributeProps($input)}
          data-ui-05cf74f0={''}
          ref={deskUI.attach(palette)}
          pins={pins.value}
          onPin={togglePin}
          commands={commands.value}
          tabs={$input.openTabs}
        />
        <dialog
          {...deskUI.attributeProps($input)}
          data-ui-05cf74f0={''}
          ref={deskUI.attach(dialog)}
          aria-labelledby={'workspace-dialog-title'}
          className={'desk-dialog'}
          onClick={($event: any) => {
            if ($event.target === $event.currentTarget) {
              dialog.value.close()
            }
          }}
        >
          <div data-ui-05cf74f0={''} className={'dialog-inner'}>
            <div data-ui-05cf74f0={''} className={'dialog-title'}>
              <span data-ui-05cf74f0={''} id={'workspace-dialog-title'}>
                {deskUI.text(section.value === 'prefs' ? '界面设置' : '快捷键与帮助')}
              </span>
              <button
                data-ui-05cf74f0={''}
                aria-label={'关闭'}
                className={'icon-btn'}
                onClick={($event: any) => {
                  dialog.value.close()
                }}
              >
                <X data-ui-05cf74f0={''} size={17} />
              </button>
            </div>
            {section.value === 'prefs' ? (
              <React.Fragment>
                <div data-ui-05cf74f0={''} role={'group'} aria-label={'外观模式'} className={'appearance'}>
                  {deskUI.entries(appearance).map(([option], $index5) => (
                    <button
                      data-ui-05cf74f0={''}
                      key={option.value}
                      aria-pressed={mode.value === option.value}
                      onClick={($event: any) => {
                        mode.value = option.value
                      }}
                    >
                      <deskUI.Dynamic data-ui-05cf74f0={''} as={option.icon} size={17} />
                      {deskUI.text(option.label)}
                    </button>
                  ))}
                </div>
                <div data-ui-05cf74f0={''} className={'pref'}>
                  {'强调色'}
                  <div data-ui-05cf74f0={''} className={'options'}>
                    {deskUI.entries(accents).map(([color, i], $index6) => (
                      <button
                        data-ui-05cf74f0={''}
                        key={color}
                        aria-pressed={accent.value === color}
                        aria-label={['默认', '蓝色', '紫色', '绿色', '橙色'][i]}
                        className={'swatch'}
                        style={deskUI.styles({
                          background: color,
                        })}
                        onClick={($event: any) => {
                          accent.value = color
                        }}
                      >
                        {accent.value === color ? <Check data-ui-05cf74f0={''} size={15} /> : null}
                      </button>
                    ))}
                  </div>
                </div>
                <div data-ui-05cf74f0={''} className={'pref'}>
                  {'基础字号'}
                  <div data-ui-05cf74f0={''} className={'options'}>
                    {deskUI.entries([13, 14, 15]).map(([size], $index7) => (
                      <button
                        data-ui-05cf74f0={''}
                        key={size}
                        aria-pressed={font.value === size}
                        className={deskUI.classes('btn sm', {
                          chosen: font.value === size,
                        })}
                        onClick={($event: any) => {
                          font.value = size
                        }}
                      >
                        {deskUI.text(size)}
                        {' px'}
                      </button>
                    ))}
                  </div>
                </div>
                <div data-ui-05cf74f0={''} className={'pref'}>
                  {'侧栏间距'}
                  <div data-ui-05cf74f0={''} className={'options'}>
                    <button
                      data-ui-05cf74f0={''}
                      aria-pressed={!tight.value}
                      className={deskUI.classes('btn sm', {
                        chosen: !tight.value,
                      })}
                      onClick={($event: any) => {
                        tight.value = false
                      }}
                    >
                      {'标准'}
                    </button>
                    <button
                      data-ui-05cf74f0={''}
                      aria-pressed={tight.value}
                      className={deskUI.classes('btn sm', {
                        chosen: tight.value,
                      })}
                      onClick={($event: any) => {
                        tight.value = true
                      }}
                    >
                      {'紧凑'}
                    </button>
                  </div>
                </div>
              </React.Fragment>
            ) : (
              <React.Fragment>
                {deskUI.entries(keymap).map(([[name, key]], $index8) => (
                  <div data-ui-05cf74f0={''} key={key} className={'shortcut'}>
                    {deskUI.text(name)}
                    <kbd data-ui-05cf74f0={''}>{deskUI.text(key)}</kbd>
                  </div>
                ))}
                <div data-ui-05cf74f0={''} className={'tips'}>
                  {$input.help}
                </div>
              </React.Fragment>
            )}
            <div data-ui-05cf74f0={''} className={'dialog-credit'}>
              墨圆 · {appName} v{deskUI.text(version)}{' '}
              {section.value === 'prefs' ? (
                <button data-ui-05cf74f0={''} onClick={resetPrefs} className={'btn sm ghost'}>
                  <RotateCcw data-ui-05cf74f0={''} size={13} />
                  {'恢复默认'}
                </button>
              ) : null}
            </div>
          </div>
        </dialog>
        {toast.value ? (
          <div
            {...deskUI.attributeProps($input)}
            data-ui-05cf74f0={''}
            role={'status'}
            className={deskUI.classes('desk-toast', toast.value.type)}
          >
            <deskUI.Dynamic
              data-ui-05cf74f0={''}
              as={
                toast.value.type === 'error' ? CircleAlert : toast.value.type === 'info' ? Info : CircleCheck
              }
              size={17}
            />
            <span data-ui-05cf74f0={''}>{deskUI.text(toast.value.message)}</span>
            <button
              data-ui-05cf74f0={''}
              aria-label={'关闭提示'}
              onClick={($event: any) => {
                toast.value = null
              }}
            >
              <X data-ui-05cf74f0={''} size={15} />
            </button>
          </div>
        ) : null}
      </>
    )
  },
  () => ({ actions: (() => [])(), openTabs: (() => [])() }),
)
