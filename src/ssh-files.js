// Protocol limits are shared by the gateway and the offline file browser.
export const previewLimit = 64 * 1024
export const transferLimit = 1024 ** 3
export const transferTimeout = 2 * 60 * 60 * 1000
export const confirmationTimeout = 120000
export const downloadLimit = 2 * 1024 * 1024
export const entryLimit = 500
export const timeout = 20000

// Neither misleading bidirectional controls nor lossy (invalid UTF-8) names
// can be safely round-tripped from a directory entry to an SFTP path.
export function validName(name) {
  return typeof name === 'string' && name && name !== '.' && name !== '..' &&
    name.isWellFormed() && !/[\/\\\x00-\x1f\x7f-\x9f\p{Bidi_Control}\ufffd]/u.test(name)
}
export function validPath(path) {
  return path === '/' || (typeof path === 'string' && path.startsWith('/') &&
    path.length <= 4096 && path.slice(1).split('/').every(validName))
}
export function joinPath(path, name) {
  return (path === '/' ? '' : path) + '/' + name
}
export function formatBytes(n) {
  if (n == null) return '—'
  if (n < 1024) return n + ' B'
  const unit = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)))
  return Number((n / 1024 ** unit).toFixed(1)) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]
}
export function previewText(bytes, truncated) {
  try {
    // A truncated UTF-8 sequence at the edge of a prefix isn't a decoding error.
    // Keep a leading BOM so prefix and tail encode to the same byte offsets.
    const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: truncated })
    if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(decoded)) {
      return decoded.replace(/\p{Bidi_Control}/gu, '�')
    }
  } catch { /* Non-UTF-8 content remains available as a byte-for-byte download. */ }
  return null
}

export function transferProgress(offset, size, start) {
  const elapsed = (performance.now() - start) / 1000
  const rate = elapsed >= 0.5 && offset ? ' · ' + formatBytes(Math.round(offset / elapsed)) + '/s' : ''
  return formatBytes(offset) + ' / ' + formatBytes(size) + rate
}
