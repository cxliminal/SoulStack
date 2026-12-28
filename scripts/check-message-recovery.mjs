import assert from 'node:assert/strict'

// Delay a real composer request so a second draft exists before the failure.
// No message should be retried by restoring or viewing its text.
export async function checkMessageRecovery(page, route) {
  const input = page.getByLabel('对话输入')
  const hold = Promise.withResolvers()
  const first = '第一条未确认的消息\n' + '保留原文'.repeat(60)
  const second = '我在等待期间输入的草稿'
  let sent = 0
  const fail = async (request) => {
    ++sent
    await hold.promise
    await request.fulfill({ status: 503, json: { error: '本轮暂未确认。' } })
  }
  await page.route(route, fail)
  try {
    await input.fill(first)
    const response = page.waitForResponse(route)
    const arrived = page.waitForRequest(route)
    await input.press('Enter')
    try {
      assert.equal((await arrived).postDataJSON().text, first)
      await input.fill(second)
    } finally {
      hold.resolve()
    }
    assert.equal((await response).status(), 503)
    await page.getByText('本轮暂未确认。', { exact: true }).waitFor()
    assert.equal(await input.inputValue(), second)
    const review = page.getByRole('button', { name: '核对未确认的消息' })
    await review.waitFor({ timeout: 4000 })
    await review.click()
    const panel = page.getByRole('dialog', { name: '消息是否送达？' })
    const restore = panel.getByRole('button', { name: '填回输入框' })
    await panel.waitFor()
    assert.equal(await panel.getByLabel('原消息文字').inputValue(), first)
    assert.ok(await restore.isDisabled())
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    assert.equal(await input.inputValue(), second)
    await input.fill('')
    await review.click()
    await restore.click()
    await panel.waitFor({ state: 'hidden' })
    assert.equal(await input.inputValue(), first)
    assert.equal(await review.count(), 0)
    assert.equal(sent, 1)
    await input.fill('')
  } finally {
    hold.resolve()
    await page.unroute(route, fail)
  }
}
