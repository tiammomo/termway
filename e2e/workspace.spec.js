import { test, expect } from '@playwright/test'

test('导航、偏好设置与帮助', async ({page}) => {
  await page.goto('/')
  const sidebar = page.locator('.desk-sidebar')
  await expect(sidebar).toBeVisible()
  await page.getByRole('button',{name:'切换侧栏',exact:true}).click()
  await expect(sidebar).toBeHidden()
  await page.getByRole('button',{name:'切换侧栏',exact:true}).click()
  await expect(sidebar).toBeVisible()
  await page.getByRole('button',{name:'界面设置',exact:true}).click()
  await page.getByRole('button', {name:'紧凑'}).click()
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(sidebar).toBeVisible()
  await expect(page.locator('html')).toHaveCSS('--tree-height', '28px')
  await page.getByRole('button',{name:'快捷键与帮助',exact:true}).click()
  await expect(page.getByText('展开或收起侧栏')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('窄屏通过抽屉访问侧栏，主窗口不横向溢出', async ({page}) => {
  await page.setViewportSize({width:375,height:800})
  await page.goto('/')
  await expect(page.locator('.desk-main')).toBeVisible()
  await expect(page.locator('.desk-sidebar')).toBeHidden()
  await page.getByRole('button',{name:'切换侧栏',exact:true}).click()
  await expect(page.locator('.desk-sidebar')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.desk-sidebar')).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})

test('命令面板可用键盘筛选和确认，保留系统主题与用户覆盖选项', async ({page}) => {
  await page.emulateMedia({colorScheme:'light'})
  await page.goto('/')
  await expect(page.locator('.ssh-pane .xterm-rows').first()).toBeVisible()
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-theme','light')
  await page.emulateMedia({colorScheme:'dark'})
  await expect(root).toHaveAttribute('data-theme','dark')
  const trigger = page.getByRole('button',{name:'命令面板',exact:true})
  await trigger.focus()
  await page.keyboard.press('ControlOrMeta+Shift+p')
  const combobox = page.getByRole('combobox',{name:'搜索操作和标签'})
  await expect(combobox).toBeFocused()
  await combobox.fill('无匹配的关键词')
  await expect(page.getByText('没有匹配的操作或标签')).toBeVisible()
  await combobox.press('Enter')
  await expect(combobox).toBeFocused()
  await combobox.fill('浅色')
  await combobox.press('Enter')
  await expect(root).toHaveAttribute('data-theme','light')
  await page.reload()
  await expect(root).toHaveAttribute('data-theme','light')
  await trigger.click()
  await combobox.fill('设置')
  await combobox.press('Enter')
  const preferences = page.getByRole('dialog',{name:'界面设置'})
  await preferences.getByRole('button',{name:'恢复默认'}).click()
  await expect(root).toHaveAttribute('data-theme','dark')
  await page.keyboard.press('Escape')
  const width = page.getByRole('separator',{name:'侧栏宽度'})
  await width.press('ArrowRight')
  await expect(width).toHaveAttribute('aria-valuenow','266')
  await width.press('Enter')
  await expect(width).toHaveAttribute('aria-valuenow','254')
})

test('本机离线与会话失效时保留页面，重新验证不重放业务操作', async ({page,context}) => {
  await page.goto('/')
  await expect(page.locator('.ssh-pane .xterm-rows').first()).toBeVisible()
  const service = page.getByRole('button',{name:'本地服务状态'})
  await expect(service).toContainText('本地服务')
  const observed = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/') && path !== '/api/desk/status') observed.push(path)
  })
  await page.evaluate(() => { window.unsaved = 'present' })
  await page.route('**/api/desk/status', route => route.abort())
  await service.click()
  const panel = page.getByRole('dialog',{name:'本地服务状态'})
  await panel.getByRole('button',{name:'重新检查'}).click()
  await expect(panel).toContainText('服务离线')
  await page.unroute('**/api/desk/status')
  await context.clearCookies()
  await panel.getByRole('button',{name:'重新检查'}).click()
  await expect(panel).toContainText('本地会话已过期')
  await panel.getByRole('button',{name:'重新验证'}).click()
  await expect(panel).toContainText('已重新验证')
  expect(await page.evaluate(() => window.unsaved)).toBe('present')
  expect(observed).toEqual([])
})

test('浅色和深色首屏的可访问性与窄屏布局', async ({page}) => {
  const {default:axe} = await import('axe-core')
  await page.addInitScript({content:axe.source})
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  await page.goto('/')
  await expect(page.locator('.ssh-pane .xterm-rows').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  for (const [width,colorScheme] of [[1440,'light'],[1440,'dark'],[375,'light'],[375,'dark']]) {
    await page.setViewportSize({width,height:width===375?812:900})
    await page.emulateMedia({colorScheme})
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
    const problems = await page.evaluate(async () => {
      // Inspect settled colors. During a theme swap controls animate independently.
      await document.fonts.ready
      await Promise.allSettled(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished))
      const report = await window.axe.run({
        runOnly: { type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa'] }
      })
      return report.violations.map(({id,nodes}) => ({
        id, targets:nodes.slice(0,10).map(n => n.target), detail:nodes[0].failureSummary
      }))
    })
    expect(problems, width + "px " + colorScheme).toEqual([])
  }
  for (const width of [1161, 900, 768, 661, 375, 320]) {
    await page.setViewportSize({width,height:780})
    await expect.poll(() => page.evaluate(() =>
      [...document.querySelectorAll('.desk,.desk-head,.desk-main,.desk-status')]
        .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)
    ), {message:'工作区横向溢出 '+width}).toEqual([])
  }
  expect(errors).toEqual([])
})

test('窄屏命令面板可检查服务，诊断信息仅包含工作台、端口、状态与界面尺寸', async ({page}) => {
  await page.setViewportSize({width:320,height:640})
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text => { window.copied = text }}})
  })
  await page.goto('/')
  await expect(page.locator('.ssh-pane .xterm-rows').first()).toBeVisible()
  await page.getByLabel('切换侧栏').click()
  await page.locator('.rail').getByRole('button',{name:'操作'}).click()
  const input = page.getByRole('combobox',{name:'搜索操作和标签'})
  await input.fill('诊断')
  await input.press('Enter')
  const panel = page.getByRole('dialog',{name:'本地服务状态'})
  await expect(panel).toContainText('本机连接正常')
  await panel.getByText('查看诊断信息').click()
  await panel.getByRole('button',{name:'复制诊断信息'}).click()
  await expect(panel).toContainText('已复制')
  const diagnostics = await page.evaluate(() => window.copied)
  expect(diagnostics).toBe(await panel.locator('pre').textContent())
  expect(diagnostics).toMatch(/^Termway v[0-9.]+\n127\.0\.0\.1:\d+ · online\n320 × 640 · (light|dark)$/)
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})
