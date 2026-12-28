/* The stage runs without storage privileges. Delegate only Folia artwork and font records
   to the host, never the user's audio library or a general file interface. */
import { useEffect } from 'react'
import { useVisualizerAssetStore } from './src/stores/useVisualizerAssetStore'
import { getCustomCappellaAvatar } from './src/services/cappellaAvatarPack'
import { getCustomCappellaEmojiPack } from './src/services/cappellaEmojiPack'
import { getMonetPortraitImage } from './src/services/monetPortraitImage'
import { getMonetBackgroundImage } from './src/services/monetBackgroundImage'
import { createSafeObjectUrl } from './src/utils/blobGuards'
import { setStatusMessage } from './src/stores/useStatusMessageStore'

let bridge: MessagePort
let serial = 0
const pending = new Map<number, (result: unknown, ok: boolean) => void>()
export function connectAssets(host: MessagePort) {
  bridge = host
  bridge.addEventListener('message', ({ data }) => {
    if (data?.type === 'imageResult') pending.get(data.id)?.(data.value, data.ok)
  })
}

function request(op: string, key: string, value?: unknown) {
  if (!bridge) return Promise.resolve(null)
  const id = ++serial
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(null, false), 12000)
    function finish(result: unknown, ok: boolean) {
      pending.delete(id)
      clearTimeout(timeout)
      if (ok || op === 'get') resolve(result)
      else {
        setStatusMessage({ type: 'error', text: '文件未能保存，请检查浏览器存储空间。' })
        reject(new Error('Asset could not be saved'))
      }
    }
    pending.set(id, finish)
    bridge.postMessage({ type: 'image', op, key, id, value })
  })
}

export const getFromCache = (key: string) => request('get', key)
export const saveToCache = (key: string, value: unknown) => request('put', key, value)
export const removeFromCache = (key: string) => request('delete', key)

type Picture = { id: string; name: string; blob: Blob }
type Image = { id: string; name: string; url: string }
function usePictures(records: Picture[] | Picture | null, apply: (images: Image[]) => void) {
  useEffect(() => {
    const images = (Array.isArray(records) ? records : records ? [records] : []).flatMap(
      ({ id, name, blob }) => {
        const url = createSafeObjectUrl(blob)
        return url ? [{ id, name, url }] : []
      },
    )
    apply(images)
    return () => images.forEach((image) => URL.revokeObjectURL(image.url))
  }, [records])
}
export function useAssets() {
  const s = useVisualizerAssetStore()
  const connected = !!bridge
  useEffect(() => {
    // The first preferences message may arrive before this effect runs.
    // Use the value from the render, so each document restores only once.
    if (!connected) return
    let live = true
    const restore = async <T>(read: () => Promise<T>, apply: (value: T) => void) => {
      const value = await read()
      if (live && value) apply(value)
    }
    void restore(getCustomCappellaAvatar, s.setStoredCappellaAvatarPack)
    void restore(getCustomCappellaEmojiPack, s.setStoredCappellaEmojiPack)
    void restore(getMonetBackgroundImage, s.setStoredMonetBackgroundImage)
    void restore(getMonetPortraitImage, s.setStoredMonetPortraitImage)
    return () => {
      live = false
    }
  }, [connected])
  usePictures(s.storedCappellaEmojiPack, s.setCappellaCustomEmojiImages)
  usePictures(s.storedCappellaAvatarPack, s.setCappellaCustomAvatarImages)
  usePictures(s.storedMonetBackgroundImage, (images) => s.setMonetBackgroundImage(images[0] ?? null))
  usePictures(s.storedMonetPortraitImage, (images) => s.setMonetPortraitImage(images[0] ?? null))
}
