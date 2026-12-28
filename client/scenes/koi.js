import { createShoal } from './koi-paths'
import { koiMesh } from './koi-mesh'
import vertex from './koi.vert?raw'
import fragment from './koi.frag?raw'

// Draw the meshes into three premultiplied tiles. That gives the water pass
// both an antialiased silhouette and a soft shadow of the actual moving fins,
// without a second full-screen colour/depth buffer.
export function createKoi(gl, lake, skin, compile, texture) {
  const program = compile(gl, 'koi', vertex, fragment)
  const spine = gl.getUniformLocation(program, 'spine[0]')
  const swim = gl.getUniformLocation(program, 'swim')
  const fins = gl.getUniformLocation(program, 'fins')
  const variety = gl.getUniformLocation(program, 'variety')
  const positions = gl.getUniformLocation(lake, 'shoal[0]')
  const ripples = gl.getUniformLocation(lake, 'ripples[0]')
  const directions = gl.getUniformLocation(lake, 'directions[0]')
  const { vertices, indices } = koiMesh()
  const vao = gl.createVertexArray()
  const buffer = gl.createBuffer()
  const topology = gl.createBuffer()
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, topology)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)
  for (const [index, count, offset] of [
    [0, 3, 0],
    [1, 3, 3],
    [2, 2, 6],
    [3, 2, 8],
  ]) {
    gl.enableVertexAttribArray(index)
    gl.vertexAttribPointer(index, count, gl.FLOAT, false, 40, offset * 4)
  }
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)
  gl.useProgram(program)
  gl.uniform1i(gl.getUniformLocation(program, 'scales'), 3)
  gl.useProgram(lake)
  const paint = texture(gl, 3, gl.CLAMP_TO_EDGE)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, skin)
  } finally {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  }
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  const size = 512
  const atlas = texture(gl, 2, gl.CLAMP_TO_EDGE)
  gl.texStorage2D(gl.TEXTURE_2D, 7, gl.RGBA8, 3 * size, size)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  const depth = gl.createRenderbuffer()
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth)
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, 3 * size, size)
  gl.bindRenderbuffer(gl.RENDERBUFFER, null)
  const target = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, target)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, atlas, 0)
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)

  const shoal = createShoal()
  return {
    draw(seconds, width, height) {
      shoal.update(seconds, width / height)
      gl.useProgram(program)
      gl.bindFramebuffer(gl.FRAMEBUFFER, target)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.enable(gl.DEPTH_TEST)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.bindVertexArray(vao)
      for (let i = 0; i < 3; i++) {
        const fish = shoal.poses[i]
        gl.viewport(i * size, 0, size, size)
        gl.uniform4fv(spine, fish.bones)
        gl.uniform4f(swim, fish.scull, fish.effort, fish.turn, fish.fin)
        gl.uniform2f(fins, fish.brake, fish.flex)
        gl.uniform1f(variety, i)
        gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0)
      }
      gl.bindVertexArray(null)
      gl.disable(gl.BLEND)
      gl.disable(gl.DEPTH_TEST)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.activeTexture(gl.TEXTURE2)
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.viewport(0, 0, width, height)
      gl.useProgram(lake)
      gl.uniform4fv(positions, shoal.fish)
      gl.uniform4fv(ripples, shoal.wakes)
      gl.uniform2fv(directions, shoal.directions)
    },
    dispose() {
      gl.deleteProgram(program)
      gl.deleteVertexArray(vao)
      gl.deleteBuffer(buffer)
      gl.deleteBuffer(topology)
      gl.deleteFramebuffer(target)
      gl.deleteRenderbuffer(depth)
      gl.deleteTexture(atlas)
      gl.deleteTexture(paint)
    },
  }
}
