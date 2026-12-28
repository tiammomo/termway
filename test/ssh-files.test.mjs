import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import ssh2 from 'ssh2'
import { fileService } from '../server/ssh-files.mjs'
import { entryLimit, previewLimit, previewText, validPath } from '../src/ssh-files.js'
import { startFiles } from './ssh-file-fixture.mjs'

async function session(t, timeout) {
  const fixture = await startFiles()
  const client = new ssh2.Client()
  t.after(() => { client.destroy(); fixture.close() })
  client.connect({ host:'127.0.0.1', port:fixture.port, username:'demo', password:fixture.password })
  await once(client, 'ready')
  client.setNoDelay(true)
  const replies = new Map()
  const received = []
  const service = fileService(client, result => {
    received.push(result.id)
    replies.get(result.id)?.(result)
  }, timeout)
  let seq = 0
  function run(action, path, id=String(++seq)) {
    return new Promise(resolve => {
      replies.set(id, resolve)
      service.request({ id, action, path })
    })
  }
  return { ...fixture, run, received, service }
}

test('SFTP 路径和 UTF-8 预览不包含控制序列，截断不会破坏末尾字符', () => {
  for (const input of ['/a/../b','/a/./b','/x\x00','//','/a/','/a\u202eb','file']) assert.ok(!validPath(input))
  assert.ok(validPath('/test/special; name.txt'))
  for (const mark of ['\u061c','\u200e','\u200f','\u202e','\u2066']) {
    assert.ok(!validPath('/目录/'+mark+'a.txt'))
    assert.equal(previewText(Buffer.from('a'+mark+'b'),false), 'a�b')
  }
  assert.equal(previewText(Buffer.from([0x61,0xff,0x62]),true),null)
  assert.equal(previewText(Buffer.from('a日').subarray(0,2), true), 'a')
  assert.equal(previewText(Buffer.from('a日').subarray(0,2), false), null)
  assert.equal(previewText(Buffer.from('\x1b[31m'), false), null)
})

test('SFTP 目录读取有上限，普通文件按只读方式打开，预览和下载逐字节限长', {timeout:15000}, async t => {
  const { run, state, text, binary } = await session(t)
  assert.ok((await run('write', '/file')).error)
  assert.ok((await run('download', '/test/../file')).error)
  assert.equal(state.channels, 0)
  const directory = await run('list', '.')
  assert.equal(directory.path, '/test', JSON.stringify(directory))
  assert.equal(directory.skipped, 2)
  assert.equal(directory.truncated, false)
  assert.equal(directory.entries.find(e => e.name==='symlink').kind, 'link')
  const big = await run('list', '/large')
  assert.equal(big.entries.length, entryLimit)
  assert.equal(big.truncated, true)
  assert.match((await run('list', '/denied')).error, /权限/)
  assert.match((await run('preview', '/test/symlink')).error, /普通文件/)
  assert.match((await run('download', '/test/big.bin')).error, /2 MiB/)
  assert.equal(state.opens.length, 0)
  assert.equal((await run('preview', '/test/special; name.txt')).text, text.toString())
  const prefix = await run('preview', '/test/long.txt')
  assert.equal(prefix.text.length, previewLimit)
  assert.equal(prefix.truncated, true)
  assert.equal(state.reads.at(-1).offset+state.reads.at(-1).length, previewLimit+1)
  assert.equal((await run('preview', '/test/demo.bin')).text, null)
  assert.deepEqual(Buffer.from((await run('download','/test/demo.bin')).data,'base64'), binary)
  assert.match((await run('download', '/test/changed.txt')).error, /大小发生变化/)
  assert.ok(state.opens.every(open => open.flags===1))
  assert.equal(state.connections, 1)
  assert.equal(state.auth, 1)
  assert.equal(state.input, '')
})

test('取消和超时仅关闭当前 SFTP 通道，忽略迟到的回应', {timeout:9000}, async t => {
  const { service, run, state, received } = await session(t, 1400)
  run('preview', '/test/waiting.txt', 'cancelled')
  for (let n=0; !state.waiting && n<100; n++) await delay(10)
  assert.equal(state.waiting,1)
  service.request({ id:'cancelled', action:'cancel' })
  assert.match((await run('preview','/test/waiting.txt')).error, /超时/)
  assert.equal((await run('list','.')).path, '/test')
  for (let n=0; state.closed < state.channels && n<100; n++) await delay(10)
  assert.equal(state.closed, state.channels)
  assert.ok(!received.includes('cancelled'))
  assert.equal(state.auth,1)
})

test('取消 SFTP 握手后可立即重试，迟到的通道只关闭一次', () => {
  const calls=[], replies=[]
  const service=fileService({ sftp: cb=>calls.push(cb) }, item=>replies.push(item))
  service.request({ id:'first', action:'list', path:'.' })
  service.request({ id:'first', action:'cancel' })
  service.request({ id:'next', action:'list', path:'.' })
  assert.equal(calls.length,2)
  let ended=0
  calls[0](null, { on() {}, once() {}, end() { ended++ } })
  assert.equal(ended,1)
  calls[1](new Error())
  assert.equal(replies.length,1)
  assert.equal(replies[0].id,'next')
  assert.match(replies[0].error,/启用/)
})

test('READDIR、FSTAT 和 READ 报错时主动关闭句柄，保留首个错误并可重试', {timeout:10000}, async t => {
  const { run, state, text } = await session(t)
  assert.match((await run('list','/no-list')).error, /权限/)
  assert.match((await run('preview','/test/fstat-denied.txt')).error, /权限/)
  assert.match((await run('preview','/test/retry.txt')).error, /权限/)
  assert.equal((await run('preview','/test/retry.txt')).text, text.toString())
  assert.deepEqual(state.handlesClosed, ['/no-list','fstat-denied.txt','retry.txt','retry.txt'])
  const result=await run('preview','/test/边界.txt')
  assert.equal(result.text,'a'.repeat(previewLimit-1))
  assert.equal(result.truncated,true)
  assert.deepEqual(Buffer.from((await run('download','/test/订单  明细.txt')).data,'base64'),text)
  assert.equal(state.opens.at(-1).path,'/test/订单  明细.txt')
  assert.equal(state.connections,1)
})

test('慢速终端可立即获得重试提示，取消操作始终有效', () => {
  const calls=[], replies=[]
  const files=fileService({sftp:cb=>calls.push(cb)}, result=>replies.push(result))
  files.request({id:'busy',action:'list',path:'.'},true)
  assert.match(replies[0].error,/繁忙/)
  assert.equal(calls.length,0)
  files.request({id:'a',action:'list',path:'.'})
  files.request({id:'a',action:'cancel'},true)
  files.request({id:'b',action:'list',path:'.'})
  assert.equal(calls.length,2)
  calls[0](new Error())
  calls[1](new Error())
  assert.deepEqual(replies.map(r=>r.id),['busy','b'])
})

test('回环 SFTP 只读最后 64 KiB，按 FSTAT 的字节范围读取并限制频率', {timeout:12000}, async t => {
  const { run, state, records } = await session(t)
  const body = Buffer.concat([Buffer.from('discarded日'), Buffer.alloc(previewLimit-2,97)])
  records.set('live.log',body)
  const log = await run('tail','/test/live.log')
  assert.equal(log.text,'a'.repeat(previewLimit-2))
  assert.equal(log.size,body.length)
  assert.equal(log.start,body.length-previewLimit+2)
  assert.equal(log.end,body.length)
  assert.equal(state.reads[0].offset,body.length-previewLimit)
  assert.equal(state.reads.at(-1).offset+state.reads.at(-1).length,body.length)
  assert.equal(state.auth,1)
  assert.equal(state.connections,1)
  assert.equal(state.input,'')
  assert.deepEqual(state.handlesClosed,['live.log'])
  assert.match((await run('tail','/test/live.log')).error,/频繁/)
  assert.equal(state.channels,1)
  assert.equal((await run('list','.')).path,'/test')
})

test('回环尾读取消与超时释放通道，迟到结果不再推送，同会话可继续读取', {timeout:12000}, async t => {
  const { run, service, state, received } = await session(t,1200)
  run('tail','/test/waiting.txt','cancel-tail')
  for (let n=0; !state.waiting && n<100; n++) await delay(10)
  assert.equal(state.waiting,1)
  service.request({id:'cancel-tail',action:'cancel'},true)
  await delay(1030)
  assert.match((await run('tail','/test/waiting.txt')).error,/超时/)
  assert.match((await run('tail','/test/live.log')).text,/upstream/)
  for (let n=0; state.closed < state.channels && n<100; n++) await delay(10)
  assert.equal(state.closed,state.channels)
  assert.equal(state.channels,3)
  assert.equal(state.input,'')
  assert.ok(!received.includes('cancel-tail'))
  assert.equal(state.connections,1)
})

test('尾读发现文件中途缩短、二进制或链接时拒绝输出并清理资源', {timeout:10000}, async t => {
  const { run, state, records } = await session(t)
  records.set('live.log', Buffer.alloc(0))
  assert.deepEqual((await run('tail','/test/live.log')).text,'')
  await delay(1020)
  assert.match((await run('tail','/test/big.bin')).error,/截断或轮转/)
  await delay(1020)
  assert.match((await run('tail','/test/demo.bin')).error,/二进制/)
  await delay(1020)
  assert.match((await run('tail','/test/symlink')).error,/普通文件/)
  assert.deepEqual(state.handlesClosed,['live.log','big.bin','demo.bin'])
  assert.ok(state.opens.every(({flags})=>flags===1))
})
