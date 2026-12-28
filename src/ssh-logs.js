import { previewLimit } from './ssh-files.js'

export const tailLimit = previewLimit
export const tailInterval = 1000
export const lineLimit = 500
const encoder = new TextEncoder()

// byte positions are zero-based, end-exclusive. When a 64 KiB window starts
// inside a UTF-8 character, drop just its continuation bytes. A pending
// trailing character is left for the next sample, not shown as a replacement.
export function tailSnapshot(bytes, size) {
  if (!Number.isSafeInteger(size) || size < 0 || bytes.length !== Math.min(size, tailLimit)) return null
  const base = size - bytes.length
  let skip = 0
  if (base) {
    while (skip < 3 && (bytes[skip] & 0xc0) === 0x80) skip++
  }
  try {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(skip), { stream: true })
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(raw)) return null
    const start = base + skip
    return {
      size, start, end: start + encoder.encode(raw).length,
      text: raw.replace(/\p{Bidi_Control}/gu, '�'),
    }
  } catch { return null }
}

// SFTP v3 offers no stable inode ID. Compare the overlapping byte range and
// distinguish probable replacement from a file that simply grew too fast.
export function tailChange(last, next) {
  if (!last || !last.size) return ''
  if (next.size < last.size) return '文件变小，可能发生了截断或轮转。'
  if (next.start >= last.end && next.start) return '两次读取没有重叠，可能遗漏了中间的日志。'
  const overlap = last.end - next.start
  if (overlap <= 0) return ''
  const before = encoder.encode(last.text)
  const after = encoder.encode(next.text)
  if (before.length !== last.end - last.start || after.length !== next.end - next.start)
    return '日志包含替换字符，无法确认片段是否连续。'
  for (let i = 0; i < overlap; i++) {
    if (before[before.length - overlap + i] !== after[i]) return '重叠内容已变化，可能发生了轮转或改写。'
  }
  return ''
}

const levels = { debug: 'debug', trace: 'debug', info: 'info', notice: 'info', ok: 'info',
  warning: 'warn', warn: 'warn', error: 'error', err: 'error', fatal: 'error', critical: 'error', panic: 'error' }
function classify(text) {
  const level = /\b(debug|trace|info|notice|ok|warn(?:ing)?|err(?:or)?|fatal|critical|panic)\b/i.exec(text.slice(0, 256))
  if (level) return { level: levels[level[0].toLowerCase()], index: level.index, width: level[0].length }
  const http = /\b([2453]\d\d)\s+\d+(?:\.\d+)?ms\b/i.exec(text)
  if (!http) return { level: 'other' }
  return { level: http[1][0] === '5' ? 'error' : http[1][0] === '4' ? 'warn' : 'info', index: http.index, width: 3 }
}

export function logLines(text, tail = false) {
  const raw = text.split(/\r\n|\n|\r/)
  if (raw.at(-1) === '') raw.pop()
  const from = tail ? Math.max(0, raw.length - lineLimit) : 0
  const counts = { all: 0, info: 0, warn: 0, error: 0, debug: 0, other: 0 }
  const rows = raw.slice(from, from + lineLimit).map((text, i) => {
    const info = classify(text)
    counts[info.level]++
    counts.all++
    return { number: from + i + 1, text, ...info }
  })
  return { rows, counts, total: raw.length }
}

// Highlight literal input only, never parse a user's pattern or render raw
// HTML. Bound node count for long repeated strings and tiny search terms.
export function logMatches(rows, query, level) {
  const pattern = query ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu') : null
  const result = []
  // Reserve one highlight per possible matching row, including rows after
  // a long repeated line. Extra occurrences share the remaining allowance.
  let extra = 1200 - rows.length
  for (const row of rows) {
    if (level !== 'all' && level !== row.level) continue
    const parts = []
    let offset = 0
    function segment(end) {
      if (offset >= end) return
      const at = row.index
      if (at != null && offset < at + row.width && end > at) {
        if (offset < at) parts.push({ text: row.text.slice(offset, at) })
        const stop = Math.min(end, at + row.width)
        parts.push({ text: row.text.slice(Math.max(offset, at), stop), tone: row.level })
        offset = stop
      }
      if (offset < end) parts.push({ text: row.text.slice(offset, end) })
      offset = end
    }
    if (pattern) {
      pattern.lastIndex = 0
      let hit = pattern.exec(row.text)
      if (!hit) continue
      do {
        segment(hit.index)
        parts.push({ text: hit[0], mark: true })
        offset = pattern.lastIndex
        if (extra <= 0) break
        hit = pattern.exec(row.text)
        if (hit) extra--
      } while (hit)
    }
    segment(row.text.length)
    result.push({ ...row, parts })
  }
  return result
}

// Expand the union of match windows without ever changing match counts,
// keyboard indices or the set of lines eligible for copying.
export function logContext(rows, matches, radius) {
  if (!matches.length) return []
  const distance = [1, 2, 5].includes(radius) ? radius : 0
  if (!distance) return matches.map((row, matchIndex) => ({ ...row, matchIndex, skipped: 0 }))
  const hits = new Map(matches.map((row, index) => [row.number, { ...row, matchIndex: index }]))
  const result = []
  const first = rows[0].number
  let next = 0
  for (const hit of matches) {
    const center = hit.number - first
    const start = Math.max(next, center - distance)
    const end = Math.min(rows.length, center + distance + 1)
    for (let i = start; i < end; i++) {
      const row = rows[i]
      const line = hits.get(row.number) ?? { ...row, matchIndex: -1, parts: [{ text: row.text }] }
      const skipped = result.length && i === start && distance ? start - next : 0
      result.push({ ...line, skipped })
    }
    next = end
  }
  return result
}

// Only append-only growth from the same origin preserves line identities.
// Do not move a mark onto a reused fragment number after rotation or a
// sliding tail window, or onto a line that was only partially written.
export function retainBookmarks(bookmarks, previous, next) {
  if (!bookmarks.size || previous.truncated || (previous.start ?? 0) !== next.start ||
      !next.text.startsWith(previous.text)) return new Set()
  const rows = logLines(next.text, true).rows
  const prior = logLines(previous.text, previous.start != null).rows
  const original = new Map(prior.map(row => [row.number, row.text]))
  return new Set(rows.filter(row => bookmarks.has(row.number) && original.get(row.number) === row.text)
    .map(row => row.number))
}
