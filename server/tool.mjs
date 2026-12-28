import { createHash } from 'node:crypto'
import { fileService } from './ssh-files.mjs'
import { isIP } from 'node:net'
import ssh2 from 'ssh2'
import { WebSocketServer, WebSocket } from 'ws'

const errors = {
  ENOTFOUND: '无法解析主机地址，请检查域名。',
  ECONNREFUSED: '主机拒绝连接，请检查 SSH 端口和服务状态。',
  ENETUNREACH: '当前网络无法到达主机。',
  EHOSTUNREACH: '当前网络无法到达主机。',
  ETIMEDOUT: '连接超时，请检查主机地址和端口。',
  ECONNRESET: '远程主机中断了连接。',
}

function describe(error) {
  if (error.level === 'client-authentication') return '认证失败，请检查用户名、凭据和服务器认证策略。'
  if (error.level === 'client-timeout') return 'SSH 握手超时，请重试。'
  if (error.level === 'client-ssh') return 'SSH 握手失败，请检查服务协议。'
  return errors[error.code] || 'SSH 连接失败，请检查主机信息和网络。'
}

function validSize({ cols, rows }) {
  return Number.isInteger(cols) && cols > 0 && cols <= 1000 &&
         Number.isInteger(rows) && rows > 0 && rows <= 500
}

function validHost(host) {
  if (typeof host !== 'string' || !host || host.length > 253) return false
  return isIP(host) || host.split('.').every(part => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(part))
}

function validProfile({ host, port, username, fingerprint }) {
  return validHost(host) && Number.isInteger(port) && port > 0 && port <= 65535 &&
    typeof username === 'string' && /^[^\s\x00-\x1f\x7f]{1,128}$/.test(username) &&
    (fingerprint === undefined || (typeof fingerprint === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)))
}

// ssh2 calls hostVerifier before offering authentication. Each tab owns one
// socket and one SSH client. No agent forwarding, host shell, or shared login.
export function attachSession(ws) {
  let phase = 'idle'
  let client, channel, files, verify, size, pinned, shellDeadline
  // SSH keepalives cover the remote leg. A browser that vanishes without
  // sending a close frame must not leave its remote PTY running indefinitely.
  let alive = true
  ws.on('pong', () => { alive = true })
  const heartbeat = setInterval(() => {
    if (!alive || ws.readyState !== WebSocket.OPEN) {
      ws.terminate()
      return finish()
    }
    alive = false
    ws.ping()
  }, 20_000).unref()
  const startup = setTimeout(() => finish('等待连接信息超时。'), 10_000)
  const send = payload => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload))
  }

  function finish(message) {
    if (phase === 'closed') return
    phase = 'closed'
    clearTimeout(startup)
    clearTimeout(shellDeadline)
    clearInterval(heartbeat)
    send(message ? { type: 'error', message } : { type: 'closed' })
    if (ws.readyState === WebSocket.OPEN) ws.close()
    files?.stop()
    files = null
    client?.destroy()
    verify = channel = client = null
  }

  function output(chunk) {
    if (ws.readyState !== WebSocket.OPEN) return
    if (ws.bufferedAmount > 4 * 1024 * 1024) return finish('终端输出过快，已断开连接。')
    // Binary frames preserve UTF-8 characters split over multiple reads.
    ws.send(chunk, { binary: true })
  }

  function start(m) {
    if (!validProfile(m) || !validSize(m)) return finish('请检查主机、端口、用户名与终端尺寸。')
    clearTimeout(startup)
    phase = 'connecting'
    size = { cols: m.cols, rows: m.rows }
    pinned = m.fingerprint
    const config = {
      host: m.host, port: m.port, username: m.username,
      readyTimeout: 60_000, keepaliveInterval: 15_000, keepaliveCountMax: 3,
      hostVerifier(key, accept) {
        const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64')
          .replace(/=$/, '')
        if (phase === 'closed') return accept(false)
        if (!pinned) {
          phase = 'verify'
          verify = { fingerprint, accept }
          send({ type: 'verify', fingerprint })
          return
        }
        if (pinned !== fingerprint) {
          finish('主机密钥已更改，已拒绝认证。请联系管理员核对指纹。新指纹为 ' + fingerprint)
          return accept(false)
        }
        accept(true)
      },
    }
    if (m.auth === 'password' && typeof m.password === 'string' && m.password && m.password.length <= 4096) {
      config.password = m.password
    } else if (m.auth === 'key' && typeof m.privateKey === 'string' && m.privateKey && m.privateKey.length <= 65536) {
      config.privateKey = m.privateKey
      if (m.passphrase !== undefined && (typeof m.passphrase !== 'string' || m.passphrase.length > 4096)) {
        return finish('私钥口令格式错误。')
      }
      if (m.passphrase) config.passphrase = m.passphrase
    } else return finish('请提供有效的密码或私钥。')

    client = new ssh2.Client()
    client.on('error', error => finish(describe(error)))
    client.once('close', () => finish())
    client.once('ready', () => {
      if (phase === 'closed') return
      // readyTimeout ends at authentication, before the shell is allocated.
      shellDeadline = setTimeout(() => finish('远程终端未响应，请重新连接。'), 15_000)
      client.shell({ term: 'xterm-256color', ...size }, (error, stream) => {
        clearTimeout(shellDeadline)
        if (phase === 'closed') return
        if (error) return finish('服务器拒绝了交互式终端请求。')
        phase = 'ready'
        files = fileService(client, send)
        channel = stream
        stream.once('close', () => finish())
        stream.on('error', () => finish('远程终端异常关闭。'))
        stream.on('data', output)
        stream.stderr.on('data', output)
        stream.stderr.on('error', () => finish('远程终端异常关闭。'))
        send({ type: 'ready' })
        stream.setWindow(size.rows, size.cols, 0, 0)
      })
    })
    try {
      client.connect(config)
    } catch {
      finish('无法开始连接，请检查私钥格式及口令。')
    }
  }

  ws.on('error', () => finish())
  ws.once('close', () => finish())
  ws.on('message', (data, binary) => {
    if (phase === 'closed') return
    try {
      if (binary) throw new Error()
      const m = JSON.parse(data)
      if (m.type === 'disconnect') return finish()
      if (m.type === 'connect' && phase === 'idle') return start(m)
      if (m.type === 'trust' && phase === 'verify') {
        if (m.fingerprint !== verify.fingerprint) return finish('指纹核对失败。')
        phase = 'connecting'
        pinned = verify.fingerprint
        const { accept } = verify
        verify = null
        return accept(true)
      }
      if (phase !== 'idle' && m.type === 'resize' && validSize(m)) {
        size = { cols: m.cols, rows: m.rows }
        channel?.setWindow(m.rows, m.cols, 0, 0)
        return
      }
      if (m.type === 'files' && phase === 'ready') {
        // Give normal slow readers a retryable response instead of silently
        // dropping the request. Cancellation always reaches the active task.
        if (ws.bufferedAmount > 4 * 1024 * 1024 && m.action !== 'cancel') return
        return files.request(m, ws.bufferedAmount > 1024 * 1024)
      }
      if (m.type === 'input' && phase === 'ready' && typeof m.data === 'string') {
        if (!channel?.writable) return finish('远程终端已关闭。')
        if (channel.writableLength > 1024 * 1024) return finish('终端输入队列已满，已断开连接。')
        channel.write(m.data, m.binary ? 'latin1' : 'utf8')
        return
      }
      finish('终端指令无效，连接已关闭。')
    } catch {
      finish('无法处理终端消息。')
    }
  })
}

const sockets = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024, perMessageDeflate: false })

export function upgrade({ path, req, socket, head }) {
  if (path !== '/api/ssh') return socket.destroy()
  sockets.handleUpgrade(req, socket, head, attachSession)
}

export function dispose() {
  for (const ws of sockets.clients) ws.terminate()
}
