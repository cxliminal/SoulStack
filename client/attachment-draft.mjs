import { useRef, useState } from 'react'
import { mergeAttachmentBatch } from '../shared/attachments.mjs'

// Each operation closes over its originating draft. A slow folder read or upload
// finishing after a thread switch must not modify the new composer's files.
export function useAttachmentDraft(key = 'default') {
  const [drafts, setDrafts] = useState(() => new Map())
  const inProgress = useRef(new Map())
  const empty = { items: [], reading: false, error: '', progress: null }
  const draft = drafts.get(key) || empty
  function patch(changes, target = key) {
    setDrafts((all) => {
      const next = new Map(all)
      const previous = all.get(target) || empty
      const value = { ...previous, ...(typeof changes === 'function' ? changes(previous) : changes) }
      if (value.items.length || value.error || value.reading || value.progress != null) next.set(target, value)
      else next.delete(target)
      return next
    })
  }
  function forget(id) {
    inProgress.current.delete(id)
    setDrafts((all) => {
      const next = new Map(all)
      next.delete(id)
      return next
    })
  }
  async function add(source, options = {}) {
    if (inProgress.current.has(key)) return
    const job = Symbol()
    inProgress.current.set(key, job)
    patch({ error: '', reading: true })
    try {
      const incoming = await source
      if (inProgress.current.get(key) !== job) return
      patch(({ items }) => {
        try {
          return { items: mergeAttachmentBatch(items, incoming, options), reading: false }
        } catch (error) {
          return { error: error.message, reading: false }
        }
      })
    } catch (error) {
      if (inProgress.current.get(key) === job)
        patch({
          error: error.name === 'Error' ? error.message : '文件读取失败，请检查权限后重试。',
          reading: false,
        })
    } finally {
      if (inProgress.current.get(key) === job) inProgress.current.delete(key)
    }
  }
  function remove(group, target = key) {
    patch(({ items }) => ({ items: items.filter((item) => !group.includes(item)), error: '' }), target)
  }
  // Transfer just the submitted batch from the Today composer to its new
  // thread. Progress, recovery and cleanup must follow the same thread.
  function moveTo(target, group) {
    remove(group)
    patch({ items: group }, target)
  }
  return {
    ...draft,
    hasDrafts: [...drafts.values()].some((entry) => entry.items.length > 0 || entry.reading || entry.progress != null),
    add,
    remove,
    moveTo,
    forget,
    setError: (error) => patch({ error }),
    setProgress: (progress, target) => patch({ progress }, target),
  }
}

export function multipart(payload, items) {
  if (!items.length) throw new Error('请先添加附件。')
  const form = new FormData()
  form.append('payload', JSON.stringify({ ...payload, paths: items.map((item) => item.path) }))
  items.forEach(({ file }, i) => form.append('files', file, 'part-' + i))
  return form
}

export function uploadFiles(route, payload, items, onProgress, onUploaded) {
  const form = multipart(payload, items)
  const checkMessage = route === 'focus/review' ? '请检查专注记录后重试。' : route === 'records' ? '请检查待办详情后重试。' : '请检查对话记录后重试。'
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/' + route)
    xhr.setRequestHeader('X-Soul-Stack', 'local')
    xhr.responseType = 'json'
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.floor((100 * e.loaded) / e.total))
    }
    xhr.upload.onload = () => {
      onProgress(100)
      onUploaded?.()
    }
    xhr.onerror = xhr.onabort = () => reject(new Error('上传中断，' + checkMessage))
    xhr.onload = () => {
      const valid =
        route === 'focus/review' ? xhr.response?.review?.version : route === 'records'
          ? xhr.response?.receipt?.id
          : route.startsWith('tasks/')
            ? xhr.response?.taskId
            : xhr.response?.id
      if (xhr.status === 200 && valid) resolve(xhr.response)
      else
        reject(
          Object.assign(new Error(xhr.response?.error || '没有收到有效回执，' + checkMessage), {
            status: xhr.status >= 400 ? xhr.status : undefined,
          }),
        )
    }
    onProgress(0)
    xhr.send(form)
  })
}
