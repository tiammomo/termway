import { transferLimit, validName } from './ssh-files.js'

export const memoryLimit = 32 * 1024 * 1024
export const directThreshold = 8 * 1024 * 1024
export const canSaveDirectly = () => window.self === window.top && typeof window.showSaveFilePicker === 'function'
export const downloadCapacity = () => canSaveDirectly() ? transferLimit : memoryLimit

function decode(text) {
  if (typeof text !== 'string' || text.length > 350000) throw Error()
  // Modern Chromium can decode directly into a byte array. Keep linear
  // conversion for older engines without creating a second array of chars.
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text)
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function saveParts(name, parts) {
  const url = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = name.replace(/[<>:"/\\|?*]/g, '_')
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

// One sink belongs to exactly one file request. File handles never enter
// reactive state, metadata, saved profiles or transfer messages.
export function downloadSink(name, size) {
  if (!validName(name) || !Number.isSafeInteger(size) || size < 0 || size > downloadCapacity()) throw Error()
  const direct = size > directThreshold && canSaveDirectly()
  let writer, closed = false, writing = false, offset = 0
  const parts = []
  return {
    direct,
    async prepare() {
      if (!direct) return
      const handle = await window.showSaveFilePicker({ suggestedName: name.replace(/[<>:"/\\|?*]/g, '_') })
      if (closed) return
      if ((await handle.getFile()).size !== 0) throw Error('nonempty')
      if (closed) return
      const stream = await handle.createWritable({ mode: 'exclusive' })
      if (closed) await stream.abort()
      else writer = stream
    },
    async append(frame) {
      if (closed || writing || frame.size !== size || offset !== frame.offset || (direct && !writer)) throw Error()
      const bytes = decode(frame.data)
      if (!bytes.length || bytes.length > 262144 || offset + bytes.length > size) throw Error()
      writing = true
      if (writer) await writer.write(bytes)
      else parts.push(bytes)
      writing = false
      if (closed) throw Error()
      offset += bytes.length
      return offset
    },
    async commit(frame) {
      if (closed || writing || frame.phase !== 'complete' || frame.size !== size || offset !== size) throw Error()
      closed = true
      if (writer) await writer.close()
      else saveParts(name, parts)
      parts.length = 0
    },
    abort() {
      if (closed) return
      closed = true
      parts.length = 0
      if (writer) void writer.abort().catch(() => {})
    },
  }
}
