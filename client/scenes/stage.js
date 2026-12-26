import { poster, decodedPoster, scenes, sceneBounds } from './catalog'
import { koiPaths } from './koi-paths'
import vertex from './screen.glsl?raw'
import reliefVertex from './relief.vert?raw'
import { createRelief, readRelief } from './relief'
import common from './common.glsl?raw'
import atmosphere from './atmosphere.glsl?raw'

const fragments = import.meta.glob(['./*.glsl', '!./common.glsl', '!./screen.glsl', '!./atmosphere.glsl'], {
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

function link(gl, key) {
  const fragment = fragments['./' + key + '.glsl']
  if (!fragment) throw new Error('Missing wallpaper renderer: ' + key)
  const program = gl.createProgram()
  const vs = shader(gl, gl.VERTEX_SHADER, key === 'zodiac3d' ? reliefVertex : vertex)
  const environment = key === 'zodiac3d' || key === 'cinema' ? atmosphere : ''
  const fs = shader(gl, gl.FRAGMENT_SHADER, [common, environment, fragment].join('\n'))
  try {
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getShaderInfoLog(fs) || gl.getShaderInfoLog(vs) || gl.getProgramInfoLog(program)
      gl.deleteProgram(program)
      throw new Error(key + ' · ' + log)
    }
    return program
  } finally {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
  }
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

// Compile one shared program per scene family. Switching between two members
// only changes the plate and uniforms, without relinking their fragment shader.
export function createStage(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    depth: true,
    antialias: false,
    stencil: false,
    powerPreference: 'low-power',
  })
  if (!gl) return null
  const tile = texture(gl, 1, gl.REPEAT)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, noiseTable())
  const paint = texture(gl, 0, gl.CLAMP_TO_EDGE)
  const paths = new Float32Array(12)
  let program, renderer, time, size, bounds, shoal, photo, fish, relief, selected
  const uniform = (key) => gl.getUniformLocation(program, key)
  return {
    mount(id, image) {
      const scene = scenes[id]
      const key = scene.shader || (scene.params ? 'cinema' : id)
      if (key !== renderer) {
        const next = link(gl, key)
        if (program) gl.deleteProgram(program)
        program = next
        renderer = key
        gl.useProgram(program)
        time = uniform('t')
        size = uniform('canvas')
        bounds = uniform('crop')
        shoal = uniform('shoal[0]')
        gl.uniform1i(uniform('seeds'), 1)
        gl.uniform1i(uniform('paint'), 0)
        gl.uniform1i(uniform('fishTex'), 2)
      }
      if (selected !== id) {
        gl.uniform4fv(uniform('cinema'), scene.cinema || [1, 0.25, 0.2, 0.2])
        gl.uniform1f(uniform('filmMix'), scene.film ?? 0.8)
        gl.uniform4fv(uniform('sceneParams'), scene.params || [0, 0.2, 1, 0.5])
        gl.uniform4fv(uniform('sceneA'), scene.paletteA || [0.08, 0.12, 0.18, 1])
        gl.uniform4fv(uniform('sceneB'), scene.paletteB || [0.18, 0.28, 0.42, 1])
      }
      if (key === 'zodiac3d') {
        relief ||= createRelief(gl)
        relief.load(image.geometry)
      } else if (relief) {
        relief.dispose()
        relief = null
      }
      selected = id
      photo = image
      if (photo) {
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, paint)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photo)
      }
      if (image?.fish && !fish) {
        fish = texture(gl, 2, gl.CLAMP_TO_EDGE)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image.fish)
        } finally {
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        }
        // The silhouette moves at sub-pixel speeds. Mipmaps suppress scale
        // shimmer, especially in small gallery tiles and mobile viewports.
        gl.generateMipmap(gl.TEXTURE_2D)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      }
      if (fish && !image?.fish) {
        gl.deleteTexture(fish)
        fish = null
      }
    },
    resize(width, height) {
      if (!selected) return
      if (canvas.width !== Math.round(width)) canvas.width = Math.round(width)
      if (canvas.height !== Math.round(height)) canvas.height = Math.round(height)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform2f(size, canvas.width, canvas.height)
      if (photo) gl.uniform4fv(bounds, sceneBounds(canvas, photo, selected))
    },
    frame(seconds) {
      if (!selected) return
      if (shoal) gl.uniform4fv(shoal, koiPaths(seconds, canvas.width / canvas.height, paths))
      gl.uniform1f(time, seconds)
      if (relief) relief.draw()
      else gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    },
    dispose() {
      if (program) gl.deleteProgram(program)
      relief?.dispose()
      gl.deleteTexture(tile)
      gl.deleteTexture(paint)
      if (fish) gl.deleteTexture(fish)
    },
  }
}

let koiReady
function decodedKoi() {
  if (koiReady) return koiReady
  const koi = new Image()
  koi.src = '/scenes/koi-top.png'
  koiReady = koi
    .decode()
    .then(() => koi)
    .catch((error) => {
      koiReady = null
      throw error
    })
  return koiReady
}

export async function sceneImage(id, aspect) {
  if (!scenes[id].source) return null
  if (scenes[id].shader === 'zodiac3d') {
    const url = poster(id, aspect)
    const [image, geometry] = await Promise.all([
      decodedPoster(id, aspect),
      readRelief(url.replace(/\.jpg$/, '.bin')),
    ])
    image.geometry = geometry
    return image
  }
  if (id !== 'lake') return decodedPoster(id)
  const [image, fish] = await Promise.all([decodedPoster(id), decodedKoi()])
  image.fish = fish
  return image
}
