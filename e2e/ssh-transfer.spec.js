import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { startFiles } from '../test/ssh-file-fixture.mjs'

async function open(page, server) {
  await page.goto('/')
  await page.locator('.desk-tools').getByText('新建连接').click()
  const form = page.locator('dialog[open] form')
  await form.getByLabel('主机地址').fill('127.0.0.1')
  await form.getByLabel('端口').fill(String(server.port))
  await form.getByLabel('用户名').fill('demo')
  await form.getByPlaceholder('连接时输入').fill(server.password)
  await form.getByRole('button', {name:'连接',exact:true}).click()
  await page.getByRole('button', {name:'信任并连接'}).click()
  const pane = page.locator('.ssh-pane:visible')
  await expect(pane).toContainText('SSH 已连接')
  await pane.locator('.ssh-file-toggle').click()
  const files = pane.locator('.ssh-files')
  await expect(files.getByTitle('上传新文件到当前目录')).toBeEnabled()
  const dialog = files.getByRole('dialog')
  const choose = async (name, buffer = Buffer.from('no overwrite')) => {
    await files.getByLabel('选择上传文件').setInputFiles({name, mimeType:'application/octet-stream', buffer})
    await expect(dialog).toContainText('/test/' + name)
    await expect(dialog).toContainText('demo@127.0.0.1')
    await expect(dialog).toContainText(String(server.port))
  }
  const confirm = () => dialog.getByRole('button', {name:'确认上传'}).click()
  return { files, dialog, choose, confirm, pane }
}

test('上传前确认主机和目录，按块传输，下载超过 2 MiB 的文件并校验一致，拒绝覆盖和符号链接', async ({page}) => {
  const server = await startFiles({uploads:true})
  try {
    const {files, dialog, choose, confirm} = await open(page, server)
    const initial = server.state.channels
    await page.setViewportSize({width:360,height:720})
    await choose('first.txt')
    await expect(dialog).toBeVisible()
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await dialog.getByRole('button',{name:'取消'}).click()
    expect(server.state.channels).toBe(initial)
    const name = 'new 订单.bin'
    const content = Buffer.alloc(2 * 1024 * 1024 + 262, 203)
    content.write('first', 0)
    content.write('last', content.length - 4)
    await choose(name, content)
    await confirm()
    await expect(files.getByText('已上传 ' + name)).toBeVisible()
    expect(server.records.get(name).equals(content)).toBe(true)
    expect(server.state.writes).toBe(Math.ceil(content.length / 32768))
    expect([...server.records.keys()].filter(name => name.startsWith('.modesk-'))).toEqual([])
    const [file] = await Promise.all([
      page.waitForEvent('download'), files.getByTitle('下载 ' + name, {exact:true}).click(),
    ])
    expect((await readFile(await file.path())).equals(content)).toBe(true)
    for (const duplicate of [name,'symlink']) {
      await choose(duplicate)
      await confirm()
      await expect(files.getByRole('alert')).toContainText('同名')
    }
    expect(server.records.get(name).equals(content)).toBe(true)
    expect(server.records.get('symlink')).toBe(null)
    const stored = await page.evaluate(() => JSON.stringify([localStorage,sessionStorage]))
    expect(stored).not.toContain(name)
    expect(stored).not.toContain(server.password)
    expect(server.state.auth).toBe(1)
    expect(server.state.input).toBe('')
  } finally {server.close()}
})

test('取消上传清理临时文件，拒绝竞态覆盖和目录链接，终端仍可输入', async ({page}) => {
  const server = await startFiles({uploads:true})
  try {
    const {files, dialog, choose, confirm, pane} = await open(page, server)
    const tempFiles = () => [...server.records.keys()].filter(s => s.startsWith('.modesk-'))
    server.state.slow = true
    await choose('cancel.bin', Buffer.alloc(256 * 1024, 81))
    await confirm()
    await expect.poll(() => server.state.writes).toBeGreaterThan(0)
    await dialog.getByRole('button',{name:'取消上传'}).click()
    await expect.poll(tempFiles).toEqual([])
    expect(server.records.has('cancel.bin')).toBe(false)
    server.state.slow = false
    server.state.race = true
    await choose('clash.txt')
    await confirm()
    await expect(files.getByRole('alert')).toContainText('同名')
    expect(server.records.get('clash.txt').toString()).toBe('another writer')
    expect(tempFiles()).toEqual([])
    server.state.directoryLink = true
    await choose('parent.txt')
    await confirm()
    await expect(files.getByRole('alert')).toContainText('目标目录包含链接')
    expect(server.records.has('parent.txt')).toBe(false)
    await pane.locator('.xterm').click()
    await page.keyboard.type('ready')
    await expect.poll(() => server.state.input).toBe('ready')
  } finally {server.close()}
})

test('无硬链接扩展时拒绝上传，仍可读取文件', async ({page}) => {
  const server = await startFiles()
  try {
    const {files, choose, confirm} = await open(page, server)
    await choose('unsupported.txt')
    await confirm()
    await expect(files.getByRole('alert')).toContainText('硬链接扩展')
    expect(server.state.opens).toEqual([])
    await files.getByTitle('access.log', {exact:true}).click()
    await expect(files.locator('pre')).toHaveText(server.text.toString())
  } finally {server.close()}
})

test('超过 8 MiB 的下载逐块写入，慢磁盘只挂起一个窗口，取消中止写入并回收通道', async ({ page }) => {
  const server = await startFiles()
  try {
    const name = 'big-stream.bin'
    const content = Buffer.alloc(8 * 1024 * 1024 + 177, 123)
    content.write('first')
    content.write('last', content.length - 4)
    server.records.set(name, content)
    // A browser-managed private file exercises actual streaming writes without
    // opening a system picker or touching any user-selected file.
    await page.addInitScript(() => {
      window.saved = { aborted: 0, blocks: 0, size: 0, slow: true }
      window.showSaveFilePicker = async ({suggestedName}) => {
        const dir = await navigator.storage.getDirectory()
        const file = await dir.getFileHandle(suggestedName, {create:true})
        window.saved.file = file
        return {
          getFile: () => file.getFile(),
          async createWritable(options) {
            const writer = await file.createWritable(options)
            return {
              async write(bytes) {
                window.saved.blocks++
                window.saved.size = Math.max(window.saved.size, bytes.byteLength)
                if (window.saved.slow) await new Promise(resolve => { window.unblock = resolve })
                return writer.write(bytes)
              },
              close: () => writer.close(),
              async abort() {
                await writer.abort()
                window.saved.aborted++
                window.unblock()
              },
            }
          },
        }
      }
    })
    const {files} = await open(page, server)
    const start = () => files.getByTitle('下载 ' + name, {exact:true}).click()
    await start()
    await expect.poll(() => page.evaluate(() => window.saved.blocks)).toBe(1)
    expect(server.state.reads.at(-1).offset).toBeLessThan(262144)
    await files.getByRole('button', {name:'取消',exact:true}).click()
    await expect.poll(() => page.evaluate(() => window.saved.aborted)).toBe(1)
    await expect.poll(() => server.state.closed).toBe(server.state.channels)
    expect(server.state.reads.at(-1).offset).toBeLessThan(262144)
    await page.evaluate(() => { window.saved.slow = false })
    await start()
    await expect(files.getByText('已保存 ' + name)).toBeVisible({ timeout: 20000 })
    const result = await page.evaluate(async () => {
      const file = await window.saved.file.getFile()
      return {
        size: file.size, start: await file.slice(0,5).text(), end: await file.slice(-4).text(),
        largest: window.saved.size,
      }
    })
    expect(result).toEqual({ size: content.length, start: 'first', end: 'last', largest: 262144 })
    const reads = server.state.reads.length
    await start()
    await expect(files.getByRole('alert')).toContainText('无法覆盖已有内容')
    expect(server.state.reads.length).toBe(reads)
    expect(server.state.input).toBe('')
  } finally {server.close()}
})

test('上传可最小化并切换到另一个会话，不转发内容，返回原会话可看到结果', async ({page}) => {
  const server = await startFiles({uploads:true})
  try {
    const {files, dialog, choose, confirm} = await open(page, server)
    server.state.slow = true
    const name = 'background.bin'
    const body = Buffer.alloc(512 * 1024, 82)
    await choose(name, body)
    await confirm()
    await dialog.getByRole('button',{name:'后台传输'}).click()
    await expect(files.getByTitle('查看上传进度')).toBeVisible()
    await page.locator('.ssh-layout').getByTitle('会话管理').click()
    const sessions = page.getByRole('dialog',{name:'会话管理'})
    await expect(sessions).toContainText('上传中')
    await sessions.getByRole('button', {name:/切换到 .*web-01/}).click()
    await expect(page.locator('.ssh-pane:visible')).toContainText('本地演示')
    await expect.poll(() => server.records.has(name), {timeout:10000}).toBe(true)
    await page.locator('.ssh-tab-btn').filter({hasText:'127.0.0.1'}).click()
    await expect(files.getByText('已上传 ' + name)).toBeVisible()
    await expect(files.getByTitle(name, {exact:true})).toBeVisible()
    expect(server.records.get(name).equals(body)).toBe(true)
    expect(server.state.input).toBe('')
  } finally {server.close()}
})
