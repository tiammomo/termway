import * as React from 'react'
import * as deskUI from '../packages/web/state'
import { Check, RotateCcw, X } from 'lucide-react'
import { palettes, preferences } from './ssh-themes.js'

export default deskUI.view('ssh-preferences', ($input, $send) => {
  const props = $input
  const emit = $send
  const dialog = deskUI.cell(null)
  const draft = deskUI.cell(preferences())
  function open() {
    draft.value = {
      ...props.value,
    }
    dialog.value.showModal()
  }
  function submit() {
    emit('apply', preferences(draft.value))
    dialog.value.close()
  }
  deskUI.publish({
    open,
  })
  return () => (
    <>
      <dialog
        {...deskUI.attributeProps($input)}
        ref={deskUI.attach(dialog)}
        aria-label={'终端偏好'}
        className={'modal ssh-dialog ssh-settings'}
      >
        <form
          onSubmit={($event: any) => {
            $event.preventDefault()
            deskUI.invoke(submit, $event)
          }}
        >
          <h2>
            {'终端偏好'}
            <span className={'spacer'} />
            <button
              type={'button'}
              title={'关闭'}
              className={'icon-btn'}
              onClick={($event: any) => {
                dialog.value.close()
              }}
            >
              <X size={17} />
            </button>
          </h2>
          <div className={'ssh-colors'}>
            {deskUI.entries(palettes).map(([{ label, colors }, id], $index0) => (
              <button
                key={id}
                type={'button'}
                aria-pressed={id === draft.value.theme}
                style={deskUI.styles({
                  backgroundColor: colors.background,
                  color: colors.foreground,
                })}
                onClick={($event: any) => {
                  draft.value.theme = id
                }}
              >
                <span
                  className={'mono'}
                  style={deskUI.styles({
                    color: colors.brightGreen,
                  })}
                >
                  {'$ '}
                  <span
                    style={deskUI.styles({
                      color: colors.brightBlue,
                    })}
                  >
                    {'ls'}
                  </span>
                </span>{' '}
                {deskUI.text(label)}
                {draft.value.theme === id ? <Check size={14} /> : null}
              </button>
            ))}
          </div>
          <div className={'ssh-form-row'}>
            <label>
              {'字号 · '}
              {deskUI.text(draft.value.fontSize)}
              {' px '}
              <input
                type={'range'}
                value={draft.value.fontSize ?? ''}
                min={'10'}
                max={'24'}
                step={'1'}
                onChange={($event: any) => {
                  draft.value.fontSize = deskUI.numberInput($event.target.value)
                }}
              />
            </label>
            <label>
              {'行间距 '}
              <select
                value={draft.value.lineHeight ?? ''}
                className={'input'}
                onChange={($event: any) => {
                  draft.value.lineHeight = deskUI.numberInput($event.target.value)
                }}
              >
                {deskUI.entries([1, 1.2, 1.4, 1.6]).map(([factor], $index1) => (
                  <option key={factor} value={factor}>
                    {deskUI.text(factor)}
                    {' 倍'}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className={'ssh-form-row'}>
            <label>
              {'滚动缓冲区 '}
              <select
                value={draft.value.scrollback ?? ''}
                className={'input'}
                onChange={($event: any) => {
                  draft.value.scrollback = deskUI.numberInput($event.target.value)
                }}
              >
                {deskUI.entries([0, 1000, 5000, 10000, 20000]).map(([count], $index2) => (
                  <option key={count} value={count}>
                    {deskUI.text(count)}
                    {' 行'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {'光标样式 '}
              <select
                value={draft.value.cursorStyle ?? ''}
                className={'input'}
                onChange={($event: any) => {
                  draft.value.cursorStyle = $event.target.value
                }}
              >
                <option value={'block'}>{'方块'}</option>
                <option value={'bar'}>{'竖线'}</option>
                <option value={'underline'}>{'下划线'}</option>
              </select>
            </label>
          </div>
          <div className={'ssh-form-row'}>
            <label className={'ssh-save'}>
              <input
                type={'checkbox'}
                checked={!!draft.value.cursorBlink}
                onChange={($event: any) => {
                  draft.value.cursorBlink = $event.target.checked
                }}
              />
              {'光标闪烁'}
            </label>
            <label className={'ssh-save'}>
              <input
                type={'checkbox'}
                checked={!!draft.value.shortcuts}
                onChange={($event: any) => {
                  draft.value.shortcuts = $event.target.checked
                }}
              />
              {'显示快捷命令栏'}
            </label>
          </div>
          <p>{'偏好对所有标签生效。调小缓冲区会释放较早的终端输出。'}</p>
          <div className={'ssh-actions'}>
            <button
              type={'button'}
              className={'btn ghost'}
              onClick={($event: any) => {
                draft.value = preferences()
              }}
            >
              <RotateCcw size={14} />
              {'恢复默认'}
            </button>
            <span className={'spacer'} />
            <button
              type={'button'}
              className={'btn'}
              onClick={($event: any) => {
                dialog.value.close()
              }}
            >
              {'取消'}
            </button>
            <button className={'btn primary'}>{'应用设置'}</button>
          </div>
        </form>
      </dialog>
    </>
  )
})
