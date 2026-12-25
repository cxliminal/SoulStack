import { decodedPoster, scenes, sceneBounds } from './catalog'
import vertex from './screen.glsl?raw'
import common from './common.glsl?raw'

const fragments = import.meta.glob(['./*.glsl', '!./common.glsl', '!./screen.glsl'], {
  query: '?raw',
  import: 'default',
  eager: true,
})

function noiseTable() {
  const bytes = new Uint8Array(256 * 256 * 4)
  let n = 57687
  for (let i = 0; i < bytes.length; i++) {
    n = (Math.imul(1664525, n) + 1013904223) | 0
    bytes[i] = n >>> 24
  }
  return bytes
}

function shader(gl, type, src) {
  const object = gl.createShader(type)
  gl.shaderSource(object, src)
  gl.compileShader(object)
  return object
}
function link(gl, id) {
  const program = gl.createProgram()
  const vs = shader(gl, gl.VERTEX_SHADER, vertex)
  const fs = shader(gl, gl.FRAGMENT_SHADER, common + '\n' + fragments['./' + id + '.glsl'])
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getShaderInfoLog(fs) || gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error(id + ' · ' + log)
  }
  return program
}

function texture(gl, index, wrap) {
  const tex = gl.createTexture()
  gl.activeTexture(gl.TEXTURE0 + index)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  return tex
}

// Compile only the selected scene. A single quad, one photo and one tiny
// tile of repeatable noise are shared by every scene, including the gallery.
export function createStage(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    depth: false,
    antialias: false,
    stencil: false,
    powerPreference: 'low-power',
  })
  if (!gl) return null
  const tile = texture(gl, 1, gl.REPEAT)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, noiseTable())
  const paint = texture(gl, 0, gl.CLAMP_TO_EDGE)
  let program, time, size, bounds, cinema, filmMix, photo, selected
  return {
    mount(id, image) {
      if (id !== selected) {
        const next = link(gl, id)
        gl.deleteProgram(program || null)
        program = next
        gl.useProgram(program)
        time = gl.getUniformLocation(program, 't')
        size = gl.getUniformLocation(program, 'canvas')
        bounds = gl.getUniformLocation(program, 'crop')
        cinema = gl.getUniformLocation(program, 'cinema')
        filmMix = gl.getUniformLocation(program, 'filmMix')
        gl.uniform1i(gl.getUniformLocation(program, 'seeds'), 1)
        gl.uniform1i(gl.getUniformLocation(program, 'paint'), 0)
        gl.uniform4fv(cinema, scenes[id].cinema || [1, 0.25, 0.2, 0.2])
        gl.uniform1f(filmMix, scenes[id].film ?? 0.8)
      }
      selected = id
      photo = image
      if (photo) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photo)
    },
    resize(width, height) {
      if (!selected) return
      canvas.width = Math.round(width)
      canvas.height = Math.round(height)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform2f(size, canvas.width, canvas.height)
      if (photo) gl.uniform4fv(bounds, sceneBounds(canvas, photo, selected))
    },
    frame(seconds) {
      if (!selected) return
      gl.uniform1f(time, seconds)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    },
    dispose() {
      if (program) gl.deleteProgram(program)
      gl.deleteTexture(tile)
      gl.deleteTexture(paint)
    },
  }
}
export async function sceneImage(id) {
  return scenes[id].source ? decodedPoster(id) : null
}
