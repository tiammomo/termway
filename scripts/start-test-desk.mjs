import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Run the same embedded executable used by the offline distribution.
export async function start({ port = 0, suite = false } = {}) {
  const { name } = JSON.parse(readFileSync('package.json'))
  const exe = fileURLToPath(
    new URL('../bin/' + name + (process.platform === 'win32' ? '.exe' : ''), import.meta.url),
  )
  const child = spawn(exe, ['-port', String(port)], {
    env: { ...process.env, DESK_SUITE: suite ? '1' : '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const done = once(child, 'close').catch(() => {})
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    await done
  }
  let timeout
  try {
    const origin = await new Promise((resolve, reject) => {
      let buffer = ''
      child.once('error', reject)
      child.once('exit', () => reject(Error('服务在启动时退出')))
      timeout = setTimeout(() => reject(Error('本机启动超时')), 10000)
      child.stdout.on('data', (bytes) => {
        buffer += bytes.toString()
        const match = buffer.match(/http:\/\/127\.0\.0\.1:\d+(?=\s)/)
        if (match) resolve(match[0])
      })
    })
    return { origin, close }
  } catch (error) {
    await close()
    throw error
  } finally {
    clearTimeout(timeout)
  }
}
