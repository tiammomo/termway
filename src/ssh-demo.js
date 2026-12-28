import { accessLog, demoFiles } from './ssh-demo-files.js'
export { accessLog }

// A small, entirely local command interpreter. Never dispatch demo input to a
// shell, WebSocket, or other operating-system interface.
export const demos = ['web-01', 'api-01', 'db-01'].map((name, index) => ({
  id: name, name, host: '192.0.2.' + (11 + index), group: '演示环境', username: 'demo', demo: true,
}))

const esc = code => '\x1b[' + code + 'm'
const paint = (code, text) => esc(code) + text + esc(0)
const dim = text => paint(90, text)
const blue = text => paint('1;94', text)
const green = text => paint('1;92', text)
// Background-color cells retain exact alignment with CJK font fallbacks.
const facets = { c: '48;2;105;219;248', b: '48;2;88;150;252', p: '48;2;126;108;235' }
const cube = [
  '      cccccc      ',
  '   cccccccccccc   ',
  'bbbccccccccccccppp',
  'bbbbbbccccccpppppp',
  'bbbbbbbbbppppppppp',
  'bbbbbbbbbppppppppp',
  '   bbbbbbpppppp   ',
  '      bbbppp      ',
].map(row => row.replace(/c+|b+|p+/g, cells => paint(facets[cells[0]], ' '.repeat(cells.length))))

// No input text leaves the interpreter.
export function demoShell(term, profile, exit) {
  const { name, username, host } = profile
  const user = green(username + '@' + name)
  let path = '~', input = '', historyAt = 0
  const history = []
  const out = line => term.writeln(line)
  const prompt = () => term.write(user + dim(':') + blue(path) + ' $ ')
  const absolutePath = () => path.replace('~', '/home/' + username)
  const clock = () => new Date().toTimeString().slice(0, 8)
  const info = () => {
    const lines = [
      green(username) + dim('@') + green(name),
      dim('─'.repeat(name.length + username.length + 1)),
      paint(96, 'OS      ') + 'Ubuntu 24.04 LTS x86_64',
      paint(96, 'Kernel  ') + '6.8.0-generic',
      paint(96, 'Uptime  ') + '12 days, 6 hours',
      paint(96, 'IPv4    ') + host,
      paint(96, 'Memory  ') + '2.41 GiB / 8.00 GiB ' + dim('(30%)'),
      [41, 43, 42, 46, 44, 45, 47, 100].map(code => paint(code, '  ')).join(''),
    ]
    lines.forEach((line, i) => out((term.cols >= 60 ? '  ' + cube[i] + '      ' : '') + line))
  }
  const list = (long, hidden = false) => {
    const rows = demoFiles({ action: 'list', path: absolutePath() }).entries
      .filter(row => hidden || !row.name.startsWith('.'))
    if (long) out(dim('total ' + rows.length * 4))
    const names = rows.map(({ name: file, size, kind }, i) => {
      const folder = kind === 'dir'
      const prefix = paint(folder ? 94 : 37, folder ? 'drwxr-xr-x' : '-rw-r--r--') +
        ' ' + dim(folder ? '2' : '1') + ' demo demo  ' + paint(93, folder ? '4096' : String(size).padStart(4)) +
        ' ' + dim('Dec  8 09:' + (21 - i)) + ' '
      return (long ? prefix : '') + (folder ? blue(file + '/') : file)
    })
    if (names.length) out(names.join(long ? '\r\n' : '  '))
  }
  function showAccessLog() {
    for (const { route, status, ms } of accessLog) {
      out(paint(96, 'GET ') + paint(status === 404 ? 93 : 92, route + ' ' + status + ' ' + ms + 'ms'))
    }
  }
  const commands = {
    help() {
      out('本地模拟会话，输入不会发往服务器。支持以下命令')
      out(paint(96, Object.keys(commands).join('  ')))
    },
    fastfetch: info,
    hostname: () => out(name),
    whoami: () => out(username),
    pwd() {
      out(absolutePath())
    },
    date: () => out(new Date().toString()),
    uptime: () => out(clock() + ' up 12 days, 6:00, 1 user, load average: 0.08, 0.10, 0.06'),
    ls: args => list(args.some(arg => /^-.*l/.test(arg)), args.some(arg => /^-.*a/.test(arg))),
    cat([file]) {
      if (file === 'access.log' && path === '~/logs') {
        showAccessLog()
        return
      }
      if (file === 'logs/access.log' && path === '~') return showAccessLog()
      const { text } = demoFiles({ action: 'preview', path: absolutePath() + '/' + file })
      if (text != null) return text.trimEnd().split('\n').forEach(out)
      out('cat: file unavailable')
    },
    cd([dir = '~']) {
      const clean = dir.replace(/\/$/, '').replace(/^\/home\/demo(?=\/|$)/, '~')
      const target = clean === '..' ? path.slice(0, path.lastIndexOf('/')) || '~'
        : clean === '~' || clean.startsWith('~/') ? clean : path + '/' + clean
      if (!demoFiles({ action: 'list', path: target.replace('~', '/home/' + username) }).entries) return out('cd: directory unavailable')
      path = target
    },
    echo: args => out(args.join(' ')),
    uname: () => out('Linux ' + name + ' 6.8.0-generic x86_64 GNU/Linux'),
    df() {
      out('Filesystem      Size  Used Avail Use% Mounted on')
      out('/dev/vda1        80G   16G   64G  20% /')
    },
    free() {
      out('       total   used   free  available')
      out('Mem:   8.0Gi  2.4Gi  5.6Gi      5.6Gi')
    },
    clear: () => term.write('\x1b[2J\x1b[3J\x1b[H'),
    exit: () => exit(),
  }
  function submit() {
    out('')
    const [cmd, ...args] = input.trim().split(/\s+/)
    if (cmd) {
      history.push(input)
      historyAt = history.length
      if (Object.hasOwn(commands, cmd)) commands[cmd](args)
      else out(dim('本地演示仅支持部分命令。输入 help 查看列表。'))
    }
    input = ''
    if (cmd !== 'exit') prompt()
  }
  function replace(line) {
    term.write('\r\x1b[2K')
    prompt()
    input = line
    term.write(line)
  }
  if (term.rows < 16) {
    prompt()
    out('hostname')
    out(name)
  } else {
    out('')
    prompt()
    out('fastfetch')
    info()
    out('')
  }
  prompt()
  if (name === 'api-01' && term.cols >= 48 && term.rows >= 20) {
    out('cat logs/access.log')
    showAccessLog()
  } else if (name === 'db-01' && term.cols >= 48 && term.rows >= 20) {
    out('df -h')
    commands.df()
  } else {
    out(term.cols > 55 && term.rows > 20 ? 'ls -lh' : 'ls')
    list(term.cols > 55 && term.rows > 20)
  }
  out('')
  prompt()
  return (data, { requireEmpty = false } = {}) => {
    if (/^[^\x00-\x1f\x7f-\x9f]+$/u.test(data) && input.length + data.length <= 1024) {
      if (requireEmpty && input) return false
      term.write(data)
      input += data
      return true
    }
    if (requireEmpty) return false
    if (data === '\x1b[A' || data === '\x1b[B') {
      historyAt = Math.min(history.length, Math.max(0, historyAt + (data.endsWith('A') ? -1 : 1)))
      return replace(history[historyAt] || '')
    }
    if (data === '\r' || data === '\n') return submit()
    if (data === '\x7f') return replace([...input].slice(0, -1).join(''))
    if (data === '\x03') { out('^C'); input = ''; return prompt() }
    if (data === '\x0c') { commands.clear(); return replace(input) }
    if (data === '\x04') return exit()
  }
}
