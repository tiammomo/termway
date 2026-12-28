import * as React from 'react'
import { Columns2, CopyPlus, PanelsTopLeft, Rows2, Search, Trash2, X } from 'lucide-react'
import './ssh-sessions.css'

type Tab = {
  id: string
  label: string
  state: string
  address: string
  via?: string
  demo: boolean
  active: boolean
  transfer?: string
}

type Props = {
  tabs: Tab[]
  limit: number
  wide: boolean
  activate: (id: string) => void
  pair: (id: string) => void
  duplicate: (id: string) => void
  remove: (ids: string[]) => void
  dismiss: () => void
}

function stateText(tab: Tab) {
  if (tab.state === 'closed') return '已断开'
  if (tab.state === 'verify') return '待验证'
  if (tab.state !== 'ready') return '连接中'
  return tab.demo ? '演示' : '在线'
}

export default function Sessions({ tabs, limit, wide, activate, pair, duplicate, remove, dismiss }: Props) {
  const modal = React.useRef<HTMLDialogElement>(null)
  const search = React.useRef<HTMLInputElement>(null)
  const [query, setQuery] = React.useState('')
  const [chosen, choose] = React.useState<string[]>([])
  const [confirming, confirm] = React.useState(false)
  const current = tabs.find(tab => tab.active)
  const selected = tabs.filter(tab => chosen.includes(tab.id))
  const filtered = tabs.filter(tab => [tab.label, tab.address, tab.via, stateText(tab)].some(value =>
    value?.toLowerCase().includes(query.trim().toLowerCase())))
  const ready = tabs.filter(tab => tab.state === 'ready' && !tab.demo).length
  const Split = wide ? Columns2 : Rows2

  React.useLayoutEffect(() => {
    const node = modal.current
    node.showModal()
    search.current?.focus()
    return () => node.close()
  }, [])

  function run(action: () => void) {
    modal.current.close()
    dismiss()
    action()
  }

  function toggle(id: string) {
    choose(selected => selected.includes(id) ? selected.filter(key => key !== id) : [...selected, id])
  }

  return <dialog className="ssh-sessions" ref={modal} aria-label="会话管理" onCancel={event => {
    event.preventDefault()
    if (confirming) confirm(false)
    else run(() => {})
  }}>
    <header>
      <span className="ss-icon"><PanelsTopLeft size={18} /></span>
      <h2>会话管理</h2>
      <span className="ss-total">{ready} 在线 · {tabs.length} / {limit}</span>
      <button type="button" className="icon-btn" title="关闭会话管理" onClick={() => run(() => {})}><X size={16}/></button>
    </header>
    {confirming ? <p role="alert">将关闭以下 {selected.length} 个标签，断开对应的 SSH 连接并停止传输。未保存的终端内容会丢失。</p>
      : <label className="ss-search"><Search size={16}/>
        <input type="search" placeholder="筛选标签、地址、账号或状态" ref={search}
          value={query} aria-label="筛选会话" onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && filtered.length === 1) {
              event.preventDefault()
              run(() => activate(filtered[0].id))
            }
          }}/>
      </label>}
    <div className="ss-body">
      {(confirming ? selected : filtered).map(tab => <div key={tab.id} className="ss-row" data-active={tab.active}>
        {!confirming && <input type="checkbox" checked={chosen.includes(tab.id)}
          aria-label={'选择 ' + tab.label} onChange={() => toggle(tab.id)} />}
        <button type="button" className="ss-target" disabled={confirming}
          aria-label={'切换到 ' + tab.label} onClick={() => run(() => activate(tab.id))}>
          <span><strong className="truncate">{tab.label}</strong>
            {tab.active && <small>当前</small>}
            <span className="ss-state"><i className={'ssh-indicator ' + tab.state} />{tab.transfer || stateText(tab)}</span>
          </span>
          <bdi className="mono truncate" title={tab.address}>{tab.address}</bdi>
          {tab.via && <bdi className="mono truncate" title={tab.via}>经 {tab.via}</bdi>}
        </button>
        {!confirming && <>
          <button type="button" className="icon-btn" disabled={tab.active || tab.state !== 'ready' || current?.state !== 'ready'}
            title={'与 ' + tab.label + ' 分屏'} onClick={() => run(() => pair(tab.id))}><Split size={16}/></button>
          <button type="button" className="icon-btn" disabled={tabs.length >= limit}
            title={'另开会话 · ' + tab.label} onClick={() => run(() => duplicate(tab.id))}><CopyPlus size={16}/></button>
        </>}
      </div>)}
      {!confirming && !filtered.length && <p>没有匹配的会话</p>}
    </div>
    <footer>
      {confirming ? <>
        <button type="button" className="btn" onClick={() => confirm(false)}>返回</button>
        <button type="button" className="btn ss-danger" onClick={() => run(() => remove(chosen))}>确认关闭 {selected.length} 个会话</button>
      </> : <>
        <button type="button" className="btn ghost" disabled={!tabs.some(t => !t.active)}
          onClick={() => choose(tabs.filter(t => !t.active).map(t => t.id))}>选择其他会话</button>
        <button type="button" className="btn" disabled={!selected.length} onClick={() => confirm(true)}>
          <Trash2 size={14}/> 关闭所选{selected.length ? ' (' + selected.length + ')' : ''}
        </button>
      </>}
    </footer>
  </dialog>
}
