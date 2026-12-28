import { chromium, firefox, webkit } from 'playwright-core'

// Validate before tests open their database or label a screenshot. An unknown
// UI_ENGINE must never silently produce results from another browser.
export const engine = process.env.UI_ENGINE || 'chrome'
const browsers = { chrome: chromium, firefox, webkit }
if (!Object.hasOwn(browsers, engine)) {
  throw new Error('UI_ENGINE 应为 chrome、firefox 或 webkit，收到 ' + engine)
}

// Chrome 159 on macOS crashed in CacheThread_BlockFile with fresh profiles.
// Disabling shader files kept that thread out of the headless test process
// while preserving WebGL, HTTP caching and the service worker's Cache API.
export function launchChrome({ args = [], ...options } = {}) {
  const noShaderFiles = process.platform === 'darwin' && options.headless !== false
  return chromium.launch({
    channel: 'chrome',
    ...options,
    args: noShaderFiles ? ['--disable-gpu-shader-disk-cache', ...args] : args,
  })
}

export function launchUiBrowser(options = {}) {
  const executablePath = process.env.UI_EXECUTABLE
  if (engine === 'chrome' && !executablePath) return launchChrome(options)
  return browsers[engine].launch({ executablePath, ...options })
}
