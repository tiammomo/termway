import { test } from 'node:test'
import assert from 'node:assert/strict'
import { downloadCapacity, downloadSink, memoryLimit } from '../src/ssh-download.js'
import { transferLimit } from '../src/ssh-files.js'

test('内嵌页仅允许有限内存下载，拒绝乱序、增长和不完整结束', async t => {
  globalThis.window = { self:{}, top:{}, showSaveFilePicker(){throw Error()} }
  t.after(()=>{delete globalThis.window})
  assert.equal(downloadCapacity(), 32 * 1024 * 1024)
  for (const invalid of [-1, 1.5, memoryLimit+1]) assert.throws(() => downloadSink('data.bin',invalid))
  const sink = downloadSink('data.bin', 3)
  assert.equal(sink.direct,false)
  await sink.prepare()
  await assert.rejects(sink.append({offset:1,size:3,data:'eA=='}))
  await assert.rejects(sink.append({offset:0,size:4,data:'eA=='}))
  assert.equal(await sink.append({offset:0,size:3,data:'eA=='}),1)
  await assert.rejects(sink.append({offset:1,size:3,data:'MTIz'}))
  await assert.rejects(sink.commit({phase:'complete',size:3}))
  sink.abort()
  await assert.rejects(sink.append({offset:1,size:3,data:'eA=='}))
})

test('本机流式保存限 1 GiB，取消时关闭异步返回的写入器', async t => {
  const frame = {}
  let resolve,aborted=0
  globalThis.window = {self:frame,top:frame,showSaveFilePicker:async()=>({
    async getFile(){return {size:0}},
    createWritable(){return new Promise(done=>{resolve=done})},
  })}
  t.after(()=>{delete globalThis.window})
  assert.equal(downloadCapacity(), 1024 ** 3)
  assert.throws(()=>downloadSink('file.bin',transferLimit+1))
  const sink=downloadSink('file.bin',transferLimit)
  assert.equal(sink.direct,true)
  const ready=sink.prepare()
  await new Promise(done=>setImmediate(done))
  sink.abort()
  resolve({abort:async()=>aborted++})
  await ready
  assert.equal(aborted,1)
})
