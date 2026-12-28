// React Three Fiber 9 advances its clock once per frame and can take over
// elapsedTime when the loop is manual. Three's Timer separates update and
// read, so keep the elapsed counter writable and reset between loop modes.
export function frameClock(timer) {
  return {
    elapsedTime: 0,
    autoStart: true,
    running: false,
    start() {
      timer.reset()
      this.elapsedTime = 0
      this.running = true
    },
    stop() {
      this.getDelta()
      this.running = false
      this.autoStart = false
    },
    getDelta() {
      if (!this.running) {
        if (this.autoStart) this.start()
        return 0
      }
      timer.update()
      const delta = timer.getDelta()
      this.elapsedTime += delta
      return delta
    },
    getElapsedTime() {
      this.getDelta()
      return this.elapsedTime
    },
  }
}
