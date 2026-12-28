// Comparison is local and bounded. No editor state is serialized or sent to a service.
export const MAX_BYTES = 256 * 1024
const MAX_LINES = 2000
const encoder = new TextEncoder()

export function checkText(value) {
  if (typeof value !== 'string' || value.includes('\0')) throw new Error('只能对比文本内容。')
  if (value.length > MAX_BYTES || encoder.encode(value).length > MAX_BYTES) throw new Error('每侧最多 256 KiB，请截取需要的部分。')
  return value.replace(/\r\n?/g,'\n')
}

export async function fileText(file) {
  if (!file || file.size > MAX_BYTES) throw new Error('文件超过 256 KiB，请选择更小的文本文件。')
  let text
  try { text = new TextDecoder('utf-8', {fatal:true}).decode(await file.arrayBuffer()) }
  catch { throw new Error('无法读取文件，请选择 UTF-8 文本。') }
  return checkText(text)
}

// Validate the grammar first. Parse the original tokens rather than converting
// number literals to JS numbers. Duplicate keys would make a sorted view lossy.
function jsonLines(text, paths) {
  try { JSON.parse(text) } catch { throw new Error('不是有效的 JSON，请检查原文或改用文本对比。') }
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+/g)
  let cursor = 0
  let count = 0
  function value(depth, path) {
    if (depth > 64) throw new Error('嵌套超过 64 层，请改用文本对比。')
    if (++count > MAX_LINES) throw new Error('格式化后超过 2,000 行，请缩小范围。')
    const token = tokens[cursor++]
    const object = token === '{'
    if (!object && token !== '[') {
      const literal = token.startsWith('"') ? JSON.stringify(JSON.parse(token)) : token
      return [{ path, text:literal }]
    }
    const end = object ? '}' : ']'
    if (tokens[cursor] === end) { cursor++; return [{path, text:token + end}] }
    const items = []
    const seen = new Set()
    const indent = '  '.repeat(depth)
    do {
      let key = ''
      if (object) {
        key = JSON.parse(tokens[cursor])
        cursor += 2
        if (seen.has(key)) throw new Error('包含重名字段，请改用文本对比以保留所有字段。')
        seen.add(key)
      }
      // Intern paths by parent id to avoid copying a long key into every child.
      const name = JSON.stringify([path, object ? key : items.length])
      if (!paths.has(name)) paths.set(name, paths.size + 1)
      items.push({key, data:value(depth + 1, paths.get(name))})
    } while (tokens[cursor++] === ',')
    if (object) items.sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    const lines = [{path, text:token}]
    items.forEach(({key,data}, i) => {
      data[0].text = indent + '  ' + (object ? JSON.stringify(key) + ': ' : '') + data[0].text
      if (i < items.length - 1) data.at(-1).text += ','
      lines.push(...data)
    })
    lines.push({path:-path, text:indent + end})
    return lines
  }
  return value(0,1)
}

function prepare(source, options, side, paths) {
  try {
    const text = checkText(source)
    const lines = options.json ? jsonLines(text,paths) : text ? text.split('\n') : []
    if (lines.length > MAX_LINES) throw new Error('超过 2,000 行，请截取需要的部分。')
    return lines
  } catch (err) { throw new Error(side + ' · ' + err.message) }
}

function highlight(a,b) {
  if (!a || !b) return [[a || ''],[b || '']]
  const aa = Array.from(a), bb = Array.from(b)
  const n = Math.min(aa.length,bb.length)
  let start = 0, tail = 0
  while (start < n && aa[start] === bb[start]) start++
  while (tail < n-start && aa.at(-1-tail) === bb.at(-1-tail)) tail++
  function parts(chars) {
    const end = chars.length - tail
    return [chars.slice(0,start).join(''),chars.slice(start,end).join(''),chars.slice(end).join('')]
  }
  return [parts(aa),parts(bb)]
}

export function compare(left, right, options = {}) {
  const paths = new Map([['root',1]])
  const first = prepare(left,options,'基准内容',paths)
  const second = prepare(right,options,'新内容',paths)
  const a = options.json ? first.map(row=>row.text) : first
  const b = options.json ? second.map(row=>row.text) : second
  const key = line => {
    const value = options.trim ? line.trim() : line
    return options.fold ? value.toLowerCase() : value
  }
  // Intern lines once to avoid repeatedly comparing long strings in the LCS.
  const values = new Map()
  function encode(line) {
    const k = key(line)
    if (!values.has(k)) values.set(k,values.size)
    return values.get(k)
  }
  // JSON pairs the same field or array index, even when a new field before
  // it changes the line number. Plain text pairs identical (normalized) lines.
  const x = options.json ? first.map(row=>row.path) : a.map(encode)
  const y = options.json ? second.map(row=>row.path) : b.map(encode)
  const width = b.length + 1
  const lengths = new Uint16Array((a.length + 1) * width)
  for (let i = a.length-1; i >= 0; i--) {
    for (let j = b.length-1; j >= 0; j--) {
      const pos = i*width+j
      lengths[pos] = x[i] === y[j] ? lengths[pos+width+1]+1 : Math.max(lengths[pos+width],lengths[pos+1])
    }
  }
  const rows = []
  const blocks = []
  const totals = {added:0, removed:0, changed:0}
  function push(l,r,kind) {
    if (kind !== 'same') {
      if (!rows.length || rows.at(-1).kind === 'same') blocks.push(rows.length)
      totals[kind]++
    }
    const block = kind === 'same' ? -1 : blocks.length-1
    const t = l === null ? null : a[l], u = r === null ? null : b[r]
    const [before,after] = kind === 'changed' ? highlight(t,u) : [[t ?? ''],[u ?? '']]
    rows.push({id:rows.length,left:l === null ? null : l+1,right:r === null ? null : r+1,before,after,kind,block})
  }
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (x[i] === y[j]) {
      // Commas added by formatting are not changes to the preceding field.
      const different = options.json && a[i].replace(/,$/,'') !== b[j].replace(/,$/,'')
      push(i++,j++,different ? 'changed' : 'same')
      continue
    }
    const from = i, to = j
    while (x[i] !== y[j]) {
      const pos = i*width+j
      if (j === b.length || (i < a.length && lengths[pos+width] >= lengths[pos+1])) i++
      else j++
    }
    if (options.json) {
      for (let l = from; l < i; l++) push(l,null,'removed')
      for (let r = to; r < j; r++) push(null,r,'added')
      continue
    }
    for (let n = 0; n < Math.max(i-from,j-to); n++) {
      const l = from+n < i ? from+n : null
      const r = to+n < j ? to+n : null
      const kind = l === null ? 'added' : r === null ? 'removed' : 'changed'
      push(l, r, kind)
    }
  }
  return {rows, blocks, totals}
}
