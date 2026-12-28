// npm and Playwright convenience entrypoint. The executable can run on its own.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const exe = fileURLToPath(
  new URL('../bin/termway' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url),
)
const child = spawn(exe, process.argv.slice(2), { stdio: 'inherit' })
for (const event of ['SIGINT', 'SIGTERM', 'disconnect']) process.once(event, () => child.kill('SIGTERM'))
child.once('error', () => {
  console.error('找不到可执行文件，请先在仓库根目录运行 npm run build。')
  process.exitCode = 1
})
child.once('exit', (code) => {
  process.exitCode = code ?? 0
})
