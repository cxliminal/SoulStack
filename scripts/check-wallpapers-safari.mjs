// Run only when explicitly testing the installed Safari app. The page sends
// frame metrics to a one-time loopback endpoint. It does not automate Safari.
import { withSafari } from './wallpaper-safari.mjs'
process.env.WALLPAPER_ENGINE = 'safari'
const { checkIterations } = await import('./check-wallpapers.mjs')
const { checkMovies } = await import('./check-cinema-continuity.mjs')
const { checkLake } = await import('./check-lake-continuity.mjs')
await withSafari(async (page, version) => {
  await checkIterations(page, version)
  await checkMovies(page, version)
  await checkLake(page, version)
})
