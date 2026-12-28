// The isolated Folia page has no localStorage or IndexedDB access. This
// channel exposes only its own preferences, pictures and fonts, never our DB.
const preferences = 'soulstack.folia.tunings.v1'
const store = 'images'

export function readTunings() {
  try {
    const values = JSON.parse(localStorage.getItem(preferences))
    if (values && typeof values === 'object' && !Array.isArray(values)) return values
  } catch {}
  return {}
}

export function saveTuning(key, value) {
  if (typeof key !== 'string' || !/^(?:[a-zA-Z]{1,32}Tuning|common)$/.test(key)) return
  try {
    const json = JSON.stringify({ ...readTunings(), [key]: value })
    if (json.length <= 512 * 1024) localStorage.setItem(preferences, json)
  } catch {}
}

let opening
function openImages() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('soulstack.folia.images', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(store)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        opening = null
        db.close()
      }
      db.onclose = () => {
        opening = null
      }
      resolve(db)
    }
  }).catch((error) => {
    opening = null
    throw error
  })
  return opening
}

const allowed = new Set([
  'cappella_custom_emoji_pack',
  'cappella_custom_avatar',
  'monet_background_image',
  'monet_portrait_image',
])
// WebKit can reject File-backed Blobs at IndexedDB commit time, notably
// after an upload crosses the sandbox's MessagePort. Persist plain bytes
// and restore the Blob shape expected by Folia. Read older records as-is.
async function storeImage({ blob, ...metadata }) {
  return { ...metadata, imageBytes: await blob.arrayBuffer(), imageType: blob.type }
}
function restoreImage(image) {
  if (!(image?.imageBytes instanceof ArrayBuffer)) return image
  const { imageBytes, imageType, ...metadata } = image
  return { ...metadata, blob: new Blob([imageBytes], { type: imageType }) }
}
// Only these two font slots cross the bridge. The renderer has already
// decoded the font with FontFace and sends plain bytes, never a path or URL.
function fontFile(record) {
  const { name, bytes } = record || {}
  if (
    typeof name !== 'string' ||
    name.length > 255 ||
    !(bytes instanceof ArrayBuffer) ||
    bytes.byteLength < 12 ||
    bytes.byteLength > 32 * 1024 * 1024
  )
    throw new Error('Invalid Folia font')
  const header = new DataView(bytes).getUint32(0)
  if (![0x00010000, 0x4f54544f, 0x774f4646, 0x774f4632, 0x74727565].includes(header))
    throw new Error('Unrecognized font file')
  return { name, bytes }
}

export async function stageAsset({ op, key, value }) {
  const font = key === 'lyrics_custom_font' || key === 'subtitle_custom_font'
  if (
    !font &&
    (typeof key !== 'string' || !(allowed.has(key) || /^tempera_layer_image_.{1,512}$/u.test(key)))
  )
    throw new Error('Unknown Folia asset')
  if (!['get', 'put', 'delete'].includes(op)) throw new Error('Unknown asset operation')
  if (op === 'put' && font) value = fontFile(value)
  if (op === 'put' && !font) {
    const images = Array.isArray(value) ? value : [value]
    if (
      !images.every(
        (image) =>
          image?.blob instanceof Blob &&
          typeof image.name === 'string' &&
          (!image.blob.type || image.blob.type.startsWith('image/')),
      )
    )
      throw new Error('Expected an image')
    const stored = await Promise.all(images.map(storeImage))
    value = Array.isArray(value) ? stored : stored[0]
  }
  const db = await openImages()
  const result = await new Promise((resolve, reject) => {
    const transaction = db.transaction(store, op === 'get' ? 'readonly' : 'readwrite')
    const library = transaction.objectStore(store)
    const request =
      op === 'put' ? library.put(value, key) : op === 'get' ? library.get(key) : library.delete(key)
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error)
  })
  if (op === 'get' && font) return result && fontFile(result)
  if (op === 'get') return Array.isArray(result) ? result.map(restoreImage) : restoreImage(result)
}
