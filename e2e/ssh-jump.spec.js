import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { connect } from 'node:net'
import ssh2 from 'ssh2'
import { temporaryKey } from '../test/ssh-fixture.mjs'
import { startFiles } from '../test/ssh-file-fixture.mjs'

// The fixture can only reach our own temporary loopback peer. Give the
// browser a reserved hostname so direct DNS cannot make this test pass.
async function openBridge(target) {
  const password = randomUUID()
  const state = { auth:0, tunnels:0, closed:0 }
  const bridge = new ssh2.Server({hostKeys:[temporaryKey().private]}, client => {
    client.on('error', () => {})
    client.on('authentication', auth => {
      if (auth.method === 'password' && auth.username === 'jump' && auth.password === password) {
        state.auth++
        return auth.accept()
      }
      auth.reject(['password'])
    })
    client.on('tcpip', (allow, reject, info) => {
      if (info.destIP !== 'private.invalid' || info.destPort !== target.port) return reject()
      state.tunnels++
      const ch = allow()
      const dest = connect(target.port, '127.0.0.1')
      ch.on('error', () => dest.destroy())
      dest.on('error', () => ch.destroy())
      ch.on('close', () => { dest.destroy(); state.closed++ })
      dest.pipe(ch).pipe(dest)
    })
  })
  bridge.listen(0,'127.0.0.1')
  await once(bridge, 'listening')
  return {state,password,port:bridge.address().port,close:()=>bridge.close()}
}

async function fill(page, bridge, target) {
  await page.goto('/')
  await page.locator('.desk-tools').getByText('新建连接').click()
  const form = page.locator('dialog[open] form')
  await form.getByLabel('主机地址', {exact:true}).fill('private.invalid')
  await form.getByLabel('端口', {exact:true}).fill(String(target.port))
  await form.getByLabel('用户名', {exact:true}).fill('demo')
  await form.getByPlaceholder('连接时输入').fill(target.password)
  await form.getByLabel('通过 SSH 跳板机连接').check()
  await form.getByLabel('跳板机地址').fill('127.0.0.1')
  await form.getByLabel('跳板机端口').fill(String(bridge.port))
  await form.getByLabel('跳板机用户名').fill('jump')
  await form.getByLabel('跳板机密码').fill(bridge.password)
  await form.getByRole('button', {name:'连接',exact:true}).click()
  return form
}

test('先核对跳板机再认证，目标主机独立核验，重连使用对应路由指纹且不存储明文密码', async ({page}) => {
  const target = await startFiles()
  const bridge = await openBridge(target)
  try {
    const form = await fill(page, bridge, target)
    const verify = page.locator('dialog[open]')
    await expect(verify).toContainText('核对跳板机指纹')
    await expect(verify).toContainText('127.0.0.1:' + bridge.port)
    expect(bridge.state.auth).toBe(0)
    expect(bridge.state.tunnels).toBe(0)
    await verify.getByRole('button',{name:'信任并连接'}).click()
    await expect(verify).toContainText('经跳板机连接目标主机 private.invalid:' + target.port)
    expect(bridge.state.auth).toBe(1)
    expect(bridge.state.tunnels).toBe(1)
    expect(target.state.auth).toBe(0)
    await verify.getByRole('button',{name:'信任并连接'}).click()
    const pane = page.locator('.ssh-pane:visible')
    await expect(pane).toContainText('SSH 已连接')
    await pane.locator('.ssh-file-toggle').click()
    await expect(pane.getByTitle('access.log', {exact:true})).toBeVisible()
    await pane.getByTitle('断开连接').click()
    await expect.poll(() => bridge.state.closed).toBe(1)
    const storage = await page.evaluate(() => JSON.stringify([localStorage,sessionStorage]))
    expect(storage).not.toContain(bridge.password)
    expect(storage).not.toContain(target.password)
    const pins = await page.evaluate(() => JSON.parse(localStorage.getItem('ssh.keys')))
    expect(Object.keys(pins)).toEqual(['[127.0.0.1]:' + bridge.port,
      '[127.0.0.1:' + bridge.port + ' → private.invalid]:' + target.port])
    await pane.getByText('重新连接').click()
    await expect(form.getByLabel('跳板机密码')).toHaveValue('')
    await expect(form.getByPlaceholder('连接时输入')).toHaveValue('')
    await form.getByLabel('跳板机密码').fill(bridge.password)
    await form.getByPlaceholder('连接时输入').fill(target.password)
    await form.getByRole('button', {name:'连接',exact:true}).click()
    await expect(pane).toContainText('SSH 已连接')
    expect(target.state.auth).toBe(2)
    await pane.getByTitle('断开连接').click()
    await expect.poll(() => bridge.state.closed).toBe(2)
  } finally {bridge.close();target.close()}
})

test('取消第二跳验证时目标没有收到认证，跳板通道随会话释放', async ({page}) => {
  const target = await startFiles()
  const bridge = await openBridge(target)
  try {
    await fill(page, bridge, target)
    const verify = page.locator('dialog[open]')
    await verify.getByRole('button',{name:'信任并连接'}).click()
    await expect(verify).toContainText('经跳板机连接目标主机')
    await verify.getByRole('button',{name:'取消'}).click()
    await expect.poll(() => bridge.state.closed).toBe(1)
    expect(target.state.auth).toBe(0)
  } finally {bridge.close();target.close()}
})
