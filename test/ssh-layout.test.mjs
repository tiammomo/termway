import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bounds, clamp, one, remove, select, split } from '../src/ssh-layout.js'
import { preferences, xtermOptions } from '../src/ssh-themes.js'

test('focus changes preserve pane placement and replace only the selected slot', () => {
  const pair = split(one('a'), 'columns', 'b')
  assert.equal(pair.active, 'a')
  const right = select(pair, 'b')
  assert.deepEqual(right.slots, ['a', 'b'])
  const changed = select(right, 'c')
  assert.deepEqual(changed.slots, ['a', 'c'])
  assert.equal(changed.active, 'c')
  const stacked = split(changed, 'rows')
  assert.deepEqual(stacked.slots, changed.slots)
  assert.deepEqual(split(stacked, 'single'), one('c'))
  assert.deepEqual(split(one('a'), 'columns', 'a'), one('a'))
})

test('closing a pane does not steal focus from the remaining session', () => {
  const view = split(one('a'), 'columns', 'b')
  assert.deepEqual(remove(view, 'b', ['a', 'c']), split(one('a'), 'columns', 'c'))
  assert.deepEqual(remove(view, 'a', ['b']), one('b'))
  assert.deepEqual(remove(view, 'c', ['a', 'b']), view)
  assert.deepEqual(remove(one('b'), 'b', []), one())
})

test('split bounds protect both panes at narrow and mobile widths', () => {
  const narrow = bounds(375, 812, 'columns')
  assert.deepEqual(narrow, { min: 50, max: 50 })
  const rows = bounds(375, 812, 'rows')
  assert.equal(clamp(0, rows), rows.min)
  assert.equal(clamp(100, rows), rows.max)
  assert.equal(clamp(45.4, rows), 45)
})

test('terminal preferences accept a fixed range of values only', () => {
  const prefs = preferences({ theme: 'invalid', cursorStyle: 'square', fontSize: 99, scrollback: -1, password: 'ignore' })
  assert.deepEqual(prefs, preferences())
  const custom = preferences({ theme: 'grove', fontSize: 18, cursorStyle: 'bar', scrollback: 0, cursorBlink: false })
  const options = xtermOptions(custom)
  assert.equal(options.fontSize, 18)
  assert.equal(options.scrollback, 0)
  assert.equal(options.cursorBlink, false)
  assert.equal(options.cursorStyle, 'bar')
  assert.equal(Object.hasOwn(options, 'shortcuts'), false)
})
