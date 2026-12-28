import test from 'node:test'
import assert from 'node:assert/strict'
import { demoShell, demos } from '../src/ssh-demo.js'

function session() {
  const output = []
  const terminal = { write: s => output.push(s), writeln: s => output.push(s) }
  const input = demoShell(terminal, demos[0], () => assert.fail())
  const run = command => { input(command); input('\r') }
  return { input, run, output }
}

test('demo resolves relative and absolute paths without treating typed arguments as commands', () => {
  const { run, output } = session()
  run('echo cd logs')
  run('cd missing')
  run('pwd')
  run('cat access.log')
  assert.ok(output.some(text => text.includes('directory unavailable')))
  run('cd apps')
  run('cd ~/logs')
  run('pwd')
  run('cat wrong.log')
  run('cat access.log')
  run('cd ..')
  run('cd /home/demo/logs/')
  run('pwd')
  assert.equal(output.filter(text => text==='/home/demo/logs').length, 2)
  assert.ok(output.some(text => text.includes('unknown')))
})

test('staging a command never appends to a draft or triggers execution', () => {
  const { input, output } = session()
  const stage = text => input(text, { requireEmpty: true })
  input('echo draft')
  assert.equal(stage('cd ~/logs'), false)
  input('\r')
  assert.ok(output.includes('draft'))
  assert.equal(stage('\r'), false)
  assert.equal(stage('cd ~/logs\n'), false)
  assert.equal(stage('cd ~/logs'), true)
  assert.equal(stage('cd ~/logs'), false)
  assert.equal(output.some(text=>text.includes('~/logs') && text.includes(' $ ')),false)
  input('\r')
  input('pwd'); input('\r')
  assert.ok(output.includes('/home/demo/logs'))
})
