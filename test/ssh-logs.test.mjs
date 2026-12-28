import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lineLimit, logContext, logLines, logMatches, retainBookmarks, tailChange, tailLimit, tailSnapshot } from '../src/ssh-logs.js'
import { previewText } from '../src/ssh-files.js'
import { demoFiles } from '../src/ssh-demo-files.js'

function sample(value) {
  const bytes=Buffer.from(value)
  return tailSnapshot(bytes.subarray(-tailLimit),bytes.length)
}

test('跨 UTF-8 边界的片段位置按字节标示，未写完的字符留到下一次读取', () => {
  const growing=sample(Buffer.from('首行\n末行').subarray(0,-1))
  assert.equal(growing.text,'首行\n末')
  assert.equal(growing.end,10)
  assert.equal(growing.size,12)
  assert.equal(tailChange(growing,sample('首行\n末行')),'')
  assert.equal(sample('含\x00空字符'),null)
  assert.equal(sample('\x1b[32m'),null)
  assert.equal(sample(Buffer.from([0x80,0x81])),null)
  assert.equal(sample('x\u202eabc').text,'x�abc')
  assert.equal(tailSnapshot(Buffer.alloc(0),null),null)
  assert.equal(tailSnapshot(Buffer.alloc(5),-1),null)
  assert.equal(tailSnapshot(Buffer.alloc(5),123),null)
})

test('尾读比较能区分追加、截断、同大小改写及连续性未知', () => {
  const base = '开始'+'日志片段\n'.repeat(6000)
  const prior = sample(base)
  assert.equal(tailChange(prior,sample(base+'末尾')),'')
  assert.match(tailChange(prior,sample('新文件')),/截断/)
  assert.match(tailChange(sample('记录 1'),sample('记录 2')),/轮转/)
  assert.match(tailChange(sample('记录 1'),sample('替换内容较长')),/轮转/)
  assert.match(tailChange(prior,sample(base+'x'.repeat(tailLimit+16))),/没有重叠/)
  assert.equal(tailChange(sample(''),sample('首条')),'')
})

test('按级别与字面量联合筛选，包括重复、正则特殊字符与大小写，保留原文行号', () => {
  const log = logLines('INFO [a+] <b>\r\n2026 WARN [A+] [A+]\nERROR upstream\rGET /orders 404 3ms\n\n')
  assert.equal(log.counts.warn,2)
  assert.equal(log.total,5)
  const rows = logMatches(log.rows,'[a+]','warn')
  assert.equal(rows.length,1)
  assert.equal(rows[0].number,2)
  assert.equal(rows[0].parts.filter(part=>part.mark).length,2)
  assert.equal(rows[0].parts.map(p=>p.text).join(''),rows[0].text)
  assert.equal(logMatches(log.rows,'o [a','all')[0].parts.map(p=>p.text).join(''),'INFO [a+] <b>')
  const huge = logMatches(logLines('a'.repeat(tailLimit)).rows,'a','all')
  assert.ok(huge[0].parts.length<1300)
  assert.equal(huge[0].parts.map(p=>p.text).join(''),'a'.repeat(tailLimit))
})

test('大量短行最多显示 500 行，开头和末尾使用各自的片段行号', () => {
  const value = 'x\n'.repeat(1001)
  const start=logLines(value), tail=logLines(value,true)
  assert.equal(start.rows.length,lineLimit)
  assert.equal(start.rows.at(-1).number,lineLimit)
  assert.equal(tail.rows.length,lineLimit)
  assert.equal(tail.rows[0].number,502)
  assert.equal(tail.rows.at(-1).number,1001)
  assert.equal(logLines('').total,0)
})

test('演示跟随后追加日志且定期轮转，各读取者使用独立计数', () => {
  const get = tick => demoFiles({action:'tail',path:'/home/demo/logs/orders.log',tick})
  const initial=get(0)
  assert.equal(get(1).text.startsWith(initial.text),true)
  assert.match(tailChange(get(59),get(60)),/轮转/)
  assert.deepEqual(initial,get(0))
})

test('有 BOM 的完整 UTF-8 预览在首次查看末尾和后续追加时不误报内容改变', () => {
  const body=Buffer.from('\uFEFF日志开始\n')
  const prefix={text:previewText(body,false),start:0,end:body.length,size:body.length}
  assert.equal(tailChange(prefix,sample(body)),'')
  assert.equal(tailChange(prefix,sample(body.toString()+'追加\n')),'')
  assert.match(tailChange(prefix,sample('\uFEFF不同日志\n')),/轮转/)
})

test('展开相邻命中的上下文只显示一次且不污染命中、高亮与间隔计数', () => {
  const rows = logLines('WARN x\nINFO x\nWARN x\nERROR y\nDEBUG a\nINFO b\nINFO c\nWARN x\n').rows
  const hits = logMatches(rows, 'x', 'warn')
  const displayed = logContext(rows, hits, 1)
  assert.deepEqual(displayed.map(r => r.number), [1, 2, 3, 4, 7, 8])
  assert.deepEqual(displayed.map(r => r.matchIndex), [0, -1, 1, -1, -1, 2])
  assert.deepEqual(displayed.map(r => r.skipped), [0, 0, 0, 0, 2, 0])
  assert.equal(displayed.flatMap(r => r.parts).filter(p => p.mark).length, 3)
  assert.equal(hits.length, 3)
  assert.deepEqual(logContext(rows, hits, 0).map(r => r.number), [1, 3, 8])
  assert.equal(logContext(rows, hits, 99).length, 3)
  assert.equal(logContext(rows, [], 5).length, 0)
  assert.equal(logContext(rows, hits, 5).length, rows.length)
})

test('片段行号不从 1 开始时上下文仍受显示范围限制', () => {
  const rows = logLines('INFO z\n'.repeat(999) + 'WARN stop\n', true).rows
  const hits = logMatches(rows, '', 'warn')
  const result = logContext(rows, hits, 2)
  assert.deepEqual(result.map(r => r.number), [998, 999, 1000])
  assert.deepEqual(result.map(r => r.matchIndex), [-1, -1, 0])
})

test('书签只保留同一窗口、原文未变且仍在范围内的行', () => {
  const prev = sample('ERROR 订单\r\n⚙️进行')
  const marks = new Set([1, 2])
  assert.deepEqual(retainBookmarks(marks, prev, sample(prev.text + '中\n')), new Set([1]))
  assert.deepEqual(retainBookmarks(marks, prev, sample(prev.text + '\nOK\n')), marks)
  assert.equal(retainBookmarks(marks, prev, sample('ERROR 订单\n')).size, 0)
  assert.equal(retainBookmarks(marks, prev, sample('WARN 订单\n⚙️进行')).size, 0)
  assert.equal(retainBookmarks(marks, prev, {...prev, start: 8}).size, 0)
  assert.equal(retainBookmarks(marks, {...prev, truncated: true}, prev).size, 0)
  const full = sample('line\n'.repeat(500))
  assert.deepEqual(retainBookmarks(marks, full, sample(full.text + 'new\n')), new Set([2]))
})

test('单行大量命中后仍为其余匹配行保留高亮，同时严格限制总节点数', () => {
  const text = 'a'.repeat(4000) + '\n' + 'a\n'.repeat(lineLimit - 1)
  const lines = logLines(text)
  const matches = logMatches(lines.rows, 'a', 'all')
  assert.equal(matches.length, lineLimit)
  assert.equal(matches.flatMap(row => row.parts).filter(part => part.mark).length, 1200)
  for (const row of matches) {
    assert.ok(row.parts.some(part => part.mark))
    assert.equal(row.parts.map(part => part.text).join(''), row.text)
  }
})
