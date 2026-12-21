export async function upload(route, files, signal) {
  const form = new FormData()
  const paths = files.map((f) => f.webkitRelativePath?.split('/').slice(1).join('/') || f.name)
  form.append('payload', JSON.stringify({ paths }))
  for (const f of files) form.append('files', f)
  const response = await fetch('/api/notes/' + route, {
    method: 'POST',
    headers: { 'X-Soul-Stack': 'local' },
    body: form,
    signal,
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}
