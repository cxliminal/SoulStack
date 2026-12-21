import assert from 'node:assert/strict'

// A viewport change also causes ResizeObserver to reflow the graph.
// Check each container and every editor control once fonts are ready.
export async function assertPeopleLayout(page, selectors) {
  const over = await page.evaluate(async (selectors) => {
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const errors = []
    for (const el of document.querySelectorAll(selectors)) {
      if (el.scrollWidth > el.clientWidth + 1) errors.push([el.className, el.scrollWidth, el.clientWidth])
      if (!el.matches('form.people-editor')) continue
      const box = el.getBoundingClientRect()
      for (const control of el.querySelectorAll('button,input,select,textarea,a,[contenteditable="true"]')) {
        const rect = control.getBoundingClientRect()
        if (rect.width && (rect.left < box.left - 1 || rect.right > box.right + 1))
          errors.push([control.tagName, control.className, rect.left, rect.right])
      }
    }
    return errors
  }, selectors)
  assert.deepEqual(over, [])
}
