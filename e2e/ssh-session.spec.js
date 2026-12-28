import { temporaryKey } from '../test/ssh-fixture.mjs'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import ssh2 from 'ssh2'

test('从浏览器连接临时 SSH 服务，先核对指纹再认证，重连不保留密码', async ({ page }) => {
  const password = randomUUID()
  const attempts = []
  const server = new ssh2.Server({
    hostKeys: [temporaryKey().private],
  }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => {
      attempts.push(ctx.method)
      if (ctx.username === 'demo' && ctx.method === 'password' && ctx.password === password) ctx.accept()
      else ctx.reject(['password'])
    })
    client.on('session', accept => {
      const session = accept()
      session.on('pty', ack => ack())
      session.on('shell', ack => {
        const stream = ack()
        stream.on('data', chunk => stream.write(chunk))
      })
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto('/')
    await page.locator('.desk-tools').getByText('新建连接').click()
    const form = page.locator('dialog[open] form')
    await form.getByLabel('主机地址').fill('127.0.0.1')
    await form.getByLabel('端口').fill(String(server.address().port))
    await form.getByLabel('用户名').fill('demo')
    await form.getByPlaceholder('连接时输入').fill(password)
    await form.getByRole('button', { name: '连接', exact: true }).click()
    await expect(page.getByRole('heading', { name: '核对主机指纹' })).toBeVisible()
    expect(attempts).toEqual([])
    await page.getByRole('button', { name: '信任并连接' }).click()
    await expect(page.getByText('SSH 已连接')).toBeVisible()
    const pane = page.locator('.ssh-pane:visible')
    await expect(pane.getByText('日志练习')).toHaveCount(0)
    await pane.locator('.xterm').click()
    await page.keyboard.type('hello')
    await expect(pane.locator('.xterm-rows')).toContainText('hello')
    await pane.getByTitle('断开连接').click()
    await pane.getByText('重新连接').click()
    await expect(form.getByPlaceholder('连接时输入')).toHaveValue('')
    await form.getByPlaceholder('连接时输入').fill(password)
    await form.getByRole('button', { name: '连接', exact: true }).click()
    await expect(page.getByText('SSH 已连接')).toBeVisible()
    expect(attempts.filter(method => method === 'password')).toHaveLength(2)
    await pane.getByTitle('断开连接').click()
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    expect(storage).not.toContain(password)
    expect(storage).toContain('SHA256:')
    expect(errors).toEqual([])
  } finally {
    server.close()
  }
})

test('演示标签隔离目录，快捷命令仅插入，搜索与重连可用', async ({ page }) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  const pane = page.locator('.ssh-pane:visible')
  const screen = pane.locator('.xterm-rows')
  await expect(screen).toContainText('fastfetch')
  await pane.locator('.xterm').click()
  await page.keyboard.type('cd logs')
  await page.keyboard.press('Enter')
  await expect(screen).toContainText('~/logs')
  await page.locator('.ssh-host').filter({ hasText: 'api-01' }).click()
  await expect(pane).toHaveCount(1)
  await expect(screen).toContainText('demo@api-01')
  await expect(screen).not.toContainText('~/logs')
  await page.locator('.ssh-tab-btn').filter({ hasText: 'web-01' }).click()
  await expect(screen).toContainText('~/logs')
  await page.locator('.rail').getByTitle('命令', { exact: true }).click()
  await page.getByTitle('添加命令').click()
  const editor = page.locator('dialog[open] form')
  await editor.getByLabel('名称').fill('输出标记')
  await editor.getByLabel('命令').fill('echo shell-ok')
  await editor.getByText('保存命令').click()
  await page.locator('.ssh-snippet').getByText('输出标记').click()
  await expect(screen).toContainText('echo shell-ok')
  await expect(screen).not.toContainText('shell-okshell-ok')
  await page.keyboard.press('Enter')
  await expect(screen).toContainText('shell-okshell-ok')
  await pane.getByTitle('搜索终端', { exact: false }).click()
  await pane.getByPlaceholder('查找终端文本').fill('shell-ok')
  await expect(pane.locator('.xterm-selection > div').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await pane.getByTitle('断开连接').click()
  await pane.getByText('重新连接').click()
  await expect(screen).toContainText('fastfetch')
  await expect(screen).not.toContainText('~/logs')
  await page.reload()
  await expect(pane.getByText('echo shell-ok')).toBeVisible()
  expect(errors).toEqual([])
})
