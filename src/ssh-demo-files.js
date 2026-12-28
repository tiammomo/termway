import { joinPath } from './ssh-files.js'
import { tailLimit, tailSnapshot } from './ssh-logs.js'

export const accessLog = [
  { route: '/demo/v1/health', status: 200, ms: 2 },
  { route: '/demo/v1/orders/MO20261208108', status: 200, ms: 12 },
  { route: '/demo/v1/orders/unknown', status: 404, ms: 3 },
]

const home = '/home/demo'
const samples = [
  'INFO   请求入站  GET /v1/orders/MO20261208108',
  'DEBUG  缓存命中  key=order:108  ttl=270s',
  'INFO   订单详情  MO20261208108  HTTP 200 · 12 ms',
  'INFO   订单列表  status=completed  total=4',
  'WARN   请求延迟  订单索引查询  382 ms',
  'INFO   请求入站  GET /v1/orders/unknown',
  'WARN   未找到订单  unknown · HTTP 404',
  'DEBUG  连接状态  active=6  idle=14',
  'INFO   确认收款  MO20261208111 · 86.00 CNY',
  'ERROR  通知失败  MO20261208111 · HTTP 503',
  'WARN   稍后重试  queue=notify  attempt=1',
  'INFO   通知成功  MO20261208111 · HTTP 200',
  'DEBUG  缓存刷新  orders:completed  8 ms',
  'INFO   服务健康  GET /v1/health  200  2 ms',
]
function orderLine(i) {
  const seconds = 21 * 60 + i * 2
  return '09:' + String(Math.floor(seconds / 60)).padStart(2, '0') + ':' +
    String(seconds % 60).padStart(2, '0') + '  ' + samples[i % samples.length] + '\n'
}
const files = {
  '/': ['home'],
  '/home': ['demo'],
  [home]: ['apps', 'backups', 'logs', 'README.md', '.profile'],
  [home + '/apps']: ['web', 'api'],
  [home + '/apps/web']: [],
  [home + '/apps/api']: [],
  [home + '/backups']: [],
  [home + '/logs']: ['access.log', 'orders.log', 'health.log'],
  [home + '/README.md']: '# Termway\n\n欢迎来到演示环境。\n打开 logs/access.log，查找返回 404 的订单请求。\n在 orders.log 中按订单编号核对处理结果。\n',
  [home + '/.profile']: '# Termway · 本地模拟环境\nLANG=zh_CN.UTF-8\n',
  [home + '/logs/access.log']: accessLog.map(({ route, status, ms }) =>
    'GET ' + route + ' ' + status + ' ' + ms + 'ms\n').join(''),
  [home + '/logs/orders.log']: Array.from({ length: 22 }, (_, i) => orderLine(i)).join(''),
  [home + '/logs/health.log']: '09:20:01  GET /demo/v1/health 200 2ms\n',
}

export function demoFiles({ action, path, tick = 0 }) {
  if (path === '.') path = home
  const item = files[path]
  if (action === 'list' && Array.isArray(item)) {
    const entries = item.map((name, i) => {
      const content = files[joinPath(path, name)]
      const dir = Array.isArray(content)
      return { name, kind: dir ? 'dir' : 'file', size: dir ? null : new Blob([content]).size,
        modified: new Date(2026, 11, 8, 9, 21 - i, 18).getTime() / 1000 }
    })
    return { path, entries }
  }
  if (action === 'list' || typeof item !== 'string') return { error: '演示目录中未找到此路径。' }
  // Per-reader, bounded synthetic append/rotation. No shared file mutation.
  if (action === 'tail') {
    let content = item
    if (path === home + '/logs/orders.log') {
      const step = tick % 60
      content = Array.from({ length: 22 + step }, (_, i) => orderLine(i)).join('')
    }
    const bytes = new TextEncoder().encode(content)
    return tailSnapshot(bytes.slice(-tailLimit), bytes.length)
  }
  const bytes = new TextEncoder().encode(item)
  if (action === 'download') return { data: btoa(String.fromCharCode(...bytes)) }
  return { text: item, size: bytes.byteLength }
}
