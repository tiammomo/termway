// Local, bounded, typed data. Keys are Map entries, including "__proto__".
// Decimal tokens stay in source form through filtering, sorting and export.
export const maxBytes = 1024 * 1024
const maxRows=5000, maxColumns=128, maxCells=100000
const bytes=new TextEncoder()
export const formats=[
  ['auto','自动识别'],['json','JSON'],['ndjson','JSON Lines'],['csv','CSV'],['tsv','TSV'],['lines','逐行文本'],
]
export function checked(text) {
  if (typeof text!=='string' || text.includes('\0')) throw new Error('请选择可读文本。')
  if (text.length>maxBytes || bytes.encode(text).length>maxBytes) throw new Error('内容超过 1 MiB，请缩小范围。')
  return text.replace(/^\uFEFF/,'')
}
export async function readFile(file) {
  if (!file || file.size>maxBytes) throw new Error('每个文件最多 1 MiB。')
  let text
  try { text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()) }
  catch { throw new Error('文件无法读取，请选择 UTF-8 文本。') }
  return checked(text)
}

class Decimal { constructor(text) {this.text=text} }
function parseJSON(text,line='') {
  // Validate the grammar first. JSON.parse alone drops duplicate fields and
  // loses precision on runtimes without reviver context.
  try { JSON.parse(text) } catch { throw new Error(line+'JSON 格式不正确，请检查引号、括号和逗号。') }
  const tokens=text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+/g)
  let pos=0, count=0
  function read(depth) {
    if (depth>64 || ++count>120000) throw new Error(line+'JSON 超过 64 层或 120,000 个值。')
    const t=tokens[pos++]
    if (t==='{' || t==='[') {
      const object=t==='{'
      const out=object?new Map():[]
      if (tokens[pos]===(object?'}':']')) {pos++;return out}
      do {
        if (object) {
          const key=JSON.parse(tokens[pos])
          pos+=2
          if (out.has(key)) throw new Error(line+'JSON 含重名字段，请先消除重复键。')
          out.set(key,read(depth+1))
        } else out.push(read(depth+1))
      } while (tokens[pos++]===',')
      return out
    }
    return /^[-\d]/.test(t)?new Decimal(t):JSON.parse(t)
  }
  return read(0)
}

export function render(value) {
  if (value instanceof Decimal) return value.text
  if (value instanceof Map) return '{'+Array.from(value,([k,v])=>JSON.stringify(k)+':'+render(v)).join(',')+'}'
  if (Array.isArray(value)) return '['+value.map(render).join(',')+']'
  return JSON.stringify(value)
}
export const cellText = v => v===undefined?'':typeof v==='string'?v:render(v)
export function kind(v) {
  if (v===undefined) return 'missing'
  if (v===null) return 'null'
  if (v instanceof Decimal) return 'number'
  if (v instanceof Map) return 'object'
  if (Array.isArray(v)) return 'array'
  return typeof v
}

function parseDelimited(text,separator) {
  const records=[]
  let row=[], field='', quotes=false, closed=false
  function nextField() {
    row.push(field)
    if (row.length>maxColumns) throw new Error('每张表最多 128 列。')
    field=''
    closed=false
  }
  function nextRow() {
    nextField()
    if (records.length && row.length!==records[0].length) throw new Error('第 '+(records.length+1)+' 条记录列数与表头不一致。')
    if (records.length>maxRows || records.length*row.length>maxCells) throw new Error('最多 5,000 行、100,000 个单元格。')
    records.push(row)
    row=[]
  }
  for (let i=0;i<text.length;i++) {
    const c=text[i]
    if (quotes) {
      if (c!=='"') field+=c
      else if (text[i+1]==='"') {field+='"';i++}
      else {quotes=false;closed=true}
    } else if (c===separator) nextField()
    else if (c==='\n' || c==='\r') {
      nextRow()
      if (c==='\r' && text[i+1]==='\n') i++
    } else if (closed || (c==='"' && field)) {
      throw new Error('第 '+(records.length+1)+' 条记录的引号不匹配。')
    } else if (c==='"') quotes=true
    else field+=c
  }
  if (quotes) throw new Error('文件末尾有未闭合的引号。')
  if (row.length || closed || field) nextRow()
  return {columns:records.shift(),rows:records}
}

export const escapePart = part => String(part).replaceAll('~','~0').replaceAll('/','~1')
function resolve(root,pointer) {
  if (!pointer) return root
  if (pointer.length>2048 || !pointer.startsWith('/') || /~(?![01])/.test(pointer)) throw new Error('请填写从 / 开始的 JSON Pointer，留空查看根节点。')
  let value=root
  for (const token of pointer.slice(1).split('/')) {
    const key=token.replaceAll('~1','/').replaceAll('~0','~')
    if (value instanceof Map && value.has(key)) value=value.get(key)
    else if (Array.isArray(value) && /^(0|[1-9]\d*)$/.test(key) && Number(key)<value.length) value=value[Number(key)]
    else throw new Error('没有找到该路径，请检查字段名或数组下标。')
  }
  return value
}
function suggested(root) {
  if (!(root instanceof Map)) return ''
  const q=[[root,'']]
  for (let i=0;i<q.length;i++) {
    const [item,path]=q[i]
    for (const [key,value] of item) {
      if (!(value instanceof Map || Array.isArray(value)) || key.length>512) continue
      const next=path+'/'+escapePart(key)
      if (next.length>2048) continue
      if (Array.isArray(value) && value.length && value[0] instanceof Map) return next
      if (value instanceof Map && q.length<128) q.push([value,next])
    }
  }
  return ''
}
function grid(columns,rows,path='',shape='matrix') {
  if (columns.length>maxColumns) throw new Error('每张表最多 128 列，请选择更具体的数据路径。')
  if (rows.length>maxRows || rows.length*columns.length>maxCells) throw new Error('最多 5,000 行、100,000 个单元格。')
  const labels=columns.map((k,i)=>!k?'第 '+(i+1)+' 列':columns.indexOf(k)===columns.lastIndexOf(k)?k:k+' ('+(i+1)+')')
  return {columns,labels,rows,path,shape}
}
export function table(doc,path=doc.path) {
  if (doc.grid) return doc.grid
  const value=resolve(doc.root,path)
  if (value instanceof Map) {
    const columns=value.get('columns'), rows=value.get('rows')
    if (Array.isArray(columns) && columns.length && columns.every(c=>typeof c==='string') &&
        Array.isArray(rows) && rows.every(r=>Array.isArray(r) && r.length===columns.length)) {
      return grid(columns,rows,path,'desk')
    }
    return grid(['字段','值'],Array.from(value),path,'fields')
  }
  if (!Array.isArray(value)) return grid(['值'],[[value]],path,'scalar')
  if (value.length>maxRows) throw new Error('最多 5,000 行，请缩小数据范围。')
  if (value.length && value.every(v=>v instanceof Map)) {
    const names=new Set()
    for (const m of value) for (const key of m.keys()) names.add(key)
    if (names.size) {
      const t=grid([...names],value,path,'objects')
      t.rows=value.map(m=>t.columns.map(key=>m.get(key)))
      return t
    }
  }
  return grid(['值'],value.map(v=>[v]),path,'values')
}
export function parseSource(raw,format='auto') {
  const text=checked(raw)
  if (!text.trim()) throw new Error('请先输入数据。')
  const lines=text.split(/\r\n?|\n/)
  if (!lines.at(-1)) lines.pop()
  if (format==='auto') {
    const first=text.trimStart()
    if (/^[\[{]/.test(first)) {
      format='json'
      try { JSON.parse(text) }
      catch {
        if (lines.filter(s=>s.trim()).length>1 && lines.every(s=>!s.trim() || /^\s*[[{]/.test(s))) format='ndjson'
      }
    } else {
      format=lines[0].includes('\t')?'tsv':lines[0].includes(',')?'csv':'lines'
      if (lines.length===1 && /^["0-9tfn-]/.test(first)) {
        try { JSON.parse(first); format='json' } catch { /* A plain record, not a scalar. */ }
      }
    }
  }
  if (format==='json') {
    const root=parseJSON(text)
    return {format,root,path:suggested(root)}
  }
  if (format==='ndjson') {
    const values=[]
    lines.forEach((s,i)=>{
      if (!s.trim()) return
      if (values.length>=maxRows) throw new Error('最多 5,000 行，请缩小数据范围。')
      values.push(parseJSON(s,'第 '+(i+1)+' 行 · '))
    })
    return {format,root:values,path:''}
  }
  if (format==='lines') {
    if (lines.length>maxRows) throw new Error('最多 5,000 行，请缩小数据范围。')
    return {format,grid:grid(['文本'],lines.map(x=>[x]))}
  }
  if (format!=='csv' && format!=='tsv') throw new Error('不支持的格式。')
  const {columns,rows}=parseDelimited(text,format==='csv'?',':'\t')
  return {format,grid:grid(columns,rows)}
}

// A clicked cell in a matrix points into the original document, even after
// moving rows, hiding columns, or opening a nested array.
export function cellPath(t,row,col) {
  switch(t.shape) {
    case 'objects':return t.path+'/'+row+'/'+escapePart(t.columns[col])
    case 'fields':return t.path+'/'+escapePart(t.rows[row][0])
    case 'desk':return t.path+'/rows/'+row+'/'+col
    case 'values':return t.path+'/'+row
    case 'scalar':return t.path
    default:return null
  }
}
const collator=new Intl.Collator('zh-CN',{numeric:true})
// Compare signs, decimal magnitude and significant digits. This avoids
// throwing away cents or rounding large ids when sorting a numeric column.
function magnitude(text) {
  if (text.length>512) return
  const m=/^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?\d{1,8}))?$/.exec(text)
  if (!m) return
  const all=m[2]+(m[3]||'')
  const start=all.search(/[1-9]/)
  if (start===-1) return {sign:0,scale:0,digits:''}
  return { sign:m[1]?-1:1, scale:m[2].length-start+Number(m[4]||0), digits:all.slice(start).replace(/0+$/,'') }
}
function byNumber(a,b) {
  if (a.sign!==b.sign) return a.sign-b.sign
  return a.sign*(a.scale-b.scale || (a.digits===b.digits?0:a.digits<b.digits?-1:1))
}
export function matches(t,cols,query,sort=-1,desc=false) {
  const filter=query.trim().toLowerCase()
  const rows=t.rows.map((_,i)=>i).filter(i=>!filter || cols.some(c=>cellText(t.rows[i][c]).toLowerCase().includes(filter)))
  if (!cols.includes(sort)) return rows
  const keys=new Map(rows.map(i=>[i,cellText(t.rows[i][sort])]))
  const numbers=new Map()
  const numeric=rows.every(i=>{
    if (t.rows[i][sort]==null) return true
    const n=magnitude(keys.get(i))
    if (!n) return false
    numbers.set(i,n)
    return true
  })
  rows.sort((a,b)=>{
    const x=t.rows[a][sort],y=t.rows[b][sort]
    if (x==null || y==null) return Number(x==null)-Number(y==null)
    const cmp=numeric?byNumber(numbers.get(a),numbers.get(b)):collator.compare(keys.get(a),keys.get(b))
    return desc?-cmp:cmp
  })
  return rows
}
function csvField(value) {
  let text=value==null?'':cellText(value)
  if (typeof value==='string' && (/^[\t\r\n]/.test(text) || /^\s*[=+@\-＝＋＠－]/.test(text))) text="'"+text
  return '"'+text.replaceAll('"','""')+'"'
}
export function convert(t,cols,rows,format) {
  const fields=cols.map(i=>t.columns[i])
  const values=rows.map(i=>cols.map(c=>t.rows[i][c]))
  if (format==='csv') return '\uFEFF'+[fields,...values].map(r=>r.map(csvField).join(',')).join('\r\n')
  if (format!=='json') throw new Error('不支持的导出格式。')
  // A positional envelope is lossless for blank or repeated column names.
  if (t.shape==='desk' || (t.shape==='matrix' && (fields.some(k=>!k) || new Set(fields).size!==fields.length))) {
    return '{"columns":'+render(fields)+',"rows":['+values.map(render).join(',')+']}'
  }
  const names=fields.map(k=>JSON.stringify(k))
  let total=0
  const out=[]
  for (const row of values) {
    const pairs=[]
    row.forEach((v,i)=>{
      if (v===undefined) return
      const rendered=render(v)
      total+=names[i].length+rendered.length+3
      if (total>4*maxBytes) throw new Error('导出内容过大，请减少列或缩小范围。')
      pairs.push(names[i]+':'+rendered)
    })
    out.push('{'+pairs.join(',')+'}')
  }
  return '[\n'+out.join(',\n')+'\n]'
}
