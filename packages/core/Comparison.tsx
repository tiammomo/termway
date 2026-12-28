import * as React from 'react'
import * as deskUI from '../web/state'
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Braces,
  Check,
  ClipboardCopy,
  Columns2,
  FileInput,
  Table2,
  FileText,
  GitCompareArrows,
  ListFilter,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react'
import { checkText, compare, fileText } from './compare.mjs'
import './Comparison.module-view.css'

export default deskUI.view('Comparison', ($input, $send) => {
  const props = $input
  const emit = $send
  const dialog = deskUI.cell(null)
  const page = deskUI.cell(null)
  const shown = deskUI.cell(false)
  const inputs = deskUI.cell(['', ''])
  const labels = deskUI.cell(['', ''])
  const json = deskUI.cell(false)
  const trim = deskUI.cell(false)
  const fold = deskUI.cell(false)
  const changedOnly = deskUI.cell(false)
  const error = deskUI.cell('')
  const result = deskUI.handle(null)
  const current = deskUI.cell(0)
  const pending = deskUI.cell(false)
  let inFlight = 0
  const generation = [0, 0]
  const picker = deskUI.cell()
  const slot = deskUI.cell(0)
  const titles = ['基准内容', '新内容']
  const rows = deskUI.derive(() => result.value?.rows.filter((r) => !changedOnly.value || r.kind !== 'same'))
  const sizes = deskUI.derive(() =>
    inputs.value.map((text) => Array.from(text).length.toLocaleString('en-US')),
  )
  const hasText = deskUI.derive(() => inputs.value.some(Boolean))
  async function open(fromTable = false) {
    if (fromTable) edit()
    error.value = ''
    shown.value = true
    await deskUI.afterPaint()
    if (!dialog.value.open) dialog.value.showModal()
    if (result.value) {
      page.value?.focus({
        preventScroll: true,
      })
      go(current.value)
    } else dialog.value.querySelector('textarea')?.focus()
  }
  deskUI.publish({
    open,
  })
  function close() {
    shown.value = false
    pending.value = false
    generation[0]++
    generation[1]++
  }
  function replace(i, text, label) {
    generation[i]++
    inputs.value[i] = text
    labels.value[i] = label
    error.value = ''
    emit('draft', hasText.value)
  }
  function setText(i, value, label = '') {
    try {
      replace(i, checkText(value), label)
    } catch (err) {
      error.value = titles[i] + ' · ' + err.message
    }
  }
  function capture(i) {
    try {
      const value = props.read()
      setText(i, value.text, value.label)
    } catch (err) {
      error.value = err.message
    }
  }
  function captureTable(i) {
    try {
      const { text, label } = props.fromViewer()
      const value = checkText(text)
      if (!hasText.value) json.value = true
      replace(i, value, label)
    } catch (err) {
      error.value = err.message
    }
  }
  function swap() {
    const [left, right] = inputs.value
    const [l, r] = labels.value
    replace(0, right, r)
    replace(1, left, l)
  }
  function loadFile(i) {
    slot.value = i
    picker.value.value = ''
    picker.value.click()
  }
  function dropped(event, i) {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    const files = event.dataTransfer.files
    if (files.length !== 1) {
      error.value = '每侧一次只能导入一个 UTF-8 文本文件。'
      return
    }
    picked(files[0], i)
  }
  async function picked(file, i) {
    if (!file || pending.value) return
    const operation = ++inFlight
    const token = ++generation[i]
    pending.value = true
    try {
      const text = await fileText(file)
      if (token === generation[i]) replace(i, text, file.name)
    } catch (err) {
      if (token === generation[i]) error.value = err.message
    } finally {
      if (inFlight === operation) pending.value = false
    }
  }
  function paste(e, i) {
    const text = e.clipboardData?.getData('text/plain')
    if (!text) return
    const node = e.target
    const original = inputs.value[i]
    const before = original.slice(0, node.selectionStart)
    const after = original.slice(node.selectionEnd)
    try {
      checkText(before + text + after)
    } catch (err) {
      e.preventDefault()
      error.value = err.message
    }
  }
  function resume() {
    edit()
    deskUI.afterPaint(() => dialog.value.querySelector('textarea')?.focus())
  }
  function edit() {
    result.value = null
    error.value = ''
    changedOnly.value = false
  }
  function reset() {
    edit()
    replace(0, '', '')
    replace(1, '', '')
    json.value = trim.value = fold.value = false
    deskUI.afterPaint(() => dialog.value.querySelector('textarea')?.focus())
  }
  function advance() {
    edit()
    replace(0, inputs.value[1], labels.value[1])
    replace(1, '', '')
    deskUI.afterPaint(() => dialog.value.querySelectorAll('textarea')[1]?.focus())
  }
  async function go(index) {
    const count = result.value?.blocks.length
    if (!count) return
    current.value = (index + count) % count
    await deskUI.afterPaint()
    const row = page.value?.querySelector('[data-row="' + result.value?.blocks[current.value] + '"]')
    if (!row) return
    // On a wrapped log line the changed character may be many screens down.
    const mark = Array.from<HTMLElement>(row.querySelectorAll('mark')).find(
      (el) => el.textContent && el.getClientRects().length,
    )
    const target = mark || row
    const box = target.getBoundingClientRect()
    const viewport = page.value.getBoundingClientRect()
    page.value.scrollTop += box.top - viewport.top - Math.max(8, (viewport.height - box.height) / 2)
  }
  function run() {
    try {
      error.value = ''
      const report = compare(...inputs.value, {
        json: json.value,
        trim: trim.value,
        fold: fold.value,
      })
      result.value = report
      current.value = 0
      deskUI.afterPaint(() => {
        page.value?.focus({
          preventScroll: true,
        })
        go(0)
      })
    } catch (err) {
      error.value = err.message
    }
  }
  function keydown(e) {
    if (e.isComposing || pending.value) return
    if (!result.value && (e.ctrlKey || e.metaKey) && e.key === 'Enter' && hasText.value) run()
    else if (result.value && e.key === 'F3') go(current.value + (e.shiftKey ? -1 : 1))
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return () => (
    <>
      <dialog
        {...deskUI.attributeProps($input)}
        data-ui-68342aae={''}
        aria-label={'内容对比'}
        ref={deskUI.attach(dialog)}
        onClose={close}
        onKeyDown={keydown}
        className={'comparison'}
      >
        {shown.value ? (
          <React.Fragment>
            <header data-ui-68342aae={''}>
              <span data-ui-68342aae={''} className={'symbol'}>
                <GitCompareArrows data-ui-68342aae={''} size={19} />
              </span>
              <h2 data-ui-68342aae={''}>{'内容对比'}</h2>
              <span data-ui-68342aae={''} className={'spacer'} />
              <button
                data-ui-68342aae={''}
                disabled={!hasText.value && !error.value}
                onClick={reset}
                className={'btn sm ghost clear'}
              >
                <RotateCcw data-ui-68342aae={''} size={14} />
                {'清空对比'}
              </button>
              <button
                data-ui-68342aae={''}
                aria-label={'关闭内容对比'}
                className={'icon-btn'}
                onClick={($event: any) => {
                  dialog.value.close()
                }}
              >
                <X data-ui-68342aae={''} size={17} />
              </button>
            </header>
            {!result.value ? (
              <React.Fragment>
                <div data-ui-68342aae={''} className={'options'}>
                  <div data-ui-68342aae={''} role={'group'} aria-label={'对比模式'} className={'modes'}>
                    <button
                      data-ui-68342aae={''}
                      aria-pressed={!json.value}
                      onClick={($event: any) => {
                        json.value = false
                        error.value = ''
                      }}
                    >
                      <FileText data-ui-68342aae={''} size={14} />
                      {'文本'}
                    </button>
                    <button
                      data-ui-68342aae={''}
                      aria-pressed={json.value}
                      onClick={($event: any) => {
                        json.value = true
                        error.value = ''
                      }}
                    >
                      <Braces data-ui-68342aae={''} size={14} />
                      {'JSON'}
                    </button>
                  </div>
                  {json.value ? (
                    <span data-ui-68342aae={''} className={'muted'}>
                      {'整理对象键顺序，保留数组顺序及数字原文'}
                    </span>
                  ) : (
                    <React.Fragment>
                      <label data-ui-68342aae={''}>
                        <input
                          data-ui-68342aae={''}
                          type={'checkbox'}
                          checked={!!trim.value}
                          onChange={($event: any) => {
                            trim.value = $event.target.checked
                          }}
                        />
                        {'忽略行首尾空白'}
                      </label>
                      <label data-ui-68342aae={''}>
                        <input
                          data-ui-68342aae={''}
                          type={'checkbox'}
                          checked={!!fold.value}
                          onChange={($event: any) => {
                            fold.value = $event.target.checked
                          }}
                        />
                        {'忽略大小写'}
                      </label>
                    </React.Fragment>
                  )}
                  <span data-ui-68342aae={''} className={'spacer'} />
                  <button
                    data-ui-68342aae={''}
                    title={'交换两侧内容'}
                    disabled={!hasText.value || pending.value}
                    onClick={swap}
                    className={'icon-btn'}
                  >
                    <ArrowLeftRight data-ui-68342aae={''} size={16} />
                  </button>
                </div>
                <div data-ui-68342aae={''} className={'drafts'}>
                  {deskUI.entries(titles).map(([name, i], $index0) => (
                    <section
                      data-ui-68342aae={''}
                      key={name}
                      aria-label={name + '编辑区'}
                      onDragOver={($event: any) => {
                        $event.dataTransfer.types.includes('Files') && $event.preventDefault()
                      }}
                      onDrop={($event: any) => {
                        dropped($event, i)
                      }}
                    >
                      <div data-ui-68342aae={''} className={'bar'}>
                        <b data-ui-68342aae={''}>{deskUI.text(name)}</b>
                        <span data-ui-68342aae={''} className={'spacer'} />
                        {$input.fromViewer ? (
                          <button
                            data-ui-68342aae={''}
                            disabled={pending.value}
                            title={'取查看器中的匹配行和可见列'}
                            aria-label={'取查看器数据为' + name}
                            className={'btn sm from-table'}
                            onClick={($event: any) => {
                              captureTable(i)
                            }}
                          >
                            <Table2 data-ui-68342aae={''} size={14} />
                            {'取表格'}
                          </button>
                        ) : null}
                        {$input.read ? (
                          <button
                            data-ui-68342aae={''}
                            disabled={pending.value}
                            title={$input.captureLabel}
                            className={'btn sm'}
                            onClick={($event: any) => {
                              capture(i)
                            }}
                          >
                            <ClipboardCopy data-ui-68342aae={''} size={14} />
                            {deskUI.text($input.captureLabel)}
                          </button>
                        ) : null}
                        <button
                          data-ui-68342aae={''}
                          disabled={pending.value}
                          aria-label={'从文件导入' + name}
                          title={'导入 UTF-8 文本文件'}
                          className={'icon-btn'}
                          onClick={($event: any) => {
                            loadFile(i)
                          }}
                        >
                          <FileInput data-ui-68342aae={''} size={16} />
                        </button>
                      </div>
                      <textarea
                        data-ui-68342aae={''}
                        value={inputs.value[i]}
                        aria-label={name}
                        spellCheck={'false'}
                        autoComplete={'off'}
                        autoCapitalize={'off'}
                        placeholder={
                          i ? '粘贴更新后的内容，或从当前标签取用…' : '粘贴原始内容，或拖入 UTF-8 文件…'
                        }
                        className={'mono'}
                        onPaste={($event: any) => {
                          paste($event, i)
                        }}
                        onChange={($event: any) => {
                          setText(i, $event.target.value)
                          $event.target.value = inputs.value[i]
                        }}
                      />
                      <div data-ui-68342aae={''} className={'meta muted'}>
                        <span data-ui-68342aae={''} className={'truncate'}>
                          {deskUI.text(
                            labels.value[i] || (inputs.value[i] ? '手动输入' : '每侧最多 256 KiB · 2,000 行'),
                          )}
                        </span>
                        <span data-ui-68342aae={''} className={'spacer'} />
                        <span data-ui-68342aae={''} className={'mono'}>
                          {deskUI.text(sizes.value[i])}
                          {' 字符'}
                        </span>
                      </div>
                    </section>
                  ))}
                  <input
                    data-ui-68342aae={''}
                    type={'file'}
                    ref={deskUI.attach(picker)}
                    aria-label={'导入文本文件'}
                    hidden={true}
                    onChange={($event: any) => {
                      picked($event.target.files[0], slot.value)
                    }}
                  />
                </div>
              </React.Fragment>
            ) : (
              <React.Fragment>
                <div data-ui-68342aae={''} className={'options summary'}>
                  <span data-ui-68342aae={''} className={'count changed'}>
                    {'修改 '}
                    {deskUI.text(result.value.totals.changed)}
                  </span>
                  <span data-ui-68342aae={''} className={'count added'}>
                    {'新增 '}
                    {deskUI.text(result.value.totals.added)}
                  </span>
                  <span data-ui-68342aae={''} className={'count removed'}>
                    {'删除 '}
                    {deskUI.text(result.value.totals.removed)}
                  </span>
                  <span data-ui-68342aae={''} className={'spacer'} />
                  <button
                    data-ui-68342aae={''}
                    disabled={!result.value.blocks.length}
                    aria-pressed={changedOnly.value}
                    className={'btn sm'}
                    onClick={($event: any) => {
                      changedOnly.value = !changedOnly.value
                      go(current.value)
                    }}
                  >
                    <ListFilter data-ui-68342aae={''} size={14} />
                    {'只看差异 '}
                  </button>
                  {result.value.blocks.length ? (
                    <div data-ui-68342aae={''} className={'nav'}>
                      <button
                        data-ui-68342aae={''}
                        title={'上一处差异 (Shift + F3)'}
                        className={'icon-btn'}
                        onClick={($event: any) => {
                          go(current.value - 1)
                        }}
                      >
                        <ArrowUp data-ui-68342aae={''} size={15} />
                      </button>
                      <span data-ui-68342aae={''} role={'status'}>
                        {deskUI.text(current.value + 1)}
                        {' / '}
                        {deskUI.text(result.value.blocks.length)}
                        {' 处'}
                      </span>
                      <button
                        data-ui-68342aae={''}
                        title={'下一处差异 (F3)'}
                        className={'icon-btn'}
                        onClick={($event: any) => {
                          go(current.value + 1)
                        }}
                      >
                        <ArrowDown data-ui-68342aae={''} size={15} />
                      </button>
                    </div>
                  ) : (
                    <span data-ui-68342aae={''} role={'status'} className={'same-hint'}>
                      <Check data-ui-68342aae={''} size={15} />
                      {'按当前规则内容一致'}
                    </span>
                  )}
                </div>
                <div data-ui-68342aae={''} className={'report'}>
                  <div data-ui-68342aae={''} className={'headings'}>
                    {deskUI.entries(titles).map(([name, i], $index1) => (
                      <b data-ui-68342aae={''} key={name}>
                        {deskUI.text(name)}{' '}
                        <span data-ui-68342aae={''} className={'muted'}>
                          {deskUI.text(labels.value[i])}
                        </span>
                      </b>
                    ))}
                  </div>
                  <div
                    data-ui-68342aae={''}
                    ref={deskUI.attach(page)}
                    role={'region'}
                    aria-label={'逐行差异'}
                    tabIndex={0}
                    className={'diff mono'}
                  >
                    {deskUI.entries(rows.value).map(([row], $index2) => (
                      <div
                        data-ui-68342aae={''}
                        key={row.id}
                        data-row={row.id}
                        className={deskUI.classes([
                          'change',
                          row.kind,
                          {
                            selected: row.block === current.value,
                          },
                        ])}
                      >
                        {deskUI.entries(['left', 'right']).map(([side, i], $index3) => (
                          <div
                            data-ui-68342aae={''}
                            key={side}
                            className={deskUI.classes([
                              'cell',
                              side,
                              {
                                absent: !row[side],
                              },
                            ])}
                          >
                            {row[side] ? (
                              <React.Fragment>
                                <span data-ui-68342aae={''} className={'num'}>
                                  {deskUI.text(row[side])}
                                </span>
                                <span data-ui-68342aae={''} className={'sign'}>
                                  {deskUI.text(row.kind === 'same' ? '' : i ? '+' : '−')}
                                </span>
                                <span data-ui-68342aae={''} className={'line'}>
                                  {deskUI.entries(i ? row.after : row.before).map(([part, k], $index4) => (
                                    <React.Fragment key={k}>
                                      {k === 1 ? (
                                        <mark data-ui-68342aae={''}>{deskUI.text(part)}</mark>
                                      ) : (
                                        <React.Fragment>{deskUI.text(part)}</React.Fragment>
                                      )}
                                    </React.Fragment>
                                  ))}
                                </span>
                              </React.Fragment>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              </React.Fragment>
            )}
            {error.value ? (
              <div data-ui-68342aae={''} role={'alert'} className={'error'}>
                {deskUI.text(error.value)}
              </div>
            ) : null}
            <footer data-ui-68342aae={''}>
              {!result.value ? (
                <span data-ui-68342aae={''} className={'muted note'}>
                  <ShieldCheck data-ui-68342aae={''} size={15} />
                  {'仅在本页保留。关闭窗口可继续编辑，刷新后清空。'}
                </span>
              ) : (
                <span data-ui-68342aae={''} className={'muted note'}>
                  <Columns2 data-ui-68342aae={''} size={15} />
                  {deskUI.text(
                    json.value
                      ? 'JSON · 整理键顺序'
                      : '文本' +
                          (trim.value ? ' · 忽略行首尾空白' : '') +
                          (fold.value ? ' · 忽略大小写' : ''),
                  )}
                </span>
              )}
              <span data-ui-68342aae={''} className={'spacer'} />
              {result.value ? (
                <React.Fragment>
                  <button data-ui-68342aae={''} onClick={resume} className={'btn'}>
                    <Pencil data-ui-68342aae={''} size={14} />
                    {'继续编辑'}
                  </button>
                  <button data-ui-68342aae={''} onClick={advance} className={'btn primary'}>
                    <Plus data-ui-68342aae={''} size={15} />
                    {'以新内容为基准'}
                  </button>
                </React.Fragment>
              ) : (
                <button
                  data-ui-68342aae={''}
                  disabled={!hasText.value || pending.value}
                  onClick={run}
                  className={'btn primary'}
                >
                  <GitCompareArrows data-ui-68342aae={''} size={15} />
                  {'开始对比'}
                </button>
              )}
            </footer>
          </React.Fragment>
        ) : null}
      </dialog>
    </>
  )
})
