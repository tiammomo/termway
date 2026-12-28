import * as React from 'react'
import * as deskUI from '../web/state'
import {
  ArrowDown,
  ArrowUp,
  Check,
  CornerDownLeft,
  PanelsTopLeft,
  Search,
  X,
  Pin,
  PinOff,
} from 'lucide-react'
import './CommandPalette.module-view.css'

export default deskUI.view('CommandPalette', ($input, $send) => {
  const props = $input
  const emit = $send
  const filters = [
    {
      id: 'all',
      label: '全部',
    },
    {
      id: 'actions',
      label: '操作',
    },
    {
      id: 'tabs',
      label: '标签',
    },
    {
      id: 'pins',
      label: '已固定',
    },
  ]
  const scope = deskUI.cell('all')
  const message = deskUI.cell('')
  const selected = deskUI.derive(() => results.value[position.value])
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
  const dialog = deskUI.cell(null)
  const shown = deskUI.cell(false)
  const input = deskUI.cell(null)
  const query = deskUI.cell('')
  const position = deskUI.cell(0)
  const activeScope = deskUI.derive(
    () =>
      ({
        '>': 'actions',
        '@': 'tabs',
        '*': 'pins',
      })[query.value.trimStart()[0]] || scope.value,
  )
  const unavailable = deskUI.derive(() =>
    props.pins.filter((id) => !props.commands.some((c) => c.id === id && !c.disabled)),
  )
  function removeUnavailable() {
    for (const id of unavailable.value) emit('pin', id)
    message.value = ''
    input.value.focus()
  }
  const results = deskUI.derive(() => {
    const text = query.value.trim()
    const kind = activeScope.value
    const keywords = text
      .replace(/^[>@*]\s*/, '')
      .toLowerCase()
      .split(/\s+/)
    const tabs = props.tabs.map((t) => ({
      icon: PanelsTopLeft,
      ...t,
      id: 'tab-' + t.id,
      group: '已打开的标签',
      tab: true,
    }))
    const fixed = props.pins
      .map((id) => props.commands.find((c) => c.id === id))
      .filter(Boolean)
      .map((c) => ({
        ...c,
        group: '已固定',
        pinned: true,
      }))
    const entries = [...fixed, ...tabs, ...props.commands.filter((c) => !props.pins.includes(c.id))]
    return entries.filter((item) => {
      if (
        (kind === 'tabs' && !item.tab) ||
        (kind === 'actions' && item.tab) ||
        (kind === 'pins' && !item.pinned)
      )
        return false
      // Internal random tab ids have no useful search meaning.
      const haystack = [item.label, item.group, item.alias, item.tab ? '' : item.id].join(' ').toLowerCase()
      return !item.disabled && keywords.every((term) => haystack.includes(term))
    })
  })
  deskUI.track([query, scope], () => {
    position.value = 0
    message.value = ''
    if (shown.value) deskUI.afterPaint(() => dialog.value?.querySelector('.results')?.scrollTo(0, 0))
  })
  deskUI.track(results, (list) => {
    if (position.value >= list.length) position.value = 0
  })
  function filter(id) {
    query.value = query.value.trimStart().replace(/^[>@*]\s*/, '')
    scope.value = id
    input.value.focus()
  }
  async function pin(item = selected.value) {
    if (!item || item.tab) return
    if (!item.pinned && props.pins.length >= 4) {
      message.value = '最多固定 4 个操作，请在「已固定」中取消一个。'
      input.value.focus()
      return
    }
    message.value = ''
    emit('pin', item.id)
    await deskUI.afterPaint()
    position.value = Math.max(
      0,
      results.value.findIndex((c) => c.id === item.id),
    )
    input.value?.focus()
    await move(0)
  }
  async function open() {
    message.value = ''
    scope.value = 'all'
    query.value = ''
    position.value = 0
    shown.value = true
    await deskUI.afterPaint()
    if (!dialog.value.open) dialog.value.showModal()
    input.value.focus()
    dialog.value.querySelector('.results').scrollTop = 0
  }
  async function move(step) {
    const n = results.value.length
    if (!n) return
    position.value = (position.value + n + step) % n
    await deskUI.afterPaint()
    dialog.value.querySelector('[aria-selected="true"]')?.scrollIntoView({
      block: 'nearest',
    })
  }
  function choose(item) {
    if (!item) return
    dialog.value.close()
    item.run()
  }
  function keys(e) {
    if (e.isComposing) return
    if (e.key === 'ArrowDown') move(1)
    else if (e.key === 'ArrowUp') move(-1)
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      if (!e.repeat) pin()
    } else if (e.key === 'Enter') {
      if (!e.repeat) choose(selected.value)
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  deskUI.publish({
    open,
  })
  return () => (
    <>
      <dialog
        {...deskUI.attributeProps($input)}
        data-ui-c2f81420={''}
        ref={deskUI.attach(dialog)}
        aria-label={'命令面板'}
        className={'palette'}
        onClick={($event: any) => {
          if ($event.target === $event.currentTarget) {
            dialog.value.close()
          }
        }}
        onClose={($event: any) => {
          shown.value = false
        }}
      >
        {shown.value ? (
          <React.Fragment>
            <div data-ui-c2f81420={''} className={'palette-head'}>
              <Search data-ui-c2f81420={''} size={19} className={'muted'} />
              <input
                data-ui-c2f81420={''}
                ref={deskUI.attach(input)}
                value={query.value ?? ''}
                type={'text'}
                autoComplete={'off'}
                spellCheck={'false'}
                autoFocus={true}
                aria-label={'搜索操作和标签'}
                placeholder={'搜索操作和标签…'}
                role={'combobox'}
                aria-expanded={'true'}
                aria-autocomplete={'list'}
                aria-controls={'command-list'}
                aria-activedescendant={results.value.length ? 'choice-' + position.value : undefined}
                onKeyDown={keys}
                onChange={($event: any) => {
                  query.value = $event.target.value
                }}
              />
              <button
                data-ui-c2f81420={''}
                aria-label={'关闭命令面板'}
                className={'icon-btn'}
                onClick={($event: any) => {
                  dialog.value.close()
                }}
              >
                <X data-ui-c2f81420={''} size={16} />
              </button>
            </div>
            <div data-ui-c2f81420={''} role={'group'} aria-label={'搜索范围'} className={'scopes'}>
              {deskUI.entries(filters).map(([f], $index0) => (
                <button
                  data-ui-c2f81420={''}
                  key={f.id}
                  aria-pressed={activeScope.value === f.id}
                  onClick={($event: any) => {
                    filter(f.id)
                  }}
                >
                  {deskUI.text(f.label)}
                </button>
              ))}
              <span data-ui-c2f81420={''} className={'spacer'} />
              <span data-ui-c2f81420={''} className={'total'}>
                {deskUI.text(results.value.length)}
                {' 项'}
              </span>
            </div>
            <div
              data-ui-c2f81420={''}
              id={'command-list'}
              role={'listbox'}
              aria-label={'操作和标签'}
              className={'results'}
            >
              {deskUI.entries(results.value).map(([item, i], $index1) => (
                <React.Fragment key={item.id}>
                  {item.group !== results.value[i - 1]?.group ? (
                    <h4 data-ui-c2f81420={''} role={'presentation'}>
                      {deskUI.text(item.group)}
                    </h4>
                  ) : null}
                  <button
                    data-ui-c2f81420={''}
                    id={'choice-' + i}
                    role={'option'}
                    type={'button'}
                    tabIndex={-1}
                    aria-selected={i === position.value}
                    onMouseDown={($event: any) => {
                      $event.preventDefault()
                    }}
                    onClick={($event: any) => {
                      choose(item)
                    }}
                  >
                    <deskUI.Dynamic data-ui-c2f81420={''} as={item.icon} size={16} />
                    <span data-ui-c2f81420={''} className={'truncate'}>
                      {deskUI.text(item.label)}
                    </span>
                    <span data-ui-c2f81420={''} className={'spacer'} />
                    {item.active ? (
                      <small data-ui-c2f81420={''}>
                        <Check data-ui-c2f81420={''} size={13} />
                        {'当前'}
                      </small>
                    ) : null}
                    {item.shortcut ? (
                      <kbd data-ui-c2f81420={''}>{deskUI.text(item.shortcut)}</kbd>
                    ) : i === position.value ? (
                      <CornerDownLeft data-ui-c2f81420={''} size={14} />
                    ) : null}
                    {!item.tab ? (
                      <span
                        data-ui-c2f81420={''}
                        aria-hidden={'true'}
                        title={(item.pinned ? '取消固定' : '固定') + ' · ' + item.label}
                        className={deskUI.classes('pin-hit', {
                          pinned: item.pinned,
                        })}
                        onClick={($event: any) => {
                          $event.stopPropagation()
                          pin(item)
                        }}
                      >
                        <Pin data-ui-c2f81420={''} size={14} fill={item.pinned ? 'currentColor' : 'none'} />
                      </span>
                    ) : null}
                  </button>
                </React.Fragment>
              ))}
            </div>
            {activeScope.value === 'pins' && unavailable.value.length ? (
              <div data-ui-c2f81420={''} className={'unavailable'}>
                <span data-ui-c2f81420={''}>
                  {deskUI.text(unavailable.value.length)}
                  {' 个固定操作在此处不可用'}
                </span>
                <button data-ui-c2f81420={''} onClick={removeUnavailable} className={'pin'}>
                  {'解除固定'}
                </button>
              </div>
            ) : null}
            {!results.value.length && !(activeScope.value === 'pins' && unavailable.value.length) ? (
              <p data-ui-c2f81420={''} role={'status'}>
                {deskUI.text(
                  activeScope.value === 'pins' && !props.pins.length
                    ? '在「操作」中点击图钉，即可固定常用操作。'
                    : '没有匹配的操作或标签',
                )}
              </p>
            ) : null}
            {message.value ? (
              <div data-ui-c2f81420={''} role={'status'} className={'limit'}>
                {deskUI.text(message.value)}
              </div>
            ) : null}
            <footer data-ui-c2f81420={''}>
              <span data-ui-c2f81420={''}>
                <ArrowUp data-ui-c2f81420={''} size={12} />
                <ArrowDown data-ui-c2f81420={''} size={12} />
                {'选择'}
              </span>
              <span data-ui-c2f81420={''}>
                <CornerDownLeft data-ui-c2f81420={''} size={12} />
                {'确认'}
              </span>
              <span data-ui-c2f81420={''} className={'esc'}>
                {'Esc 关闭'}
              </span>
              <span data-ui-c2f81420={''} className={'spacer'} />
              {selected.value && !selected.value.tab ? (
                <button
                  data-ui-c2f81420={''}
                  title={modifier + ' + Enter'}
                  className={'pin'}
                  onClick={($event: any) => {
                    pin()
                  }}
                >
                  <deskUI.Dynamic data-ui-c2f81420={''} as={selected.value.pinned ? PinOff : Pin} size={13} />{' '}
                  {deskUI.text(selected.value.pinned ? '取消固定' : '固定操作')}
                </button>
              ) : null}
            </footer>
          </React.Fragment>
        ) : null}
      </dialog>
    </>
  )
})
