// Web Crypto is available on loopback. Never persist the unlock phrase or a
// decrypted copy. Each entry has an independent salt, nonce and authenticated label.
const encoder = new TextEncoder()
const prefix = 'modesk.connection.v1.'
const encode = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
const aad = ({ id, kind, name, env }) => encoder.encode(JSON.stringify([prefix, id, kind, name, env]))
export const environments = ['开发', '测试', '预发布', '生产']
export function profileKey(id) {
  return prefix + id
}

function metadata(p) {
  return (
    typeof p?.name === 'string' &&
    p.name.trim() &&
    p.name.length <= 48 &&
    environments.includes(p.env) &&
    /^[a-z]{2,16}$/.test(p.kind) &&
    /^[a-f0-9-]{36}$/.test(p.id)
  )
}

async function derive(phrase, salt) {
  if (typeof phrase !== 'string' || phrase.trim().length < 12 || phrase.length > 256)
    throw Error('解锁口令至少 12 个字符。')
  const base = await crypto.subtle.importKey('raw', encoder.encode(phrase), 'PBKDF2', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}
export async function sealProfile(kind, name, env, value, phrase) {
  const info = { id: crypto.randomUUID(), kind, name: name.trim(), env, at: Date.now() }
  if (!metadata(info)) throw Error('请输入 1 至 48 个字符的配置名。')
  const clear = encoder.encode(JSON.stringify(value))
  if (clear.length > 32768) throw Error('连接信息不能超过 32 KiB。')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(info) },
    await derive(phrase, salt),
    clear,
  )
  return { ...info, salt: encode(salt), iv: encode(iv), data: encode(data) }
}
export async function unlockProfile(profile, kind, phrase) {
  if (!metadata(profile) || profile.kind !== kind || profile.data?.length > 45000)
    throw Error('连接配置无效。')
  const key = await derive(phrase, decode(profile.salt))
  const bytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(profile.iv), additionalData: aad(profile) },
    key,
    decode(profile.data),
  )
  const data = JSON.parse(new TextDecoder().decode(bytes))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
  return data
}
export function listProfiles(storage, kind) {
  const entries = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (!key?.startsWith(prefix)) continue
    const text = storage.getItem(key)
    if (!text || text.length > 50000) continue
    try {
      const p = JSON.parse(text)
      if (
        metadata(p) &&
        key === profileKey(p.id) &&
        p.kind === kind &&
        p.salt?.length === 24 &&
        p.iv?.length === 16 &&
        typeof p.data === 'string'
      )
        entries.push(p)
    } catch {
      /* An invalid record must not prevent opening other entries. */
    }
  }
  return entries.sort((a, b) => b.at - a.at)
}
