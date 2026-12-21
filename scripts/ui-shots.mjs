// 界面截图：node scripts/ui-shots.mjs [outDir] [route1,route2,...] [--mobile] [--full]
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'

const args = process.argv.slice(2)
const flags = new Set(args.filter((a) => a.startsWith('--')))
const pos = args.filter((a) => !a.startsWith('--'))
const out = pos[0] || 'tmp/ui'
const base = process.env.UI_URL || 'http://127.0.0.1:4799'
const routes = (
  pos[1] ||
  'today,calendar,chat,tasks,projects,learning,automations,meetings,people,memory,modules,history,trash,search,tools,models,notifications'
).split(',')
const mobile = flags.has('--mobile')
const dark = flags.has('--dark')
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
const ctx = await browser.newContext({
  viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  deviceScaleFactor: mobile ? 2 : 1,
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
  colorScheme: dark ? 'dark' : 'light',
})
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
for (const r of routes) {
  await page.goto(base + '/#' + r, { waitUntil: 'networkidle' })
  await page.waitForTimeout(Number(process.env.UI_WAIT || 1400))
  const name = r.replaceAll('/', '_') + (mobile ? '-m' : '') + (dark ? '-d' : '')
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: flags.has('--full') })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  if (overflow) console.log('OVERFLOW', r)
}
if (errors.length) console.log('ERRORS\n' + [...new Set(errors)].join('\n'))
await browser.close()
console.log('done', out)
