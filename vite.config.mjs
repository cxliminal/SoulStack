import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    rolldownOptions: {
      onLog(level, log, forward) {
        // This entry only runs in the browser. RSC module boundaries in
        // icon and motion libraries need no server/client split here.
        if (
          log.code === 'MODULE_LEVEL_DIRECTIVE' &&
          log.message.includes('"use client"') &&
          /node_modules\/(framer-motion|lucide-react)\//.test(log.id)
        )
          return
        forward(level, log)
      },
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules\/(react|react-dom|scheduler)\//, priority: 50 },
            { name: 'icons', test: /node_modules\/lucide-react\//, priority: 40 },
            {
              name: 'motion',
              test: /node_modules\/(motion|framer-motion|motion-dom|motion-utils)\//,
              priority: 30,
            },
            { name: 'dates', test: /node_modules\/(luxon|solarlunar)\// },
            // Share only the editor core. Load Markdown grammars with the
            // notebook and the SQL grammar with the database workspace.
            {
              name: 'editor-core',
              test: /node_modules\/(?:@codemirror\/(?!lang-)|@lezer\/(?:common|highlight|lr)\/)/,
            },
            { name: 'sql-format', test: /node_modules\/sql-formatter\// },
          ],
        },
      },
    },
  },
})
