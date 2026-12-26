// A 256 x 144 visible surface, sampled once offline, covers the source plate.
// Join each pair of rows with degenerate triangles for a single indexed draw.
export const reliefWidth = 256
export const reliefHeight = 144
let indices
export function reliefStrip() {
  if (indices) return indices
  const width = reliefWidth
  const rows = reliefHeight - 1
  indices = new Uint16Array(2 * (width * rows + rows - 1))
  let n = 0
  for (let row = 0; row < rows; row++) {
    if (row > 0) indices[n++] = row * width
    for (let col = 0; col < width; col++) {
      indices[n++] = row * width + col
      indices[n++] = (row + 1) * width + col
    }
    if (row + 1 < rows) indices[n++] = (row + 2) * width - 1
  }
  return indices
}

export async function readRelief(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Missing wallpaper relief: ' + url)
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength !== reliefWidth * reliefHeight * 2)
    throw new Error('Incomplete wallpaper relief: ' + url)
  return new Uint16Array(bytes)
}

export function createRelief(gl) {
  const faces = reliefStrip()
  const vao = gl.createVertexArray()
  const vertices = gl.createBuffer()
  const topology = gl.createBuffer()
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, topology)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, faces, gl.STATIC_DRAW)
  gl.bindBuffer(gl.ARRAY_BUFFER, vertices)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 1, gl.UNSIGNED_SHORT, true, 0, 0)
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)
  return {
    load(geometry) {
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices)
      gl.bufferData(gl.ARRAY_BUFFER, geometry, gl.STATIC_DRAW)
      gl.bindBuffer(gl.ARRAY_BUFFER, null)
    },
    draw() {
      gl.enable(gl.DEPTH_TEST)
      gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT)
      gl.bindVertexArray(vao)
      gl.drawElements(gl.TRIANGLE_STRIP, faces.length, gl.UNSIGNED_SHORT, 0)
      gl.bindVertexArray(null)
      gl.disable(gl.DEPTH_TEST)
    },
    dispose() {
      gl.deleteBuffer(vertices)
      gl.deleteBuffer(topology)
      gl.deleteVertexArray(vao)
    },
  }
}
