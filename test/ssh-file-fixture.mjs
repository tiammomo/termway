import { temporaryKey } from '../test/ssh-fixture.mjs'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import ssh2 from 'ssh2'
import { downloadLimit, previewLimit } from '../src/ssh-files.js'

// A synthetic filesystem. No real filesystem calls, commands, users or hosts.
export async function startFiles({ uploads = false } = {}) {
  const password = randomUUID()
  const state = { connections: 0, channels: 0, closed: 0, auth: 0, input: '', opens: [], reads: [], waiting: 0, handlesClosed: [] }
  const text = Buffer.from('<b>MO20261208108</b> 日志记录\n')
  const binary = Buffer.from([0, 255, 128, 0, 7])
  const records = new Map([
    ['订单  明细.txt', text], ['retry.txt', text], ['fstat-denied.txt', text],
    ['边界.txt', Buffer.concat([Buffer.alloc(previewLimit - 1, 97), Buffer.from('日')])],
    ['live.log', Buffer.from('09:30 INFO   order=108\n09:31 ERROR  upstream HTTP 503\n')],
    ['access.log', text], ['.dotfile', text], ['demo.bin', binary],
    ['special; name.txt', text], ['waiting.txt', text], ['long.txt', Buffer.alloc(previewLimit+80, 97)],
    ['changed.txt', Buffer.from('not empty')], ['big.bin', null], ['symlink', null],
  ])
  const attrs = name => ({
    mode: name === 'symlink' ? 0o120777 : 0o100644,
    size: name === 'changed.txt' ? 0 : records.get(name)?.length ?? downloadLimit + 1,
    atime: 1765500000, mtime: 1765500000,
  })
  const entries = () => [...records.keys(), 'bad/path', '..', 'bad\u202efile'].map(name =>
    ({ filename: name, longname: name, attrs: attrs(name) }))
  const server = new ssh2.Server({
    hostKeys: [temporaryKey().private],
  }, client => {
    state.connections++
    client.setNoDelay(true)
    client.on('error', () => {})
    client.on('authentication', ctx => {
      if (ctx.method === 'password' && ctx.password === password && ctx.username === 'demo') {
        state.auth++
        return ctx.accept()
      }
      ctx.reject(['password'])
    })
    client.on('session', accept => {
      const session = accept()
      session.on('pty', ack => ack())
      session.on('shell', ack => {
        const stream = ack()
        stream.on('data', chunk => { state.input += chunk.toString(); stream.write(chunk) })
      })
      session.on('sftp', ack => {
        const sftp = ack()
        // ssh2 handles EXTENDED but advertises a fixed, empty version packet.
        // Advertise only our synthetic hardlink handler on this test channel.
        if (uploads) {
          const protocol = sftp._protocol
          const send = protocol.channelData.bind(protocol)
          sftp._protocol = Object.create(protocol)
          sftp._protocol.channelData = (channel, bytes) => {
            if (bytes.length === 9 && bytes[4] === 2) {
              const name = Buffer.from('hardlink@openssh.com')
              bytes = Buffer.concat([bytes, Buffer.from([0,0,0,name.length]), name, Buffer.from([0,0,0,1,49])])
              bytes.writeUInt32BE(bytes.length - 4)
            }
            send(channel, bytes)
          }
        }
        let listed = false
        let file
        state.channels++
        sftp.on('error', () => {})
        sftp.on('close', () => { state.closed++ })
        sftp.on('REALPATH', (id, path) => {
          if (path === '/denied') return sftp.status(id, 3)
          const filename = path === '.' ? '/test' : path
          sftp.name(id, [{ filename, longname: filename, attrs: {} }])
        })
        sftp.on('OPENDIR', (id, path) => {
          file = path
          sftp.handle(id, Buffer.from([1]))
        })
        sftp.on('READDIR', id => {
          if (file === '/no-list') return sftp.status(id, 3)
          if (listed) return sftp.status(id, 1)
          listed = true
          if (file === '/large') {
            sftp.name(id, Array.from({ length: 501 }, (_, i) =>
              ({ filename: String(i), longname: String(i), attrs: { mode: 0o100644 } })))
          } else sftp.name(id, entries())
        })
        sftp.on('LSTAT', (id, path) => {
          if (path === '/test') return sftp.attrs(id, { mode: state.directoryLink ? 0o120777 : 0o040700 })
          file = path.split('/').at(-1)
          if (!records.has(file)) return sftp.status(id, 2)
          sftp.attrs(id, attrs(file))
        })
        sftp.on('OPEN', (id, path, flags, options) => {
          state.opens.push({ path, flags })
          if (uploads && flags === 0x2a && options.mode === 0o600 && /^\/test\/\.modesk-[A-Z2-7]+\.part$/.test(path)) {
            file = path.split('/').at(-1)
            if (records.has(file)) return sftp.status(id, 4)
            records.set(file,Buffer.alloc(0))
            return sftp.handle(id, Buffer.from([3]))
          }
          if (flags !== 1 || path !== '/test/' + file) return sftp.status(id, 3)
          sftp.handle(id, Buffer.from([2]))
        })
        if (uploads) {
          sftp.on('WRITE', (id, handle, offset, data) => {
            if (handle[0] !== 3 || data.length > 32768 || records.get(file)?.length !== offset)
              return sftp.status(id, 4)
            records.set(file, Buffer.concat([records.get(file), data]))
            state.writes = (state.writes || 0) + 1
            if (state.slow) setTimeout(() => sftp.status(id, 0), 200)
            else sftp.status(id, 0)
          })
          sftp.on('EXTENDED', (id, name, params) => {
            if (name !== 'hardlink@openssh.com') return sftp.status(id, 8)
            const n = params.readUInt32BE(0)
            const source = params.toString('utf8', 4, n + 4)
            const dest = params.toString('utf8', n + 8)
            const key = dest.split('/').at(-1)
            if (state.race) records.set(key,Buffer.from('another writer'))
            const existing = records.get(source.split('/').at(-1))
            if (!existing || dest !== '/test/' + key || records.has(key)) return sftp.status(id,4)
            records.set(key,existing)
            sftp.status(id,0)
          })
          sftp.on('REMOVE', (id, path) => {
            if (!path.startsWith('/test/.modesk-') || !records.delete(path.split('/').at(-1)))
              return sftp.status(id,3)
            sftp.status(id,0)
          })
        }
        sftp.on('FSTAT', id => {
          if (file === 'fstat-denied.txt') return sftp.status(id, 3)
          sftp.attrs(id, attrs(file))
        })
        sftp.on('READ', (id, handle, offset, length) => {
          state.reads.push({ file, offset, length })
          if (file === 'retry.txt' && state.reads.filter(item=>item.file===file).length === 1) return sftp.status(id, 3)
          if (file === 'waiting.txt' || file === state.stallOn) { state.waiting++; return }
          const data = records.get(file)
          if (!data || offset >= data.length) return sftp.status(id, 1)
          sftp.data(id, data.subarray(offset, offset + Math.min(length, 16000)))
        })
        sftp.on('CLOSE', id => {
          state.handlesClosed.push(file)
          sftp.status(id, file==='fstat-denied.txt' ? 4 : 0)
        })
      })
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { port:server.address().port, password, text, binary, state, records, close: () => server.close() }
}
