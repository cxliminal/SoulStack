import { useEffect, useState } from 'react'
import { api } from './common'

export function useRelatedNotes(route) {
  const [items, setItems] = useState([])
  const [error, setError] = useState('')
  useEffect(() => {
    let controller
    const load = () => {
      controller?.abort()
      const request = new AbortController()
      controller = request
      api('notes/relations/list?route=' + encodeURIComponent(route), null, { signal: request.signal })
        .then((rows) => {
          if (!request.signal.aborted) {
            setItems(rows)
            setError('')
          }
        })
        .catch((e) => {
          if (!request.signal.aborted) setError(e.message)
        })
    }
    setItems([])
    load()
    window.addEventListener('soulstack:note-links', load)
    window.addEventListener('focus', load)
    return () => {
      controller?.abort()
      window.removeEventListener('soulstack:note-links', load)
      window.removeEventListener('focus', load)
    }
  }, [route])
  return { items, error }
}
