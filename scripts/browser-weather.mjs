// Keep unrelated browser tests independent of IP lookup and weather services.
// check-home-widgets exercises location and forecast requests separately.
export async function useCachedWeather(page, fixedTime) {
  await page.addInitScript((at) => {
    if (window.top !== window || !['http:', 'https:'].includes(location.protocol)) return
    const now = at ?? Date.now()
    localStorage.setItem('soulstack.weather.live.v2', JSON.stringify({
      mode: 'live',
      location: { label: '上海', city: '上海' },
      current: { temperature: 19 },
      hourly: [],
      scenario: 'clear',
      updatedAt: now,
      fetchedAt: now,
    }))
  }, fixedTime)
}
