import { endpoint, routeFields, validRoute } from './ssh-route'
import * as React from 'react'
import * as deskUI from '../packages/web/state'
import {
  ArrowLeftRight,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  Columns2,
  Fingerprint,
  Folder,
  FolderOpen,
  KeyRound,
  Monitor,
  PanelsTopLeft,
  Pencil,
  Plus,
  Rows2,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  SquareTerminal,
  Star,
  Trash2,
  X,
  Zap,
} from 'lucide-react'
import Shell from '../packages/core/Shell.tsx'
import SshProfile from './ssh-profile.tsx'
import SshPreferences from './ssh-preferences.tsx'
import { sessionLimit, useWorkspace } from './ssh-workspace.js'
import Sessions from './ssh-sessions'
import { preferences } from './ssh-themes.js'
import SshTerminal from './ssh-terminal.tsx'
import { managed, orderExample, closeSidebar, notify } from '../packages/shared/client'
import { demos } from './ssh-demo.js'
import './ssh.css'

export default deskUI.view('App', ($input, $send) => {
  const nav = [
    {
      id: 'hosts',
      label: '主机',
      icon: Server,
    },
    {
      id: 'snippets',
      label: '命令',
      icon: SquareTerminal,
    },
    {
      id: 'pins',
      label: '指纹',
      icon: Fingerprint,
    },
  ]
  const builtin = [
    ['当前目录', 'pwd'],
    ['列出文件', 'ls -lah'],
    ['磁盘用量', 'df -h'],
    ['查看内存', 'free -h'],
    ['运行时间', 'uptime'],
    ['系统版本', 'uname -a'],
  ].map(([label, command]) => ({
    id: command,
    label,
    command,
    builtin: true,
  }))
  const panel = deskUI.cell('hosts')
  const filter = deskUI.cell('')
  const collapsed = deskUI.cell(new Set())
  const {
    tabs,
    view,
    selected,
    current,
    terminals,
    stage,
    splitStyle,
    splitActive,
    switchTabs,
    wide,
    limits,
    ratio,
    resize,
    resizeByKey,
    direction,
    choose,
    activate,
    open,
    changeLayout,
    swap,
    closeTab,
    closeConfirmed,
    pair,
    closeDisconnected,
    cycle,
    moveTab,
  } = useWorkspace()
  const sessionManager = deskUI.cell(false)
  function duplicate(id) {
    const host = tabs.value.find(tab => tab.id === id)?.profile
    if (!host) return
    retry.value = ''
    if (host.demo) return openTerminal(host)
    // New connection, independent credentials and no implicit host update.
    editor.value.open({
      name: host.name,
      group: host.group,
      ...routeFields(host),
      ...(host.jump ? { jump: routeFields(host.jump) } : {}),
    }, false)
  }
  const rename = deskUI.cell(null)
  const renameTab = deskUI.cell(null)
  const label = deskUI.cell('')
  const settings = deskUI.cell(null)
  const prefs = deskUI.cell(preferences(read('preferences'), window.innerWidth < 660))
  function readComparison() {
    const text = terminals.get(selected.value)?.selection()
    if (!text) throw new Error('请先在终端中选中需要对比的文本。')
    return {
      text,
      label: '终端选区',
    }
  }
  function openFiles() {
    const target = terminals.get(selected.value)
    if (!target) return notify('请先打开会话。', 'info')
    target.toggleFiles(true)
  }
  const actions = [
    {
      id: 'ssh-sessions',
      label: '会话管理',
      alias: 'SSH 会话 分屏 复制',
      icon: PanelsTopLeft,
      run: () => {
        if (tabs.value.length) sessionManager.value = true
        else notify('请先打开会话。', 'info')
      },
    },
    {
      id: 'ssh-files',
      label: '打开文件浏览器',
      alias: 'SFTP',
      icon: FolderOpen,
      run: openFiles,
    },
    {
      id: 'ssh-connect',
      label: '新建 SSH 连接',
      icon: Server,
      run: () => edit(),
    },
    {
      id: 'ssh-snippet',
      label: '新建快捷命令',
      icon: Zap,
      run: () => editSnippet(),
    },
    {
      id: 'ssh-preferences',
      label: '终端偏好',
      icon: SlidersHorizontal,
      run: () => settings.value.open(),
    },
    {
      id: 'ssh-rename',
      label: '重命名当前标签',
      icon: Pencil,
      run: () => renameSession(current.value),
    },
  ]
  const editor = deskUI.cell(null)
  const retry = deskUI.cell('')
  const commandEditor = deskUI.cell(null)
  const draft = deskUI.cell({})
  const saved = deskUI.cell(
    list('hosts')
      .filter(
        (host) =>
          host &&
          typeof host.id === 'string' &&
          ['name', 'group', 'host', 'username'].every((key) => typeof host[key] === 'string') &&
          ['password', 'key'].includes(host.auth) &&
          Number.isInteger(host.port) &&
          (host.jump == null || validRoute(host.jump)),
      )
      .map(({ id, name, group, host, username, auth, port, jump }) => ({
        ...(jump ? { jump: routeFields(jump) } : {}),
        id,
        name,
        group,
        host,
        username,
        auth,
        port,
      })),
  )
  const favorites = deskUI.cell(new Set(list('favorites')))
  const custom = deskUI.cell(
    list('snippets').filter(
      (item) => item && typeof item.label === 'string' && typeof item.command === 'string',
    ),
  )
  const pins = deskUI.cell(readPins())
  const snippets = deskUI.derive(() => [...custom.value, ...builtin])
  const groupNames = deskUI.derive(() => [...new Set(saved.value.map((host) => host.group))])
  const groups = deskUI.derive(() => {
    const groups = managed ? [] : [{ id: 'demo', name: '演示环境', hosts: demos }]
    for (const name of groupNames.value) {
      groups.push({
        id: 'group-' + name,
        name,
        hosts: saved.value.filter((host) => host.group === name),
      })
    }
    const pinned = (managed ? saved.value : [...saved.value, ...demos]).filter((profile) => favorites.value.has(profile.id))
    for (const group of groups)
      group.hosts = group.hosts.filter((profile) => !favorites.value.has(profile.id))
    if (pinned.length)
      groups.unshift({
        id: 'favorites',
        name: '已收藏',
        hosts: pinned,
      })
    return groups
      .map((group) => ({
        ...group,
        hosts: group.hosts.filter((host) => matches([host.name, host.host, host.username, host.group])),
      }))
      .filter((group) => group.hosts.length)
  })
  const filteredCommands = deskUI.derive(() =>
    snippets.value.filter((item) => matches([item.label, item.command])),
  )
  const filteredKeys = deskUI.derive(() => Object.entries(pins.value).filter(matches))
  const title = deskUI.derive(
    () =>
      ({
        hosts: '主机管理',
        snippets: '快捷命令',
        pins: '可信主机',
      })[panel.value],
  )
  const matches = (words) =>
    words.some((word) => word.toLowerCase().includes(filter.value.trim().toLowerCase()))
  const sameHost = (a, b) => a?.id === b.id && endpoint(a) === endpoint(b) && a.username === b.username && a.jump?.username === b.jump?.username
  const isLive = (tab) => tab && tab.state !== 'closed' && !tab.profile.demo
  const isSaved = (profile) => saved.value.some((item) => item.id === profile.id)
  const hidden = (id) => collapsed.value.has(id)
  function list(name) {
    const value = read(name)
    return Array.isArray(value) ? value : []
  }
  function toggleFavorite(id) {
    if (favorites.value.has(id)) favorites.value.delete(id)
    else {
      favorites.value.add(id)
      collapsed.value.delete('favorites')
    }
    write('favorites', [...favorites.value])
  }
  function applyPrefs(value) {
    prefs.value = value
    write('preferences', value)
  }
  function renameSession(tab) {
    if (!tab) return notify('请先打开会话。', 'info')
    renameTab.value = tab
    label.value = tab.label
    rename.value.showModal()
  }
  function finishRename() {
    if (!label.value.trim()) return
    renameTab.value.label = label.value.trim()
    rename.value.close()
  }
  function read(name, fallback = undefined) {
    try {
      return JSON.parse(localStorage.getItem('ssh.' + name)) || fallback
    } catch {
      return fallback
    }
  }
  function write(name, value) {
    try {
      localStorage.setItem('ssh.' + name, JSON.stringify(value))
    } catch {
      notify('浏览器未允许保存，此次更改仅在本页面生效。', 'error')
    }
  }
  function saveProfile(profile) {
    saved.value = [profile, ...saved.value.filter((item) => item.id !== profile.id)]
    write('hosts', saved.value)
    collapsed.value.delete('group-' + profile.group)
    filter.value = ''
    panel.value = 'hosts'
    notify('已更新主机列表')
  }
  function removeProfile(id) {
    saved.value = saved.value.filter((item) => item.id !== id)
    if (favorites.value.has(id)) toggleFavorite(id)
    write('hosts', saved.value)
  }
  function savePin(profile, key) {
    pins.value[endpoint(profile)] = key
    write('keys', pins.value)
  }
  function forgetPin(host) {
    if (!window.confirm('确定移除 ' + host + ' 的指纹？下次连接时请向管理员重新核对。')) return
    delete pins.value[host]
    write('keys', pins.value)
  }
  function editSnippet(item = undefined) {
    draft.value = item
      ? {
          ...item,
        }
      : {
          id: crypto.randomUUID(),
          label: '',
          command: '',
        }
    commandEditor.value.showModal()
  }
  function saveSnippet() {
    const { id, label, command } = draft.value
    if (!label || !command || /[\x00-\x1f\x7f-\x9f]/u.test(command))
      return notify('请输入名称和单行命令。', 'error')
    custom.value = [
      {
        id,
        label,
        command,
      },
      ...custom.value.filter((item) => item.id !== id),
    ]
    write('snippets', custom.value)
    commandEditor.value.close()
    filter.value = ''
  }
  function removeSnippet(item) {
    if (!window.confirm('删除命令“' + item.label + '”？')) return
    custom.value = custom.value.filter((other) => other.id !== item.id)
    write('snippets', custom.value)
  }
  async function insert(item, clickCount) {
    if (!current.value) return notify('请先打开终端。', 'info')
    const target = selected.value
    closeSidebar()
    // Mobile keeps the workspace inert until the drawer has closed.
    await deskUI.afterPaint()
    if (selected.value === target) terminals.get(target)?.insert(item.command, clickCount)
  }
  function openTerminal(profile, credentials = undefined) {
    const oldId = retry.value
    retry.value = ''
    return open(profile, credentials, oldId)
  }
  function edit(profile = null, replace = '') {
    if (import.meta.env.MODE === 'classroom') return notify('当前为示例终端。如需连接 SSH，请从完整版工作台打开本机 Termway。', 'info')
    if (!replace && !profile && tabs.value.length >= sessionLimit)
      return notify('最多同时打开 12 个会话标签，请先关闭不再使用的会话。', 'info')
    retry.value = replace
    editor.value.open(profile, !profile || isSaved(profile))
  }
  function openHost(profile) {
    const found = tabs.value.find((tab) => sameHost(tab.profile, profile) && tab.state !== 'closed')
    if (found) return activate(found.id)
    if (!profile.demo) return edit(profile)
    retry.value = ''
    openTerminal(profile)
  }
  function readPins() {
    const records = read('keys', {})
    return Object.fromEntries(
      Object.entries(records).filter(
        ([endpoint, value]) =>
          /^\[.+\]:\d+$/.test(endpoint) &&
          typeof value === 'string' &&
          /^SHA256:[A-Za-z0-9+/]{43}$/.test(value),
      ),
    )
  }
  function syncPins(event) {
    if (event.key === null || event.key === 'ssh.keys') pins.value = readPins()
  }
  function warnUnload(event) {
    if (tabs.value.some(isLive)) {
      event.preventDefault()
      event.returnValue = true
    }
  }
  deskUI.track(panel, () => {
    filter.value = ''
  })
  deskUI.track(filter, (text) => {
    if (text.trim()) collapsed.value.clear()
  })
  deskUI.mountEffect(() => {
    window.addEventListener('beforeunload', warnUnload)
    window.addEventListener('storage', syncPins)
    if (managed) {
      if (!saved.value.length) edit()
      return
    }
    openHost(
      orderExample
        ? {
            ...demos[1],
            exampleLog: true,
          }
        : demos[0],
    )
  })
  deskUI.cleanupEffect(() => {
    window.removeEventListener('beforeunload', warnUnload)
    window.removeEventListener('storage', syncPins)
  })
  return () => (
    <>
      <Shell
        {...deskUI.attributeProps($input)}
        panel={panel.value}
        onUpdatePanel={($value: any) => {
          panel.value = $value
        }}
        nav={nav}
        actions={actions}
        openTabs={switchTabs.value}
        readComparison={readComparison}
        tools={
          <>
            <button
              className={'btn primary'}
              onClick={($event: any) => {
                edit()
              }}
            >
              <Plus size={16} />
              {'新建连接'}
            </button>
          </>
        }
        sidebar={
          <>
            <div className={'side-head'}>
              {deskUI.text(title.value)}{' '}
              {panel.value !== 'pins' ? (
                <button
                  title={panel.value === 'hosts' ? '添加主机' : '添加命令'}
                  className={'icon-btn'}
                  onClick={($event: any) => {
                    panel.value === 'hosts' ? edit() : editSnippet()
                  }}
                >
                  <Plus size={17} />
                </button>
              ) : (
                <ShieldCheck size={17} className={'muted'} />
              )}
            </div>
            <label className={'side-search'}>
              <Search size={15} />
              <input
                value={filter.value ?? ''}
                type={'search'}
                placeholder={panel.value === 'hosts' ? '搜索主机、分组或 IP' : '搜索' + title.value}
                onChange={($event: any) => {
                  filter.value = $event.target.value
                }}
              />
            </label>
            {panel.value === 'hosts' ? (
              <div className={'tree'}>
                {deskUI.entries(groups.value).map(([group], $index0) => (
                  <div key={group.id} className={'ssh-group'}>
                    <button
                      aria-expanded={!hidden(group.id)}
                      className={'tree-row ssh-folder'}
                      onClick={($event: any) => {
                        collapsed.value.has(group.id)
                          ? collapsed.value.delete(group.id)
                          : collapsed.value.add(group.id)
                      }}
                    >
                      <deskUI.Dynamic as={hidden(group.id) ? ChevronRight : ChevronDown} size={14} />
                      {group.id === 'favorites' ? (
                        <Star fill={'currentColor'} size={15} className={'ssh-favorite'} />
                      ) : (
                        <deskUI.Dynamic as={hidden(group.id) ? Folder : FolderOpen} size={16} />
                      )}
                      <span className={'truncate'}>{deskUI.text(group.name)}</span>
                      <span className={'spacer'} />
                      <span className={'ssh-count'}>{deskUI.text(group.hosts.length)}</span>
                    </button>
                    {!hidden(group.id) ? (
                      <React.Fragment>
                        {deskUI.entries(group.hosts).map(([profile], $index1) => (
                          <div
                            key={profile.id}
                            className={deskUI.classes('tree-row ssh-host', {
                              active: sameHost(current.value?.profile, profile),
                            })}
                          >
                            <button
                              className={'ssh-item'}
                              onClick={($event: any) => {
                                openHost(profile)
                              }}
                            >
                              <span className={'ssh-host-icon'}>
                                <Server size={16} />
                                {tabs.value.some(
                                  (t) => sameHost(t.profile, profile) && t.state === 'ready',
                                ) ? (
                                  <span className={'ssh-online'} />
                                ) : null}
                              </span>
                              <span className={'truncate'}>
                                <span className={'ssh-name truncate'}>{deskUI.text(profile.name)}</span>
                                <span className={'ssh-address mono truncate'}>
                                  {deskUI.text(profile.username)}
                                  {'@'}
                                  {deskUI.text(profile.host)}
                                </span>
                              </span>
                            </button>
                            <button
                              aria-pressed={favorites.value.has(profile.id)}
                              title={favorites.value.has(profile.id) ? '取消收藏' : '收藏主机'}
                              className={'icon-btn ssh-star'}
                              onClick={($event: any) => {
                                $event.stopPropagation()
                                toggleFavorite(profile.id)
                              }}
                            >
                              <Star
                                size={14}
                                fill={favorites.value.has(profile.id) ? 'currentColor' : 'none'}
                              />
                            </button>
                            {!profile.demo ? (
                              <button
                                title={'编辑主机或打开新会话'}
                                className={'icon-btn'}
                                onClick={($event: any) => {
                                  edit(profile)
                                }}
                              >
                                <Pencil size={13} />
                              </button>
                            ) : null}
                          </div>
                        ))}
                      </React.Fragment>
                    ) : null}
                  </div>
                ))}
                {!groups.value.length && (
                  <p className="ssh-hint">
                    {filter.value.trim() ? '未找到匹配的主机' : '还没有保存的主机'}
                  </p>
                )}
                <button
                  className={'ssh-add'}
                  onClick={($event: any) => {
                    edit()
                  }}
                >
                  <Plus size={15} />
                  {'添加 SSH 主机'}
                </button>
              </div>
            ) : panel.value === 'snippets' ? (
              <div className={'tree'}>
                {current.value ? (
                  <p className={'ssh-hint'}>
                    {'插入到 '}
                    <strong>{deskUI.text(current.value.label)}</strong>
                    {'，回车执行。'}
                  </p>
                ) : null}
                {deskUI.entries(filteredCommands.value).map(([item], $index2) => (
                  <div key={item.id} className={'tree-row ssh-host ssh-snippet'}>
                    <button
                      className={'ssh-item'}
                      onClick={($event: any) => {
                        insert(item, $event.detail)
                      }}
                    >
                      <Zap size={15} />
                      <span className={'truncate'}>
                        <span className={'ssh-name truncate'}>{deskUI.text(item.label)}</span>
                        <span className={'mono ssh-address truncate'}>{deskUI.text(item.command)}</span>
                      </span>
                    </button>
                    {!item.builtin ? (
                      <React.Fragment>
                        <button
                          title={'编辑'}
                          className={'icon-btn'}
                          onClick={($event: any) => {
                            editSnippet(item)
                          }}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          title={'删除'}
                          className={'icon-btn'}
                          onClick={($event: any) => {
                            removeSnippet(item)
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </React.Fragment>
                    ) : null}
                  </div>
                ))}
                {!filteredCommands.value.length ? <p className={'ssh-hint'}>{'未找到匹配的命令'}</p> : null}
              </div>
            ) : (
              <div className={'tree'}>
                <p className={'ssh-hint'}>
                  {'首次连接时确认的主机指纹会保存在当前浏览器。指纹不一致时将阻止认证。'}
                </p>
                {deskUI.entries(filteredKeys.value).map(([[host, key]], $index3) => (
                  <div key={host} className={'ssh-pin'}>
                    <div>
                      <KeyRound size={15} />
                      <span className={'truncate'}>{deskUI.text(host)}</span>
                      <span className={'spacer'} />
                      <button
                        title={'移除信任'}
                        className={'icon-btn'}
                        onClick={($event: any) => {
                          forgetPin(host)
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <code>{deskUI.text(key)}</code>
                  </div>
                ))}
                {!filteredKeys.value.length ? <p className={'ssh-hint'}>{'没有匹配的可信主机。'}</p> : null}
              </div>
            )}
            {panel.value === 'hosts' && current.value ? (
              <div className={'ssh-info'}>
                <h3>
                  <Monitor size={15} />
                  {'会话信息'}
                </h3>
                <dl>
                  <dt>{'主机地址'}</dt>
                  <dd className={'mono truncate'}>{deskUI.text(current.value.profile.host)}</dd>
                  <dt>{'用户名'}</dt>
                  <dd className={'mono truncate'}>{deskUI.text(current.value.profile.username)}</dd>
                  {current.value.profile.jump && <>
                    <dt>跳板机</dt>
                    <dd className="mono truncate" title={endpoint(current.value.profile.jump)}>
                      {endpoint(current.value.profile.jump)}
                    </dd>
                  </>}
                  <dt>{'会话尺寸'}</dt>
                  <dd className={'mono'}>
                    {deskUI.text(current.value.size.cols)}
                    {' × '}
                    {deskUI.text(current.value.size.rows)}
                  </dd>
                  <dt>{'连接方式'}</dt>
                  <dd>
                    {deskUI.text(
                      current.value.profile.demo ? '本地演示' : 'SSH · ' + current.value.profile.port,
                    )}
                  </dd>
                </dl>
              </div>
            ) : null}
          </>
        }
        status={
          <>
            {current.value ? (
              <React.Fragment>
                <span className={'ssh-stat'}>
                  <span className={deskUI.classes(['ssh-indicator', current.value.state])} />{' '}
                  {deskUI.text(
                    current.value.state === 'ready'
                      ? current.value.profile.demo
                        ? '本地演示'
                        : 'SSH'
                      : current.value.state === 'closed'
                        ? '已断开'
                        : '连接中',
                  )}
                </span>
                {current.value.size.cols ? (
                  <span className={'mono'}>
                    {deskUI.text(current.value.size.cols)}
                    {' × '}
                    {deskUI.text(current.value.size.rows)}
                  </span>
                ) : null}
                <span>{'UTF-8'}</span>
                <span className={'optional mono'}>{'xterm-256color'}</span>
              </React.Fragment>
            ) : (
              <span>{'暂无会话'}</span>
            )}
          </>
        }
        help={
          <>
            {managed ? (
              <p>选择已保存的主机或新建连接。连接前请核对主机地址、用户名和主机指纹。</p>
            ) : (
              <p>本地演示不会连接服务器。在终端输入 <kbd>help</kbd> 查看模拟命令。</p>
            )}
            <p>
              {'选中终端文本后按 '}
              <kbd>{'Ctrl ⇧ C'}</kbd>
              {' 复制，'}
              <kbd>{'Ctrl ⇧ F'}</kbd>
              {' 查找输出。快捷命令仅插入文本。'}
            </p>
            <p>
              {'在「会话管理」中筛选、另开会话、指定分屏或批量关闭。分屏时只向高亮窗格输入。用 '}
              <kbd>{'Ctrl ⇧ ←'}</kbd>
              {' 和 '}
              <kbd>{'Ctrl ⇧ →'}</kbd>
              {' 切换标签，双击标签改名，拖动标签排序。'}
            </p>
            <p>
              {
                '点击「文件」预览 UTF-8 文本前 64 KiB。真实 SFTP 传输上限 1 GiB，上传仅支持新增。内嵌页或无原生保存功能时，下载上限 32 MiB。'
              }
            </p>
            <p>
              {
                '预览文本后点击「日志阅读」，可搜索并按级别筛选，点击「开始跟随」才会定时读取末尾。切换窗格或离开页面后自动暂停。'
              }
            </p>
            <p>
              {'连接真实主机时请通过可信渠道核对指纹。密码可用独立口令加密保存在当前浏览器，私钥和私钥口令仅用于本次连接。'}
            </p>
          </>
        }
      >
        <div className={'ssh-strip'}>
          <div className={'tabbar ssh-tabs'}>
            {deskUI.entries(tabs.value).map(([tab], $index4) => (
              <div
                key={tab.id}
                draggable={'true'}
                className={deskUI.classes('tab', {
                  active: tab.id === selected.value,
                  'ssh-paired': view.value.slots.includes(tab.id),
                })}
                onDragStart={($event: any) => {
                  $event.dataTransfer.setData('application/x-termway-tab', tab.id)
                }}
                onDragOver={($event: any) => {
                  $event.preventDefault()
                }}
                onDrop={($event: any) => {
                  $event.preventDefault()
                  moveTab($event, tab)
                }}
                onClick={($event: any) => {
                  activate(tab.id)
                }}
                onDoubleClick={($event: any) => {
                  renameSession(tab)
                }}
              >
                <button
                  title={tab.profile.username + '@' + tab.profile.host + ' · 双击重命名'}
                  className={'ssh-tab-btn'}
                  onKeyDown={($event: any) => {
                    if ($event.key === 'ArrowLeft') {
                      $event.preventDefault()
                      cycle(-1, tab.id)
                    }
                    if ($event.key === 'ArrowRight') {
                      $event.preventDefault()
                      cycle(1, tab.id)
                    }
                    if ($event.key === 'F2') {
                      $event.preventDefault()
                      renameSession(tab)
                    }
                  }}
                  onClick={($event: any) => {
                    $event.stopPropagation()
                    activate(tab.id)
                  }}
                >
                  <SquareTerminal
                    size={16}
                    className={deskUI.classes({
                      'ssh-live': tab.state === 'ready',
                    })}
                  />
                  <span className={'truncate'}>{deskUI.text(tab.label)}</span>
                </button>
                <button
                  title={'关闭会话'}
                  className={'icon-btn'}
                  onClick={($event: any) => {
                    $event.stopPropagation()
                    closeTab(tab)
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
            <button
              title={'新建连接'}
              className={'icon-btn ssh-new'}
              onClick={($event: any) => {
                edit()
              }}
            >
              <Plus size={17} />
            </button>
          </div>
          <div className={'ssh-layout'}>
            <button type="button" title="会话管理" className="ss-button" aria-haspopup="dialog"
              disabled={!tabs.value.length} onClick={() => { sessionManager.value = true }}>
              <PanelsTopLeft size={15} /> {tabs.value.length}
            </button>
            {tabs.value.some((tab) => tab.state === 'closed') ? (
              <button title={'关闭已断开标签'} onClick={closeDisconnected} className={'icon-btn'}>
                <Trash2 size={15} />
              </button>
            ) : null}
            {view.value.slots[1] ? (
              <button title={'交换窗格位置'} onClick={swap} className={'icon-btn'}>
                <deskUI.Dynamic as={direction.value === 'columns' ? ArrowLeftRight : ArrowUpDown} size={15} />
              </button>
            ) : null}
            {splitActive.value ? (
              <button
                title={'退出分屏'}
                className={'icon-btn'}
                onClick={($event: any) => {
                  changeLayout('single')
                }}
              >
                <Square size={15} />
              </button>
            ) : null}
            {wide.value ? (
              <button
                aria-pressed={direction.value === 'columns'}
                title={'左右分屏'}
                disabled={!current.value}
                className={'icon-btn'}
                onClick={($event: any) => {
                  changeLayout('columns')
                }}
              >
                <Columns2 size={16} />
              </button>
            ) : null}
            <button
              aria-pressed={direction.value === 'rows'}
              title={'上下分屏'}
              disabled={!current.value}
              className={'icon-btn'}
              onClick={($event: any) => {
                changeLayout('rows')
              }}
            >
              <Rows2 size={16} />
            </button>
            <button
              title={'终端偏好'}
              className={'icon-btn'}
              onClick={($event: any) => {
                settings.value.open()
              }}
            >
              <SlidersHorizontal size={16} />
            </button>
          </div>
        </div>
        <div
          ref={deskUI.attach(stage)}
          className={deskUI.classes('ssh-stage', 'ssh-' + direction.value)}
          style={deskUI.styles(splitStyle.value)}
        >
          {deskUI.entries(tabs.value).map(([tab], $index5) => (
            <SshTerminal
              key={tab.id}
              ref={($el: any) => {
                ;((el) => (el ? terminals.set(tab.id, el) : terminals.delete(tab.id)))($el)
              }}
              profile={tab.profile}
              pin={pins.value[endpoint(tab.profile)]}
              jumpPin={tab.profile.jump ? pins.value[endpoint(tab.profile.jump)] : undefined}
              active={tab.id === selected.value}
              snippets={snippets.value}
              index={view.value.slots.indexOf(tab.id)}
              split={splitActive.value}
              prefs={prefs.value}
              name={tab.label}
              onCycle={cycle}
              onState={($event: any) => {
                tab.state = $event
              }}
              onTransfer={value => { tab.transfer = value }}
              onSize={($event: any) => {
                tab.size = $event
              }}
              onJumpPin={($event: any) => {
                if (tab.profile.jump) savePin(tab.profile.jump, $event)
              }}
              onPin={($event: any) => {
                savePin(tab.profile, $event)
              }}
              onChoose={($event: any) => {
                choose(tab.id)
              }}
              onRename={($event: any) => {
                renameSession(tab)
              }}
              onReconnect={($event: any) => {
                edit(tab.profile, tab.id)
              }}
            />
          ))}
          {splitActive.value ? (
            <div
              role={'separator'}
              tabIndex={0}
              title={'拖动调整比例，双击等分'}
              aria-label={'调整窗格大小'}
              aria-orientation={direction.value === 'columns' ? 'vertical' : 'horizontal'}
              aria-valuemin={limits.value.min}
              aria-valuemax={limits.value.max}
              aria-valuenow={ratio.value}
              onPointerMove={resize}
              onKeyDown={resizeByKey}
              className={'ssh-separator'}
              onPointerDown={($event: any) => {
                $event.preventDefault()
                deskUI.invoke(resize, $event)
              }}
              onDoubleClick={($event: any) => {
                ratio.value = 50
              }}
            />
          ) : null}
          {!tabs.value.length || view.value.slots[1] === '' ? (
            <div
              className={deskUI.classes('ssh-empty', {
                'ssh-second': tabs.value.length,
              })}
            >
              <SquareTerminal size={36} />
              <h2>{deskUI.text(tabs.value.length ? '打开第二个终端' : '打开一个终端')}</h2>
              <button
                className={'btn primary'}
                onClick={($event: any) => {
                  edit()
                }}
              >
                <Plus size={16} />
                {'新建 SSH 连接'}
              </button>
              {!managed && (
                <button className="btn ghost" onClick={() => openHost(demos[0])}>
                  打开本地演示
                </button>
              )}
            </div>
          ) : null}
        </div>
      </Shell>
      {sessionManager.value && <Sessions
        tabs={tabs.value.map(tab => ({
          id: tab.id,
          label: tab.label,
          state: tab.state,
          active: selected.value === tab.id,
          demo: !!tab.profile.demo,
          address: tab.profile.username + '@' + tab.profile.host + (tab.profile.demo ? '' : ':' + tab.profile.port),
          via: tab.profile.jump && endpoint(tab.profile.jump),
          transfer: tab.transfer,
        }))}
        limit={sessionLimit} wide={wide.value} activate={activate} duplicate={duplicate} pair={pair}
        remove={closeConfirmed} dismiss={() => { sessionManager.value = false }}
      />}
      <SshPreferences
        {...deskUI.attributeProps($input)}
        ref={deskUI.attach(settings)}
        value={prefs.value}
        onApply={applyPrefs}
      />
      <dialog
        {...deskUI.attributeProps($input)}
        ref={deskUI.attach(rename)}
        aria-label={'重命名标签'}
        className={'modal ssh-dialog'}
      >
        <form
          onSubmit={($event: any) => {
            $event.preventDefault()
            deskUI.invoke(finishRename, $event)
          }}
        >
          <h2>{'重命名标签'}</h2>
          <label>
            {'会话名称'}
            <input
              autoFocus={true}
              required={true}
              maxLength={64}
              value={label.value ?? ''}
              className={'input'}
              onChange={($event: any) => {
                label.value = $event.target.value
              }}
              onFocus={($event: any) => {
                $event.target.select()
              }}
            />
          </label>
          <div className={'ssh-actions'}>
            <button
              type={'button'}
              className={'btn'}
              onClick={($event: any) => {
                rename.value.close()
              }}
            >
              {'取消'}
            </button>
            <button disabled={!label.value.trim()} className={'btn primary'}>
              {'确认改名'}
            </button>
          </div>
        </form>
      </dialog>
      <SshProfile
        {...deskUI.attributeProps($input)}
        ref={deskUI.attach(editor)}
        groups={groupNames.value}
        onConnect={openTerminal}
        onSave={saveProfile}
        onRemove={removeProfile}
      />
      <dialog
        {...deskUI.attributeProps($input)}
        ref={deskUI.attach(commandEditor)}
        aria-label={'快捷命令'}
        className={'modal ssh-dialog'}
      >
        <form
          onSubmit={($event: any) => {
            $event.preventDefault()
            deskUI.invoke(saveSnippet, $event)
          }}
        >
          <h2>{'快捷命令'}</h2>
          <label>
            {'名称'}
            <input
              autoFocus={true}
              required={true}
              value={draft.value.label ?? ''}
              maxLength={48}
              placeholder={'查看磁盘空间'}
              className={'input'}
              onChange={($event: any) => {
                draft.value.label = $event.target.value.trim()
              }}
            />
          </label>
          <label>
            {'命令'}
            <input
              required={true}
              value={draft.value.command ?? ''}
              maxLength={2048}
              placeholder={'df -h'}
              className={'input mono'}
              onChange={($event: any) => {
                draft.value.command = $event.target.value.trim()
              }}
            />
          </label>
          <p>{'命令保存在当前浏览器，请勿填写密钥、密码或其他敏感信息。'}</p>
          <div className={'ssh-actions'}>
            <button
              type={'button'}
              className={'btn'}
              onClick={($event: any) => {
                commandEditor.value.close()
              }}
            >
              {'取消'}
            </button>
            <button type={'submit'} className={'btn primary'}>
              {'保存命令'}
            </button>
          </div>
        </form>
      </dialog>
    </>
  )
})
