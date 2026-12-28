import { defineConfig } from 'vite'
import { clientAssets } from './scripts/client-assets.mjs'

// Lucide ships an RSC boundary after "use strict". This entry is browser
// only. Preserve strict mode, line numbers and all other build diagnostics.
const browserIcons = {
  name: 'soulstack-browser-icons',
  apply: 'build',
  transform: {
    filter: { id: /\/node_modules\/lucide-react\/dist\/esm\/.*\.mjs$/, code: /"use client";/ },
    handler(code) {
      const browser = code.replace(/^("use strict";\r?\n)?"use client";/, '$1')
      if (browser !== code) return { code: browser, map: null }
    },
  },
}

export default defineConfig({
  plugins: [browserIcons, clientAssets()],
  // Folia has its own HTML entry and lockfile. Root development servers
  // should discover dependencies from the workspace application alone.
  optimizeDeps: { entries: ['index.html'] },
  build: {
    manifest: true,
    copyPublicDir: false, // clientAssets copies static media with copy-on-write support.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules\/(react|react-dom|scheduler)\//, priority: 50 },
            // The dock needs only a subset of the icons. Keep these stable across
            // page changes, share icons used on several routes and let each
            // feature keep its own single-use icons.
            { name: 'icons', test: /node_modules\/lucide-react\//, tags: ['$initial'], priority: 45 },
            { name: 'feature-icons', test: /node_modules\/lucide-react\//, minShareCount: 2, priority: 40 },
            // Small wall-clock helpers used together on Today.
            { name: 'reminder-time', test: /\/shared\/(?:quiet-hours|reminder-views|clock-minute)\.mjs$/ },
            { name: 'dates', test: /node_modules\/luxon\// },
            // Share only the editor core. Load Markdown grammars with the
            // notebook and the SQL grammar with the database workspace.
            {
              name: 'editor-core',
              test: /node_modules\/(?:@codemirror\/(?!lang-)|@lezer\/(?:common|highlight|lr)\/)/,
            },
          ],
        },
      },
    },
  },
})
