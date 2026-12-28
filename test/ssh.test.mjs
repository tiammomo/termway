import { temporaryKey } from '../test/ssh-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { on, once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import ssh2 from 'ssh2'
import { WebSocketServer, WebSocket } from 'ws'
import { attachSession } from '../server/tool.mjs'
import { demoShell, demos } from '../src/ssh-demo.js'

const address = '127.0.0.1'

// Short-lived loopback-only SSH server. Echo bytes back without ever starting
// a shell. Generate all keys and passwords in memory for each test.
async function fixture(t) {
  const host = temporaryKey()
  const user = temporaryKey()
  // Use the binary SSH key from the generated OpenSSH public line directly.
  const hostKey = Buffer.from(host.public.split(' ')[1], 'base64')
  const userKey = ssh2.utils.parseKey(user.private)
  const fingerprint = 'SHA256:' + createHash('sha256').update(hostKey).digest('base64').replace(/=$/, '')
  const password = randomUUID()
  const state = { attempts: [], sizes: [] }
  const closed = Promise.withResolvers()
  const server = new ssh2.Server({ hostKeys: [host.private] }, connection => {
    connection.on('error', () => {})
    connection.once('close', () => closed.resolve())
    state.end = () => connection.end()
    connection.on('authentication', ctx => {
      state.attempts.push(ctx.method)
      if (ctx.username !== 'demo') return ctx.reject()
      if (ctx.method === 'password' && ctx.password === password) return ctx.accept()
      if (ctx.method === 'publickey') {
        if (ctx.key.data.equals(userKey.getPublicSSH()) &&
            (!ctx.signature || userKey.verify(ctx.blob, ctx.signature) === true)) return ctx.accept()
      }
      ctx.reject()
    })
    connection.on('session', accept => {
      const session = accept()
      session.on('pty', (ack, _, info) => { state.pty = info; ack() })
      session.on('window-change', (ack, _, info) => { state.sizes.push(info); ack?.() })
      session.on('shell', ack => {
        const stream = ack()
        stream.on('data', chunk => stream.write(chunk))
      })
    })
  })
  server.listen(0, address)
  await once(server, 'listening')
  const gateway = new WebSocketServer({ host: address, port: 0 })
  gateway.on('connection', attachSession)
  await once(gateway, 'listening')
  const ws = new WebSocket('ws://' + address + ':' + gateway.address().port)
  t.after(() => {
    ws.terminate()
    gateway.close()
    server.close()
  })
  await once(ws, 'open')
  const messages = on(ws, 'message')
  return {
    fingerprint, state, privateKey: user.private, closed: closed.promise, terminate: () => ws.terminate(),
    connect: { type: 'connect', host: address, port: server.address().port, username: 'demo',
      auth: 'password', password, rows: 28, cols: 95 },
    send: item => ws.send(JSON.stringify(item)),
    async receive() {
      const { value: [data, binary] } = await messages.next()
      return binary ? data.toString() : JSON.parse(data)
    },
  }
}

test('first-use pin precedes authentication; password, PTY, resize, I/O and disconnect', { timeout: 6000 }, async t => {
  const { send, receive, state, connect, fingerprint } = await fixture(t)
  send(connect)
  assert.deepEqual(await receive(), { type: 'verify', fingerprint })
  assert.deepEqual(state.attempts, [])
  send({ type: 'trust', fingerprint })
  assert.deepEqual(await receive(), { type: 'ready' })
  assert.equal(state.pty.term, 'xterm-256color')
  assert.equal(state.pty.cols, 95)
  send({ type: 'resize', cols: 120, rows: 45 })
  send({ type: 'input', data: '测试 terminal' })
  assert.equal(await receive(), '测试 terminal')
  assert.equal(state.sizes.at(-1).rows, 45)
  send({ type: 'disconnect' })
  assert.deepEqual(await receive(), { type: 'closed' })
})

test('a changed host key is rejected before any authentication', { timeout: 6000 }, async t => {
  const { send, receive, state, connect } = await fixture(t)
  send({ ...connect, fingerprint: 'SHA256:' + 'A'.repeat(43) })
  assert.match((await receive()).message, /主机密钥已更改/)
  assert.deepEqual(state.attempts, [])
})

test('a matching pin permits key authentication', { timeout: 6000 }, async t => {
  const { send, receive, state, connect, fingerprint, privateKey } = await fixture(t)
  send({ ...connect, auth: 'key', privateKey, fingerprint })
  assert.deepEqual(await receive(), { type: 'ready' })
  assert.ok(state.attempts.includes('publickey'))
})

test('untrusted host cannot bypass confirmation', { timeout: 6000 }, async t => {
  const { send, receive, state, connect } = await fixture(t)
  send(connect)
  assert.equal((await receive()).type, 'verify')
  send({ type: 'trust', fingerprint: 'different' })
  assert.equal((await receive()).type, 'error')
  assert.deepEqual(state.attempts, [])
})

test('bad credentials return an actionable error without secrets', { timeout: 6000 }, async t => {
  const { send, receive, connect, fingerprint } = await fixture(t)
  send({ ...connect, password: 'secret-value', fingerprint })
  assert.deepEqual(await receive(), { type: 'error', message: '认证失败，请检查用户名、凭据和服务器认证策略。' })
})

test('simulated terminals keep independent working directories and reject unknown input', () => {
  let output = ''
  const terminal = { cols: 90, rows: 32, write: s => { output += s }, writeln: s => { output += s + '\n' } }
  const first = demoShell(terminal, demos[0])
  const second = demoShell(terminal, demos[1])
  function run(write, command) {
    output = ''
    write(command)
    write('\r')
    return output
  }
  run(first, 'cd logs')
  assert.match(run(first, 'pwd'), /\/home\/demo\/logs/)
  assert.match(run(first, 'cat access.log'), /MO20261208108 200/)
  assert.doesNotMatch(run(second, 'pwd'), /\/home\/demo\/logs/)
  assert.match(run(first, 'unknown'), /本地演示/)
})

test('a dropped browser closes its remote PTY even without an explicit disconnect', { timeout: 6000 }, async t => {
  const { send, receive, connect, fingerprint, terminate, closed } = await fixture(t)
  send({ ...connect, fingerprint })
  assert.equal((await receive()).type, 'ready')
  terminate()
  await closed
})

test('losing a browser during first-use verification never sends SSH credentials', { timeout: 6000 }, async t => {
  const { send, receive, connect, state, terminate, closed } = await fixture(t)
  send(connect)
  assert.equal((await receive()).type, 'verify')
  terminate()
  await closed
  assert.deepEqual(state.attempts, [])
})

test('remote shutdown closes the corresponding tab but leaves another connection running', { timeout: 6000 }, async t => {
  const first = await fixture(t)
  const second = await fixture(t)
  for (const session of [first, second]) {
    session.send({ ...session.connect, fingerprint: session.fingerprint })
    assert.equal((await session.receive()).type, 'ready')
  }
  first.state.end()
  assert.ok(['error', 'closed'].includes((await first.receive()).type))
  second.send({ type: 'input', data: 'isolated' })
  assert.equal(await second.receive(), 'isolated')
})

test('malformed trust records fail closed before authentication', { timeout: 6000 }, async t => {
  const { send, receive, state, connect } = await fixture(t)
  send({ ...connect, fingerprint: '' })
  assert.equal((await receive()).type, 'error')
  assert.deepEqual(state.attempts, [])
})
