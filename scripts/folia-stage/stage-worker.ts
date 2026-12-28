/* Some WebKit builds reject even a local blob worker in a sandbox. Wait
   for a ready signal before transferring the one bitmap or font raster in
   flight. In that case run the same pure job locally, at an idle turn. */
type Task = (event: { data: unknown }) => unknown | Promise<unknown>

export class StageWorker {
  private worker?: Worker
  private ready: Promise<void>
  private disposed = false
  onmessage?: (event: { data: any }) => void
  onerror?: () => void
  constructor(
    start: () => Worker,
    private fallback: () => Promise<{ default: Task }>,
  ) {
    this.ready = new Promise((resolve) => {
      let started = false
      let timer: ReturnType<typeof setTimeout>
      const stop = () => {
        clearTimeout(timer)
        this.worker?.terminate()
        this.worker = undefined
        resolve()
      }
      timer = setTimeout(stop, 2000)
      try {
        this.worker = start()
        this.worker.onmessage = (event) => {
          if (started) {
            this.onmessage?.(event)
            return
          }
          if (event.data !== 'ready') return
          clearTimeout(timer)
          started = true
          resolve()
        }
        this.worker.onerror = (event) => {
          event.preventDefault()
          stop()
          if (started) this.onerror?.()
        }
      } catch {
        stop()
      }
    })
  }
  postMessage(data: unknown, options: Transferable[] | StructuredSerializeOptions) {
    void this.ready
      .then(async () => {
        if (this.disposed) return
        if (this.worker) {
          if (Array.isArray(options)) this.worker.postMessage(data, options)
          else this.worker.postMessage(data, options)
          return
        }
        const { default: compute } = await this.fallback()
        if (!this.disposed) this.onmessage?.({ data: await compute({ data }) })
      })
      .catch(() => this.onerror?.())
  }
  terminate() {
    this.disposed = true
    this.worker?.terminate()
  }
}
