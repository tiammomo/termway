import * as React from 'react'
import * as deskUI from '../web/state'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Braces,
  ClipboardCopy,
  Columns3,
  Copy,
  Download,
  FileInput,
  FileSpreadsheet,
  Filter,
  FolderTree,
  GitCompareArrows,
  PanelRight,
  Pencil,
  RotateCcw,
  Search,
  ShieldCheck,
  Table2,
  X,
} from 'lucide-react'
import {
  checked,
  readFile,
  formats,
  parseSource,
  table,
  matches,
  cellPath,
  cellText,
  kind,
  convert,
} from './inspect.mjs'
import './DataViewer.module-view.css'

export default deskUI.view('DataViewer', ($input, $send) => {
  const props = $input
  const emit = $send
  const dialog = deskUI.cell(),
    input = deskUI.cell(),
    picker = deskUI.cell(),
    filter = deskUI.cell(),
    grid = deskUI.cell(),
    pathInput = deskUI.cell()
  const source = deskUI.cell(''),
    label = deskUI.cell(''),
    format = deskUI.cell('auto'),
    pathDraft = deskUI.cell('')
  const shown = deskUI.cell(false),
    busy = deskUI.cell(false),
    error = deskUI.cell(''),
    notice = deskUI.cell(''),
    incoming = deskUI.handle(null)
  const size = deskUI.derive(
    () => Math.ceil(new TextEncoder().encode(source.value).length / 1024).toLocaleString('en-US') + ' KiB',
  )
  const doc = deskUI.handle(null),
    data = deskUI.handle(null)
  const query = deskUI.cell(''),
    hidden = deskUI.cell(new Set()),
    sort = deskUI.cell(-1),
    desc = deskUI.cell(false),
    page = deskUI.cell(1)
  const picked = deskUI.cell(null),
    panel = deskUI.cell(''),
    perPage = 40
  const compact = () => window.innerWidth < 820
  const visible = deskUI.derive(
    () => data.value?.columns.map((_, i) => i).filter((i) => !hidden.value.has(i)) || [],
  )
  const filtered = deskUI.derive(() =>
    data.value ? matches(data.value, visible.value, query.value, sort.value, desc.value) : [],
  )
  const pages = deskUI.derive(() => Math.max(1, Math.ceil(filtered.value.length / perPage)))
  const rows = deskUI.derive(() => filtered.value.slice((page.value - 1) * perPage, page.value * perPage))
  const position = deskUI.derive(() => (picked.value === null ? -1 : filtered.value.indexOf(picked.value)))
  const type = deskUI.derive(() => formats.find(([k]) => k === doc.value?.format)?.[1])
  const pathPending = deskUI.derive(() => !!data.value && data.value.path !== pathDraft.value)
  const blocked = deskUI.derive(() => !!incoming.value || pathPending.value || busy.value)
  const manualPath = deskUI.cell('')
  const canNavigate = deskUI.derive(() => doc.value && !doc.value.grid)
  const sample =
    '{"data":[\n  {"order_no":"MO20261208108","city":"杭州","amount":599,"status":"已完成"},\n  {"order_no":"MO20261208107","city":"南京","amount":268.5,"status":"待发货"},\n  {"order_no":"MO20261208106","city":"成都","amount":129,"status":"运输中"}\n]}'
  let job = 0
  deskUI.track(source, () => emit('draft', !!source.value))
  deskUI.track(data, () => emit('ready', !!data.value))
  deskUI.track(rows, async (list) => {
    if (!list.includes(picked.value)) picked.value = list[0] ?? null
    await deskUI.afterPaint()
    if (grid.value) grid.value.scrollTop = 0
  })
  deskUI.track(query, () => {
    page.value = 1
  })
  function feedback() {
    error.value = ''
    notice.value = ''
  }
  function focusFirst() {
    deskUI.afterPaint(() =>
      (data.value ? filter : input).value?.focus({
        preventScroll: true,
      }),
    )
  }
  async function open(proposal) {
    shown.value = true
    feedback()
    await deskUI.afterPaint()
    if (!dialog.value.open) dialog.value.showModal()
    if (proposal) propose(proposal)
    focusFirst()
  }
  function snapshot() {
    if (!data.value) throw new Error('请先在数据查看器中打开表格。')
    if (blocked.value) throw new Error('请先在数据查看器中确认数据和路径。')
    const text = convert(data.value, visible.value, filtered.value, 'json')
    return {
      text,
      label: '查看器 · ' + filtered.value.length + ' 行 · ' + visible.value.length + ' 列',
    }
  }
  function compareRows() {
    if (blocked.value) return
    dialog.value.close()
    emit('compare')
  }
  deskUI.publish({
    open,
    snapshot,
  })
  function close() {
    job++
    shown.value = false
    incoming.value = null
    busy.value = false
  }
  function resetView() {
    page.value = 1
    picked.value = null
    query.value = ''
    if (grid.value) grid.value.scrollLeft = 0
    hidden.value = new Set()
    sort.value = -1
    desc.value = false
    panel.value = compact() ? '' : 'detail'
    feedback()
  }
  function edit() {
    doc.value = null
    data.value = null
    pathDraft.value = ''
    resetView()
    focusFirst()
  }
  function clear() {
    job++
    busy.value = false
    incoming.value = null
    source.value = label.value = ''
    format.value = 'auto'
    manualPath.value = ''
    edit()
  }
  function setGrid(next, path) {
    data.value = next
    pathDraft.value = path
    resetView()
    focusFirst()
  }
  function preview() {
    feedback()
    try {
      const parsed = parseSource(source.value, format.value)
      let t, warning
      try {
        t = table(parsed, parsed.grid ? undefined : manualPath.value || parsed.path)
      } catch (e) {
        if (!parsed.path || manualPath.value) throw e
        t = table(parsed, '')
        warning = '建议路径的内容超过表格上限，已打开根节点。可输入其他路径。'
      }
      doc.value = parsed
      setGrid(t, t.path)
      if (warning) error.value = warning
    } catch (e) {
      error.value = e.message
    }
  }
  function drill(pointer) {
    try {
      setGrid(table(doc.value, pointer), pointer)
    } catch (e) {
      error.value = e.message
      notice.value = ''
      pathInput.value?.focus()
    }
  }
  function use(proposal) {
    incoming.value = null
    edit()
    manualPath.value = ''
    source.value = proposal.text
    format.value = proposal.format || 'auto'
    label.value = proposal.label
    preview()
  }
  function propose(proposal) {
    feedback()
    try {
      const text = checked(proposal.text)
      const next = {
        text,
        label: proposal.label,
        format: proposal.format,
      }
      if (source.value && source.value !== text) incoming.value = next
      else use(next)
    } catch (e) {
      error.value = e.message
    }
  }
  function capture() {
    try {
      propose(props.read())
    } catch (e) {
      error.value = e.message
    }
  }
  function change(event) {
    job++
    busy.value = false
    try {
      source.value = checked(event.target.value)
      label.value = ''
      incoming.value = null
      feedback()
    } catch (e) {
      error.value = e.message
      event.target.value = source.value
    }
  }
  async function load(files) {
    if (!files.length || busy.value) return
    if (files.length !== 1) {
      error.value = '请一次选择一个文件。'
      return
    }
    const id = ++job,
      file = files[0]
    busy.value = true
    try {
      const text = await readFile(file)
      const ext = file.name.split('.').at(-1).toLowerCase()
      const hint = new Map([
        ['json', 'json'],
        ['csv', 'csv'],
        ['tsv', 'tsv'],
        ['jsonl', 'ndjson'],
        ['ndjson', 'ndjson'],
        ['log', 'lines'],
      ])
      if (job === id)
        propose({
          text,
          label: file.name,
          format: hint.get(ext),
        })
    } catch (e) {
      if (job === id) error.value = e.message
    } finally {
      if (job === id) busy.value = false
    }
  }
  function drop(event) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    load(event.dataTransfer.files)
  }
  function order(i) {
    if (sort.value !== i) {
      sort.value = i
      desc.value = false
    } else if (!desc.value) desc.value = true
    else {
      sort.value = -1
      desc.value = false
    }
    page.value = 1
  }
  function toggle(i) {
    if (hidden.value.has(i)) hidden.value.delete(i)
    else if (visible.value.length > 1) {
      hidden.value.add(i)
      if (i === sort.value) sort.value = -1
    }
    page.value = 1
  }
  function switchRecord(delta) {
    const next = position.value + delta
    if (next < 0 || next >= filtered.value.length) return
    picked.value = filtered.value[next]
    page.value = Math.floor(next / perPage) + 1
    deskUI.afterPaint(() =>
      grid.value?.querySelector('.current')?.scrollIntoView({
        block: 'nearest',
      }),
    )
  }
  function select(i) {
    picked.value = i
    panel.value = 'detail'
  }
  function fieldPath(c) {
    if (!data.value || picked.value === null) return null
    return cellPath(data.value, picked.value, c)
  }
  function display(v) {
    if (v === undefined) return '未提供'
    if (v === null) return 'null'
    return v === '' ? '""' : cellText(v)
  }
  function cell(i, c) {
    return data.value.rows[i][c]
  }
  async function copy(text) {
    feedback()
    try {
      await navigator.clipboard.writeText(text)
      notice.value = '已复制到剪贴板'
    } catch {
      error.value = '浏览器未允许复制，请选中文字手动复制。'
    }
  }
  function save(fmt) {
    if (blocked.value) return
    feedback()
    try {
      const output = convert(data.value, visible.value, filtered.value, fmt)
      const mime = fmt === 'csv' ? 'text/csv' : 'application/json'
      const link = document.createElement('a')
      link.href = URL.createObjectURL(
        new Blob([output], {
          type: mime + ';charset=utf-8',
        }),
      )
      link.download = 'desk-data.' + fmt
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1500)
      notice.value = '已导出 ' + filtered.value.length + ' 行 · ' + visible.value.length + ' 列'
    } catch (e) {
      error.value = e.message
    }
  }
  function keys(e) {
    if (e.isComposing || e.defaultPrevented) return
    if (e.key === 'Escape' && incoming.value) incoming.value = null
    else if (e.key === 'Escape' && panel.value && data.value && compact()) {
      panel.value = ''
      focusFirst()
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !data.value && !incoming.value && !busy.value)
      preview()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return () => (
    <>
      <dialog
        {...deskUI.attributeProps($input)}
        data-ui-7d61efe7={''}
        ref={deskUI.attach(dialog)}
        aria-label={'数据查看器'}
        onClose={close}
        onKeyDown={keys}
        onDrop={drop}
        className={'viewer'}
        onDragOver={($event: any) => {
          $event.dataTransfer.types.includes('Files') && $event.preventDefault()
        }}
      >
        {shown.value ? (
          <React.Fragment>
            <header data-ui-7d61efe7={''}>
              <span data-ui-7d61efe7={''} className={'symbol'}>
                <Table2 data-ui-7d61efe7={''} size={18} />
              </span>
              <h2 data-ui-7d61efe7={''}>{'数据查看器'}</h2>
              {data.value ? (
                <span data-ui-7d61efe7={''} className={'badge'}>
                  {deskUI.text(type.value)}
                </span>
              ) : null}
              <span data-ui-7d61efe7={''} className={'muted truncate filename'}>
                {deskUI.text(label.value)}
              </span>
              <span data-ui-7d61efe7={''} className={'spacer'} />
              {data.value ? (
                <button data-ui-7d61efe7={''} onClick={edit} className={'btn sm ghost'}>
                  <Pencil data-ui-7d61efe7={''} size={13} />
                  {'编辑原文'}
                </button>
              ) : null}
              <button
                data-ui-7d61efe7={''}
                title={'清空数据'}
                aria-label={'清空数据'}
                disabled={!source.value && !busy.value && !error.value}
                onClick={clear}
                className={'icon-btn'}
              >
                <RotateCcw data-ui-7d61efe7={''} size={15} />
              </button>
              <button
                data-ui-7d61efe7={''}
                title={'关闭数据查看器'}
                className={'icon-btn'}
                onClick={($event: any) => {
                  dialog.value.close()
                }}
              >
                <X data-ui-7d61efe7={''} size={17} />
              </button>
            </header>
            {incoming.value ? (
              <div data-ui-7d61efe7={''} role={'alert'} className={'prompt'}>
                <span data-ui-7d61efe7={''}>
                  {'替换当前草稿并查看'}
                  {deskUI.text(incoming.value.label)}
                  {'？'}
                </span>
                <span data-ui-7d61efe7={''} className={'spacer'} />
                <button
                  data-ui-7d61efe7={''}
                  className={'btn sm'}
                  onClick={($event: any) => {
                    incoming.value = null
                  }}
                >
                  {'保留原稿'}
                </button>
                <button
                  data-ui-7d61efe7={''}
                  className={'btn sm primary'}
                  onClick={($event: any) => {
                    use(incoming.value)
                  }}
                >
                  {'替换并查看'}
                </button>
              </div>
            ) : null}
            {error.value ? (
              <div data-ui-7d61efe7={''} role={'alert'} className={'failure'}>
                {deskUI.text(error.value)}
              </div>
            ) : null}
            {!data.value ? (
              <React.Fragment>
                <div data-ui-7d61efe7={''} className={'inputs'}>
                  <select
                    data-ui-7d61efe7={''}
                    aria-label={'输入格式'}
                    value={format.value ?? ''}
                    className={'input'}
                    onChange={($event: any) => {
                      format.value = $event.target.value
                      manualPath.value = ''
                      feedback()
                    }}
                  >
                    {deskUI.entries(formats).map(([[id, name]], $index0) => (
                      <option data-ui-7d61efe7={''} key={id} value={id}>
                        {deskUI.text(name)}
                      </option>
                    ))}
                  </select>
                  <button
                    data-ui-7d61efe7={''}
                    disabled={busy.value}
                    className={'btn'}
                    onClick={($event: any) => {
                      picker.value.value = ''
                      picker.value.click()
                    }}
                  >
                    <FileInput data-ui-7d61efe7={''} size={15} />
                    {'导入文件'}
                  </button>
                  <input
                    data-ui-7d61efe7={''}
                    type={'file'}
                    hidden={true}
                    ref={deskUI.attach(picker)}
                    aria-label={'选择数据文件'}
                    onChange={($event: any) => {
                      load($event.target.files)
                    }}
                  />
                  <button data-ui-7d61efe7={''} disabled={busy.value} onClick={capture} className={'btn'}>
                    <ClipboardCopy data-ui-7d61efe7={''} size={15} />
                    {deskUI.text($input.captureLabel)}
                  </button>
                  <span data-ui-7d61efe7={''} className={'spacer'} />
                  <button
                    data-ui-7d61efe7={''}
                    disabled={busy.value}
                    className={'btn ghost'}
                    onClick={($event: any) => {
                      propose({
                        text: sample,
                        label: '订单示例',
                        format: 'json',
                      })
                    }}
                  >
                    {'试用示例'}
                    <ArrowRight data-ui-7d61efe7={''} size={14} />
                  </button>
                </div>
                {['json', 'ndjson'].includes(format.value) ? (
                  <label data-ui-7d61efe7={''} className={'source-path'}>
                    {' JSON Pointer '}
                    <input
                      data-ui-7d61efe7={''}
                      placeholder={'可选，如 /data/items'}
                      value={manualPath.value ?? ''}
                      maxLength={2048}
                      spellCheck={'false'}
                      className={'input mono'}
                      onChange={($event: any) => {
                        manualPath.value = $event.target.value
                      }}
                    />
                  </label>
                ) : null}
                <div data-ui-7d61efe7={''} className={'editor'}>
                  <div data-ui-7d61efe7={''} className={'caption'}>
                    <Braces data-ui-7d61efe7={''} size={15} />
                    {'输入内容'}
                    <span data-ui-7d61efe7={''} className={'spacer'} />
                    <span data-ui-7d61efe7={''}>
                      {deskUI.text(size.value)}
                      {' / 1 MiB'}
                    </span>
                  </div>
                  <textarea
                    data-ui-7d61efe7={''}
                    ref={deskUI.attach(input)}
                    aria-label={'待查看内容'}
                    value={source.value}
                    spellCheck={'false'}
                    autoComplete={'off'}
                    autoCapitalize={'off'}
                    placeholder={
                      '粘贴内容，或拖入一个 UTF-8 文件…\n\n支持 JSON、JSON Lines、CSV、TSV 和逐行文本。\nCSV 和 TSV 的第一行用作列名。'
                    }
                    className={'mono'}
                    onChange={change}
                  />
                </div>
                <footer data-ui-7d61efe7={''}>
                  <span data-ui-7d61efe7={''} className={'note'}>
                    <ShieldCheck data-ui-7d61efe7={''} size={15} />
                    {'仅在本页处理，刷新后清空'}
                  </span>
                  <span data-ui-7d61efe7={''} className={'spacer'} />
                  <button
                    data-ui-7d61efe7={''}
                    disabled={!source.value.trim() || busy.value || !!incoming.value}
                    onClick={preview}
                    className={'btn primary'}
                  >
                    <Table2 data-ui-7d61efe7={''} size={15} />
                    {'查看数据'}
                  </button>
                </footer>
              </React.Fragment>
            ) : (
              <React.Fragment>
                <div data-ui-7d61efe7={''} className={'toolbar'}>
                  {canNavigate.value ? (
                    <form
                      data-ui-7d61efe7={''}
                      className={'field path'}
                      onSubmit={($event: any) => {
                        $event.preventDefault()
                        drill(pathDraft.value)
                      }}
                    >
                      <button
                        data-ui-7d61efe7={''}
                        type={'button'}
                        title={'查看根节点'}
                        className={'icon-btn'}
                        onClick={($event: any) => {
                          drill('')
                        }}
                      >
                        <FolderTree data-ui-7d61efe7={''} size={15} />
                      </button>
                      <input
                        data-ui-7d61efe7={''}
                        value={pathDraft.value ?? ''}
                        maxLength={2048}
                        ref={deskUI.attach(pathInput)}
                        aria-label={'JSON Pointer 路径'}
                        placeholder={'根节点 · JSON Pointer'}
                        spellCheck={'false'}
                        className={'mono'}
                        onChange={($event: any) => {
                          deskUI.invoke(($event: any) => {
                            pathDraft.value = $event.target.value
                          }, $event)
                          deskUI.invoke(feedback, $event)
                        }}
                      />
                      <button data-ui-7d61efe7={''} title={'打开路径'} className={'icon-btn'}>
                        <ArrowRight data-ui-7d61efe7={''} size={15} />
                      </button>
                    </form>
                  ) : null}
                  <label data-ui-7d61efe7={''} className={'field query'}>
                    <Search data-ui-7d61efe7={''} size={15} />
                    <input
                      data-ui-7d61efe7={''}
                      value={query.value ?? ''}
                      ref={deskUI.attach(filter)}
                      aria-label={'搜索可见列'}
                      placeholder={'搜索可见列…'}
                      onChange={($event: any) => {
                        query.value = $event.target.value
                      }}
                    />
                    {query.value ? (
                      <button
                        data-ui-7d61efe7={''}
                        title={'清除搜索'}
                        className={'icon-btn'}
                        onClick={($event: any) => {
                          query.value = ''
                        }}
                      >
                        <X data-ui-7d61efe7={''} size={14} />
                      </button>
                    ) : null}
                  </label>
                  <button
                    data-ui-7d61efe7={''}
                    aria-pressed={panel.value === 'columns'}
                    title={'管理可见列'}
                    className={'btn'}
                    onClick={($event: any) => {
                      panel.value = panel.value === 'columns' ? '' : 'columns'
                    }}
                  >
                    <Columns3 data-ui-7d61efe7={''} size={15} />
                    {'列 '}
                    {deskUI.text(visible.value.length)}
                    {' / '}
                    {deskUI.text(data.value.columns.length)}
                  </button>
                  <button
                    data-ui-7d61efe7={''}
                    aria-pressed={panel.value === 'detail'}
                    className={'btn'}
                    onClick={($event: any) => {
                      panel.value = panel.value === 'detail' ? '' : 'detail'
                    }}
                  >
                    <PanelRight data-ui-7d61efe7={''} size={15} />
                    {'行详情'}
                  </button>
                </div>
                {pathPending.value ? (
                  <div data-ui-7d61efe7={''} className={'path-warning'}>
                    <span
                      data-ui-7d61efe7={''}
                      role={'status'}
                      title={data.value.path}
                      className={'truncate'}
                    >
                      {'尚未切换，当前显示 '}
                      {deskUI.text(data.value.path || '根节点')}
                    </span>
                    <button
                      data-ui-7d61efe7={''}
                      className={'btn sm'}
                      onClick={($event: any) => {
                        pathDraft.value = data.value.path
                        feedback()
                      }}
                    >
                      {'还原路径'}
                    </button>
                  </div>
                ) : null}
                <div data-ui-7d61efe7={''} className={'content'}>
                  <div
                    data-ui-7d61efe7={''}
                    ref={deskUI.attach(grid)}
                    aria-label={'查看器表格'}
                    role={'region'}
                    tabIndex={0}
                    className={'viewport'}
                  >
                    <table data-ui-7d61efe7={''}>
                      <thead data-ui-7d61efe7={''}>
                        <tr data-ui-7d61efe7={''}>
                          <th data-ui-7d61efe7={''}>{'#'}</th>
                          {deskUI.entries(visible.value).map(([c], $index1) => (
                            <th
                              data-ui-7d61efe7={''}
                              key={c}
                              aria-sort={
                                sort.value === c ? (desc.value ? 'descending' : 'ascending') : 'none'
                              }
                            >
                              <button
                                data-ui-7d61efe7={''}
                                title={data.value.labels[c]}
                                onClick={($event: any) => {
                                  order(c)
                                }}
                              >
                                <span data-ui-7d61efe7={''} className={'truncate'}>
                                  {deskUI.text(data.value.labels[c])}
                                </span>
                                <deskUI.Dynamic
                                  data-ui-7d61efe7={''}
                                  as={sort.value !== c ? ArrowUpDown : desc.value ? ArrowDown : ArrowUp}
                                  size={13}
                                />
                              </button>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody data-ui-7d61efe7={''}>
                        {deskUI.entries(rows.value).map(([i], $index2) => (
                          <tr
                            data-ui-7d61efe7={''}
                            key={i}
                            className={deskUI.classes({
                              current: i === picked.value,
                            })}
                            onClick={($event: any) => {
                              select(i)
                            }}
                          >
                            <td data-ui-7d61efe7={''}>
                              <button
                                data-ui-7d61efe7={''}
                                aria-label={'查看第 ' + (i + 1) + ' 行'}
                                onClick={($event: any) => {
                                  $event.stopPropagation()
                                  select(i)
                                }}
                              >
                                {deskUI.text(i + 1)}
                              </button>
                            </td>
                            {deskUI.entries(visible.value).map(([c], $index3) => (
                              <td data-ui-7d61efe7={''} key={c} className={deskUI.classes(kind(cell(i, c)))}>
                                {deskUI.text(display(cell(i, c)).slice(0, 500))}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!rows.value.length ? (
                      <p data-ui-7d61efe7={''} className={'empty'}>
                        {deskUI.text(query.value ? '没有匹配的记录' : '当前范围没有记录')}
                      </p>
                    ) : null}
                  </div>
                  {panel.value ? (
                    <section
                      data-ui-7d61efe7={''}
                      aria-label={panel.value === 'columns' ? '可见列设置' : '当前行详情'}
                      className={'inspector'}
                    >
                      <div data-ui-7d61efe7={''} className={'caption'}>
                        {panel.value === 'columns' ? (
                          <React.Fragment>
                            {'可见列 '}
                            <span data-ui-7d61efe7={''} className={'spacer'} />
                            <button
                              data-ui-7d61efe7={''}
                              className={'btn sm ghost'}
                              onClick={($event: any) => {
                                hidden.value.clear()
                                page.value = 1
                              }}
                            >
                              {'显示全部'}
                            </button>
                          </React.Fragment>
                        ) : (
                          <React.Fragment>
                            {'行详情 '}
                            {picked.value !== null ? (
                              <strong data-ui-7d61efe7={''} className={'mono'}>
                                {'#'}
                                {deskUI.text(picked.value + 1)}
                              </strong>
                            ) : null}
                            <span data-ui-7d61efe7={''} className={'spacer'} />
                            <button
                              data-ui-7d61efe7={''}
                              title={'上一条记录'}
                              disabled={position.value <= 0}
                              className={'icon-btn'}
                              onClick={($event: any) => {
                                switchRecord(-1)
                              }}
                            >
                              <ChevronLeft data-ui-7d61efe7={''} size={16} />
                            </button>
                            <button
                              data-ui-7d61efe7={''}
                              title={'下一条记录'}
                              disabled={position.value < 0 || position.value === filtered.value.length - 1}
                              className={'icon-btn'}
                              onClick={($event: any) => {
                                switchRecord(+1)
                              }}
                            >
                              <ChevronRight data-ui-7d61efe7={''} size={16} />
                            </button>
                          </React.Fragment>
                        )}
                        <button
                          data-ui-7d61efe7={''}
                          title={'收起详情'}
                          className={'icon-btn'}
                          onClick={($event: any) => {
                            panel.value = ''
                            focusFirst()
                          }}
                        >
                          <X data-ui-7d61efe7={''} size={14} />
                        </button>
                      </div>
                      {panel.value === 'columns' ? (
                        <div data-ui-7d61efe7={''} className={'fields'}>
                          <p data-ui-7d61efe7={''} className={'muted'}>
                            {'隐藏列不参与搜索和导出。至少保留一列。'}
                          </p>
                          {deskUI.entries(data.value.labels).map(([column, c], $index4) => (
                            <label data-ui-7d61efe7={''} key={c}>
                              <input
                                data-ui-7d61efe7={''}
                                type={'checkbox'}
                                checked={!hidden.value.has(c)}
                                disabled={!hidden.value.has(c) && visible.value.length === 1}
                                onChange={($event: any) => {
                                  toggle(c)
                                }}
                              />
                              <span data-ui-7d61efe7={''} className={'truncate'}>
                                {deskUI.text(column)}
                              </span>
                            </label>
                          ))}
                        </div>
                      ) : picked.value !== null ? (
                        <div data-ui-7d61efe7={''} key={picked.value} className={'values'}>
                          {deskUI.entries(visible.value).map(([c], $index5) => (
                            <div data-ui-7d61efe7={''} key={c} className={'field-value'}>
                              <div data-ui-7d61efe7={''} className={'key'}>
                                <b data-ui-7d61efe7={''} title={data.value.labels[c]} className={'truncate'}>
                                  {deskUI.text(data.value.labels[c])}
                                </b>
                                <span data-ui-7d61efe7={''} className={'tag'}>
                                  {deskUI.text(kind(cell(picked.value, c)))}
                                </span>
                                <span data-ui-7d61efe7={''} className={'spacer'} />
                                {fieldPath(c) && cell(picked.value, c) !== undefined ? (
                                  <button
                                    data-ui-7d61efe7={''}
                                    title={'复制路径 ' + fieldPath(c)}
                                    className={'icon-btn'}
                                    onClick={($event: any) => {
                                      copy(fieldPath(c))
                                    }}
                                  >
                                    <FolderTree data-ui-7d61efe7={''} size={14} />
                                  </button>
                                ) : null}
                                {cell(picked.value, c) !== undefined ? (
                                  <button
                                    data-ui-7d61efe7={''}
                                    title={'复制值 · ' + data.value.labels[c]}
                                    className={'icon-btn'}
                                    onClick={($event: any) => {
                                      copy(cellText(cell(picked.value, c)))
                                    }}
                                  >
                                    <Copy data-ui-7d61efe7={''} size={14} />
                                  </button>
                                ) : null}
                              </div>
                              <pre
                                data-ui-7d61efe7={''}
                                tabIndex={0}
                                className={deskUI.classes(kind(cell(picked.value, c)))}
                              >
                                {deskUI.text(display(cell(picked.value, c)))}
                              </pre>
                              {fieldPath(c) && ['array', 'object'].includes(kind(cell(picked.value, c))) ? (
                                <button
                                  data-ui-7d61efe7={''}
                                  className={'btn sm'}
                                  onClick={($event: any) => {
                                    drill(fieldPath(c))
                                  }}
                                >
                                  {'打开子节点'}
                                  <ArrowRight data-ui-7d61efe7={''} size={13} />
                                </button>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p data-ui-7d61efe7={''} className={'empty'}>
                          {'没有可查看的记录'}
                        </p>
                      )}
                    </section>
                  ) : null}
                </div>
                <footer data-ui-7d61efe7={''}>
                  <span data-ui-7d61efe7={''} className={'note'}>
                    <Filter data-ui-7d61efe7={''} size={13} />
                    {deskUI.text(filtered.value.length)}
                    {' / '}
                    {deskUI.text(data.value.rows.length)}
                    {' 行'}
                  </span>
                  <div data-ui-7d61efe7={''} className={'nav'}>
                    <button
                      data-ui-7d61efe7={''}
                      title={'第一页'}
                      disabled={page.value === 1}
                      className={'icon-btn'}
                      onClick={($event: any) => {
                        page.value = 1
                      }}
                    >
                      <ChevronsLeft data-ui-7d61efe7={''} size={15} />
                    </button>
                    <button
                      data-ui-7d61efe7={''}
                      title={'上一页'}
                      disabled={page.value === 1}
                      className={'icon-btn'}
                      onClick={($event: any) => {
                        page.value--
                      }}
                    >
                      <ChevronLeft data-ui-7d61efe7={''} size={16} />
                    </button>
                    <span data-ui-7d61efe7={''}>
                      {deskUI.text(page.value)}
                      {' / '}
                      {deskUI.text(pages.value)}
                    </span>
                    <button
                      data-ui-7d61efe7={''}
                      title={'下一页'}
                      disabled={page.value === pages.value}
                      className={'icon-btn'}
                      onClick={($event: any) => {
                        page.value++
                      }}
                    >
                      <ChevronRight data-ui-7d61efe7={''} size={16} />
                    </button>
                    <button
                      data-ui-7d61efe7={''}
                      title={'最后一页'}
                      disabled={page.value === pages.value}
                      className={'icon-btn'}
                      onClick={($event: any) => {
                        page.value = pages.value
                      }}
                    >
                      <ChevronsRight data-ui-7d61efe7={''} size={15} />
                    </button>
                  </div>
                  <span data-ui-7d61efe7={''} className={'spacer'} />
                  <span data-ui-7d61efe7={''} role={'status'} className={'note'}>
                    {deskUI.text(notice.value || '导出全部匹配行的可见列')}
                  </span>
                  <button
                    data-ui-7d61efe7={''}
                    title={'在内容对比中取用匹配行'}
                    disabled={blocked.value}
                    onClick={compareRows}
                    className={'btn'}
                  >
                    <GitCompareArrows data-ui-7d61efe7={''} size={14} />
                    {'对比'}
                  </button>
                  <button
                    data-ui-7d61efe7={''}
                    title={'导出 CSV'}
                    disabled={blocked.value}
                    className={'btn'}
                    onClick={($event: any) => {
                      save('csv')
                    }}
                  >
                    <FileSpreadsheet data-ui-7d61efe7={''} size={14} />
                    {'CSV'}
                  </button>
                  <button
                    data-ui-7d61efe7={''}
                    title={'导出 JSON'}
                    disabled={blocked.value}
                    className={'btn primary'}
                    onClick={($event: any) => {
                      save('json')
                    }}
                  >
                    <Download data-ui-7d61efe7={''} size={14} />
                    {'JSON'}
                  </button>
                </footer>
              </React.Fragment>
            )}
          </React.Fragment>
        ) : null}
      </dialog>
    </>
  )
})
