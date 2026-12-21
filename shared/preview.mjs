// Keep active web formats out of the media allowlist. Even SVG is source text.
const media = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  m4b: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  weba: 'audio/webm',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  apng: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  pdf: 'application/pdf',
}
const text = new Set(
  `txt text md mdx markdown org rst log csv tsv json jsonc jsonl ndjson geojson yaml yml
  xml html htm xhtml svg sql ini cfg conf toml properties env tex srt vtt ass ics vcf
  js jsx cjs mjs ts tsx vue svelte css less sass scss py pyw rb go rs c cpp cxx h hpp cc java kt kts cs
  sh zsh bash bat ps1 fish php lua swift m mm r dart scala pl pm ex exs elixir graphql proto diff patch
  ipynb lock gitignore dockerignore docx xlsx pptx`.split(/\s+/),
)

export function previewMime(path) {
  if (typeof path !== 'string' || !path) return null
  const name = path.split('/').at(-1).toLowerCase()
  const dot = name.lastIndexOf('.')
  const ext = name.slice(dot + 1)
  if (dot > 0 && Object.hasOwn(media, ext)) return media[ext]
  return dot < 0 || text.has(ext) ? 'text/plain' : null
}

export function previewKind(path) {
  const mime = previewMime(path)
  if (mime === 'application/pdf') return 'pdf'
  return mime?.split('/')[0] ?? null
}

export function needsPreviewConversion(path) {
  return ['text/plain', 'image/heic', 'image/heif', 'image/tiff'].includes(previewMime(path))
}
