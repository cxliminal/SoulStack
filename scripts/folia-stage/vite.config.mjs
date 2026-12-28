import { defineConfig } from 'vite'
import { parseSync } from 'rolldown/utils'
import tailwindcss from '@tailwindcss/postcss'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { relative } from 'node:path'
import { nebbiaStrokesPlugin } from './dev/nebbia/nebbiaStrokesPlugin.mjs'
import { adapters, typographyGroups } from './adapters.mjs'

// Group only the shared modules already in the initial static graph. Loading
// each visualizer or its settings should remain an independent dynamic import.
function sharedStartup() {
  let eager
  return {
    debugName: 'stage-shared',
    // Two-way sharing is common between one scene and its controls.
    minShareCount: 3,
    includeDependenciesRecursively: false,
    name(id, graph) {
      if (!eager) {
        eager = new Set([fileURLToPath(new URL('./stage.tsx', import.meta.url)).replaceAll('\\', '/')])
        for (const from of eager) {
          for (const dep of graph.getModuleInfo(from)?.importedIds || []) eager.add(dep)
        }
      }
      // Let tree shaking discard the icons used only by lazy control panels.
      if (eager.has(id) && !/[\\/]lucide-react[\\/]/.test(id)) return 'stage-shared'
    },
  }
}

// Only the playback entry is eager. The settings version imports the same
// upstream file, unmodified, when the user opens its panel. This keeps the
// 19 editors and the settings kit out of the initial player download.
function lazyControls(code, file) {
  const { program } = parseSync(file, code)
  const def = program.body.find((node) => node.type === 'ExportDefaultDeclaration')
  const props = def.declaration.arguments[0].properties
  const imports = []
  for (const { key, value } of props.slice().reverse()) {
    if (!['renderSettingsPanel', 'renderQuickControls'].includes(key.name)) continue
    const Component = 'Folia_' + key.name
    imports.push(
      `const ${Component} = lazyFolia(() => import('./entry.tsx?controls').then(({default: entry}) => ({default: entry.${key.name}})))`,
    )
    code = code.slice(0, value.start) + `p => <${Component} {...p}/>` + code.slice(value.end)
  }
  return imports.length ? ["import {lazy as lazyFolia} from 'react'", ...imports, code].join('\n') : code
}

function standalone() {
  return {
    name: 'standalone-visualizer',
    enforce: 'pre',
    transform(code, id) {
      const file = relative(process.cwd(), id.split('?')[0]).replaceAll('\\', '/')
      // Linked dependencies can resolve outside the stage directory.
      const dependency = file.split('node_modules/').at(-1)
      // This page runs entirely in the browser. Remove just the RSC
      // prologue from the browser dependencies, keeping banners
      // and strict mode intact. All bundler diagnostics stay enabled.
      if (/^(?:react-window|framer-motion|lucide-react|@paper-design\/shaders-react)\//.test(dependency)) {
        const browser = code.replace(/^((?:\/\*[\s\S]*?\*\/\s*)?(?:"use strict";\s*)?)"use client";/, '$1')
        if (browser !== code) return { code: browser, map: null }
      }
      if (dependency.startsWith('@react-three/fiber/dist/') && code.includes('new THREE.Clock()')) {
        // Only the Fiber frame loop needs the Clock interface. Keep Three's
        // own modules unchanged and use its supported Timer in this browser.
        return (
          "import { frameClock } from '/frame-clock.mjs'\n" +
          code.replaceAll('new THREE.Clock()', 'frameClock(new THREE.Timer())')
        )
      }
      if (file === 'stroke-worker.ts' || file.endsWith('/monetBackground.worker.ts')) {
        if (id.endsWith('?cpu')) {
          // These two workers are single request/response functions. Build a
          // second entry point that returns their result on workerless engines.
          return code
            .replace('self.onmessage = ', 'export default ')
            .replaceAll('self.postMessage(', 'return (')
        }
        return code + "\nself.postMessage('ready')\n"
      }
      if (!file.startsWith('src/')) return
      if (adapters[file]) return adapters[file]
      if (file === 'src/components/visualizer/window/VisPlaygroundSettingsPanel.tsx')
        return typographyGroups(code)
      if (file === 'src/components/visualizer/window/FontPicker.tsx') {
        // Use the built-in file picker on all platforms. This frame never
        // asks the browser to enumerate the user's installed fonts.
        return code
          .replaceAll('(window as QueryLocalFontsWindow).queryLocalFonts', 'undefined')
          .replace('!canReadFonts && isMobileBrowser() && Boolean(onUpload)', 'true')
      }
      if (file === 'src/services/analysis/vocalEnvelope.ts') {
        // The owner stores the result. Retain Folia's in-memory lookup only.
        return (
          code.slice(0, code.indexOf('export const rememberVocalEnvelope')) +
          'export const rememberVocalEnvelope = keep'
        )
      }
      if (file === 'src/i18n/locales/zh-CN.ts') {
        // Ship the namespaces used by the player, not the unrelated app,
        // changelog, or settings for providers.
        const { program } = parseSync(file, code)
        const selected = program.body[0].declaration.expression.properties
          .filter(({ key }) => ['ui', 'notifications', 'status', 'theme', 'options'].includes(key.value))
          .map(({ start, end }) => code.slice(start, end))
        return 'export default {' + selected.join(',') + '}'
      }
      if (
        /\/backgrounds\/(nomand\/NomandBackgroundLayer|monet\/MonetBackgroundLayer|sora\/SoraBackground)\.tsx$/.test(
          file,
        ) &&
        !id.includes('?scene')
      ) {
        // The registry needs the cover selector immediately, but these other
        // shader programs are only used if that background is selected.
        const helper = code.match(/export const resolve(?:Monet|Nomand)SourceUrl = [\s\S]*?\n\);/)?.[0] ?? ''
        const module = file.split('/').pop()
        return `import React from 'react'
          ${helper}
          const Layer = React.lazy(() => import('./${module}?scene'))
          export default props => <React.Suspense fallback={null}><Layer {...props}/></React.Suspense>`
      }
      if (
        file.startsWith('src/components/visualizer/') &&
        file.endsWith('/entry.tsx') &&
        !id.includes('?controls')
      )
        return lazyControls(code, file)
      if (file === 'src/index.css') {
        // Scan only the shipped stage. The two Noto Serif weights are served
        // from the same origin, including when the desktop app is offline.
        return code
          .replace(
            '@import "tailwindcss";',
            '@import "tailwindcss" source(none);\n@source "./components/visualizer";\n@source "./components/modal/settings/kit";\n@source "./components/shared";',
          )
          .replaceAll(
            'https://cdn.jsdmirror.cn/npm/@fontsource/noto-serif-sc@5.2.9/',
            '../node_modules/@fontsource/noto-serif-sc/',
          )
      }
      if (file === 'src/components/visualizer/fontStrokes/useStrokeWriteSource.ts') {
        return (
          "import {usePausedStrokeRevision} from '/strokes.ts'\n" +
          code
            .replace('const fontKey =', 'const revision = usePausedStrokeRevision(enabled); const fontKey =')
            .replace('[enabled, fontKey, lines]', '[enabled, fontKey, lines, revision]')
        )
      }
      if (
        file === 'src/components/visualizer/GlowWord.tsx' ||
        file === 'src/components/visualizer/partita/PartitaChunk.tsx'
      ) {
        // A paused media element has no next tick to initialise newly mounted
        // letters. Reuse the original callback once without advancing the song.
        const times = file.endsWith('GlowWord.tsx')
          ? 'word.startTime, activeEndTime'
          : 'chunkStartTime, chunkEndTime'
        return code.replace(
          /useMotionValueEvent\(currentTime, 'change', \(latest: number\) => \{([\s\S]*?)\n    \}\);/,
          'const syncStatus = (latest: number) => {$1\n    };\n' +
            "    useMotionValueEvent(currentTime, 'change', syncStatus);\n" +
            '    React.useLayoutEffect(() => syncStatus(currentTime.get()), [currentTime, ' +
            times +
            ', renderProfile.wordLookahead]);',
        )
      }
      if (
        file === 'src/components/visualizer/partita/VisualizerPartita.tsx' ||
        file === 'src/components/visualizer/classic/Visualizer.tsx'
      ) {
        // Fades run in wall time. Convert their lead to media time, as for
        // the line entrance. While paused, hide any unplayed word again.
        return code.replace(
          'const activeLineContainerMotion =',
          'if (activeLineRenderProfile) activeLineRenderProfile.wordLookahead *= props.paused ? 0 : (props.playbackRate ?? 1);\n' +
            '    const activeLineContainerMotion =',
        )
      }
      if (file === 'src/components/visualizer/cadenza/VisualizerCadenza.tsx') {
        return code
          .replace(
            'byStatus[getWordStatus(time, lineTiming, placement.word)]',
            "byStatus[props.paused && time < placement.word.startTime ? 'waiting' : getWordStatus(time, lineTiming, placement.word)]",
          )
          .replace('}, [\n        audioPower,', '}, [\n        props.paused,\n        audioPower,')
      }
      if (file === 'src/components/visualizer/tilt/VisualizerTilt.tsx') {
        // Give the first segment the same 250 ms entrance as subsequent
        // segments. Keep the per-character pulse on its original clock.
        return code.replace('latest < activeLine.startTime - 0.1', 'latest < activeLine.startTime - 0.25')
      }
      if (file === 'src/components/visualizer/cadenza/cadenzaEnvelopes.ts') {
        // Begin clearing the line blur while the first word enters. Retain
        // the native curve, word status, pass and exit times.
        return code.replace('line.startTime - preEnter', 'line.startTime - 2 * preEnter')
      }
      if (file === 'src/utils/lyrics/parserCore.ts') {
        // The sandbox already has a DOMParser for TTML. Keep the upstream
        // key assignment for both prefixed and unkeyed lyric lines.
        return code.replace("import { DOMParser } from '@xmldom/xmldom';", '')
      }
      if (file === 'src/components/visualizer/tune/display.ts') {
        // The pixel grid stores character codes, intensity and accent flags.
        // Upload its bytes without premultiplying the data on every frame.
        return code.replace('resource: grid.data,', "resource: grid.data, alphaMode: 'no-premultiply-alpha',")
      }
      if (file === 'src/components/visualizer/monet/monetBackgroundPipeline.ts') {
        // The script-only sandbox can run its own blob worker but cannot
        // construct a Worker with the host's HTTP origin.
        return (
          "import {StageWorker} from '/stage-worker.ts'\nimport BackgroundWorker from './monetBackground.worker.ts?worker&inline'\n" +
          code.replace(
            "new Worker(new URL('./monetBackground.worker.ts', import.meta.url), { type: 'module' })",
            "new StageWorker(() => new BackgroundWorker(), () => import('./monetBackground.worker.ts?cpu'))",
          )
        )
      }
      if (file === 'src/components/visualizer/pixi/loadPixi.ts') {
        return code.replace("await import('pixi.js')", "await import('../../../../pixi')")
      }
      if (file === 'src/services/lucideIconResolver.ts') {
        return code.replace("import('lucide-react/dynamicIconImports')", "import('../../icons')")
      }
      if (file === 'src/components/visualizer/sonnet/VisualizerSonnet.tsx') {
        return code.replace(
          "import { useFoliumTunings } from '@/mods/folium/registries/tunings';",
          'const noMods = {}; const useFoliumTunings = () => noMods;',
        )
      }
    },
  }
}

// Build the optional, local-only analysis worker separately. It never loads
// React, the visualizer, a player store or any of the Electron bridges.
const analysis = {
  plugins: [
    {
      name: 'standalone-analysis',
      enforce: 'pre',
      transform(code, id) {
        const file = relative(process.cwd(), id).replaceAll('\\', '/')
        if (file === 'src/services/analysis/beatThisGpu.ts') return "export * from '/analysis-gpu.ts'"
        if (file === 'src/services/analysis/beatThis.ts') {
          return code.replace(
            /export const canRunBeatThis = [\s\S]*?\n\};/,
            'export const canRunBeatThis = () => !!navigator.gpu',
          )
        }
        if (file === 'src/services/analysis/modelAvailability.ts')
          return 'export const modelCanRun = () => true, noteModelFailed = () => {}'
        if (file === 'src/services/db.ts')
          return 'export const getFromCache = () => null, saveToCache = () => {}'
      },
    },
  ],
  build: {
    emptyOutDir: false,
    copyPublicDir: false,
    target: 'es2022',
    lib: { entry: 'analysis.ts', formats: ['iife'], name: 'FoliaAnalysis', fileName: () => 'analysis.js' },
  },
}
export default defineConfig(({ mode }) =>
  mode === 'analysis'
    ? analysis
    : {
        // Both the static page and the Mac document preview share these assets.
        base: '/folia-stage/',
        resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
        plugins: [
          standalone(),
          !existsSync('public/nebbia-strokes.json') && nebbiaStrokesPlugin(),
          {
            name: 'check-stage-chunks',
            generateBundle(_, bundle) {
              // Shared helpers may import each other at source level. A cycle
              // across output chunks can read an export before it is initialized.
              const active = new Set()
              const checked = new Set()
              function visit(file) {
                const chunk = bundle[file]
                if (chunk?.type !== 'chunk' || checked.has(file)) return
                if (active.has(file))
                  throw new Error('Circular stage imports: ' + [...active, file].join(' -> '))
                active.add(file)
                for (const id of chunk.imports) visit(id)
                active.delete(file)
                checked.add(file)
              }
              for (const file of Object.keys(bundle)) visit(file)
            },
          },
          {
            name: 'style-glyphs',
            generateBundle() {
              const root = 'src/components/visualizer'
              const symbols = readdirSync(root, { withFileTypes: true })
                .filter((entry) => entry.isDirectory())
                .flatMap(({ name }) => {
                  let source
                  try {
                    source = readFileSync(root + '/' + name + '/entry.tsx', 'utf8')
                  } catch (error) {
                    if (error.code === 'ENOENT') return []
                    throw error
                  }
                  const body = source.match(/glyph: \(\s*(?:<>)?([\s\S]*?)(?:<\/>)?\s*\),/)[1].trim()
                  if (/[{}]/.test(body)) throw new Error('Non-SVG glyph in ' + name)
                  return '<symbol viewBox="0 0 24 24" id="' + name + '">' + body + '</symbol>'
                })
              if (symbols.length !== 20) throw new Error('Incomplete style registry')
              this.emitFile({
                type: 'asset',
                fileName: 'glyphs.svg',
                source: '<svg xmlns="http://www.w3.org/2000/svg">' + symbols.join('\n') + '</svg>',
              })
            },
          },
        ],
        css: { postcss: { plugins: [tailwindcss()] } },
        // Inline classic workers can read their own blob: URLs in an opaque
        // document. Module workers would need a same-origin module graph.
        worker: { plugins: () => [standalone()], format: 'iife' },
        build: {
          target: 'es2022',
          // WebGL cannot sample a cross-origin image in the opaque sandbox.
          assetsInlineLimit: (file) => file.endsWith('nebbiaRaindrop.png') || undefined,
          // Keep Three's core and renderer independently cacheable. Both remain
          // lazy and are only needed by the 3D modes.
          rolldownOptions: {
            output: {
              codeSplitting: {
                groups: [
                  { name: 'motion', test: /[\\/](?:framer-motion|motion-dom|motion-utils)[\\/]/ },
                  { name: 'three-core', test: /[\\/]three[\\/]build[\\/]three\.core\.js$/ },
                  sharedStartup(),
                ],
              },
            },
          },
          license: { fileName: 'dependencies.txt' },
        },
      },
)
