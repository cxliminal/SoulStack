import { decodedPoster, sceneBounds } from './scenes/catalog'
import { useEffect, useRef } from 'react'

// Only the curved edge of each pane needs refraction. Its centre is a
// real backdrop-filter, with text and controls rendered by the browser.
const vertex = `#version 300 es
uniform vec2 screenSize;
uniform vec4 box;
uniform float radius;
out vec2 point;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  // Emit only the four edge strips, never the area containing the text.
  float lip = min(max(4.,radius), min(box.z,box.w) * .5);
  float side = float(gl_InstanceID & 1);
  if (gl_InstanceID < 2) {
    point = box.xy + vec2(corner.x * box.z, side*(box.w-lip) + lip*corner.y);
  } else {
    point = box.xy + vec2(side*(box.z-lip)+lip*corner.x, lip+corner.y*(box.w-2.*lip));
  }
  gl_Position = vec4((point / screenSize * 2. - 1.) * vec2(1.,-1.),0.,1.);
}`

const fragment = `#version 300 es
precision highp float;
in vec2 point;
out vec4 color;
uniform sampler2D scene;
uniform vec4 wallpaper, box, dock;
uniform vec2 light;
uniform float radius, weight, sweep, clipTop;
uniform vec4 bounds;
void main() {
  if (point.x < bounds.x || point.x > bounds.z || point.y < bounds.y || point.y > bounds.w) discard;
  vec2 halfBox = box.zw * .5;
  vec2 local = point - box.xy - halfBox;
  vec2 q = abs(local) - halfBox + radius;
  vec2 arc = max(q,0.);
  float depth = radius - length(arc) - min(max(q.x,q.y),0.);
  float bevel = clamp(radius * .36, 4., 12.);
  if (depth < 0. || depth > bevel) discard;

  // The canvas spans all surfaces. Block refraction from a scrolled sheet
  // where a nearer sticky header or floating dock is covering that sheet.
  float visible = 1.;
  if (clipTop >= 0.) {
    visible = smoothstep(clipTop - 4.,clipTop + 4.,point.y);
    if (dock.w > 0.) {
      vec2 d = abs(point - dock.xy);
      d.x = max(0., d.x - dock.z + dock.w);
      visible *= smoothstep(-.7,1.5,length(d)-dock.w);
    }
    if (visible == 0.) discard;
  }

  // The bevel is a segment of a cylinder, swept around a rounded rectangle.
  // Trace one ray through that glass into the local landscape.
  vec2 outward = sign(local) * arc / max(length(arc),.001);
  float slope = 1. - clamp(depth/bevel,0.,1.);
  vec3 normal = vec3(outward * slope,sqrt(1.-slope*slope));
  vec3 ray = refract(vec3(0.,0.,-1.),normal,1./1.48);
  vec2 refracted = point + ray.xy / -ray.z * bevel * 4.8;
  vec3 tint = texture(scene, (refracted - wallpaper.xy) / wallpaper.zw).rgb;
  float incidence = dot(outward,normalize(vec2(-.66,-.96)));
  float reflection = pow(abs(incidence), 5.);
  float glint = exp(-.000047 * dot(light-point,light-point));
  // A short travelling reflection makes newly raised surfaces catch light.
  float crossing=(point.x + point.y*.44 - sweep)*.011;
  glint+=.78*exp(-crossing*crossing);
  float lip = 1. - smoothstep(.3,2.25,depth);
  float shine = pow(1.-normal.z,2.) + lip * (.24 + reflection * .46);
  shine += glint * (.69 * lip + .46 * slope);
  float caustic = smoothstep(.03,.48,slope) * (1. - smoothstep(.52,.93,slope));
  tint = mix(tint,vec3(.81,.95,1.),.14 + caustic * (.18 * reflection + .38 * glint));
  tint = mix(tint,vec3(1.),min(1.,shine));
  float alpha = (.52 * smoothstep(.05,.93,slope) + glint * .26 * slope + .34 * lip);
  alpha = min(1.,alpha) * smoothstep(.03,.83,depth) * weight * visible;
  color = vec4(tint * alpha,alpha);
}`

function createRenderer(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  })
  if (!gl) return
  const program = gl.createProgram()
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, src)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return
  }
  gl.useProgram(program)
  const positions = {}
  for (const key of [
    'screenSize',
    'box',
    'light',
    'wallpaper',
    'radius',
    'weight',
    'sweep',
    'clipTop',
    'bounds',
    'dock',
  ]) {
    positions[key] = gl.getUniformLocation(program, key)
  }
  const tex = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  return {
    texture(image) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
    },
    frame({ width, height }, imageBounds, x, y, sweep, dock) {
      const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(3600000 / (width * height)))
      const w = Math.round(width * ratio),
        h = Math.round(height * ratio)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
      }
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.uniform2f(positions.screenSize, width, height)
      gl.uniform2f(positions.light, x, y)
      gl.uniform1f(positions.sweep, sweep)
      gl.uniform4fv(positions.wallpaper, imageBounds)
      if (dock)
        gl.uniform4f(
          positions.dock,
          dock.x + dock.width / 2,
          dock.y + dock.height / 2,
          dock.width / 2,
          dock.height / 2,
        )
      else gl.uniform4f(positions.dock, 0, 0, 0, 0)
    },
    pane({ x, y, width, height }, radius, opacity, clipTop, clip) {
      gl.uniform4f(positions.box, x, y, width, height)
      gl.uniform1f(positions.radius, radius)
      gl.uniform1f(positions.weight, opacity)
      gl.uniform1f(positions.clipTop, clipTop)
      gl.uniform4f(positions.bounds, clip.left, clip.top, clip.right, clip.bottom)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 4)
    },
    dispose() {
      gl.deleteProgram(program)
      gl.deleteTexture(tex)
    },
  }
}

const targets = [
  '[data-lens]',
  '.thread-pane',
  '.mcp-page>.mcp-stack',
  '.mcp-page>.mcp-playground-grid',
  '.meeting-studio>.meeting-studio-head',
  '.meeting-studio>.meeting-rec-bar',
  '.meeting-grid .meeting-panel',
  '.person-detail>.person-header',
  '.person-detail .person-columns>section',
  '.dbs-shell :is(.dbs-topbar,.dbs-explorer,.dbs-main,.dbs-drawer)',
  '.learning-pulse>.heatmap-card',
  '.learning-detail :is(.learning-work,.learning-side)>*',
  '.collection-stage>.quick',
  '.collection-stage .view-subbar',
  '.collection-stage .project-inspector',
  '.collection-stage .kanban-col',
  '.collection-stage .matrix-quad',
  '.collection-stage>.gantt-shell',
  '.collection-stage>.mini-cal-shell',
  '.collection-stage>.data-table-wrap',
  '.task-detail-main>.inline-files',
  '.chat-page .transcript',
  '.chat-page.welcome',
  '.chat-page:not(.welcome) .chat-bottom',
  '.soul-subpage .soul-page-header',
  '.soul-subpage .soul-page-card',
  'main:not(.page-today,.page-chat,.page-projects,.page-tasks,.page-calendar):not(:has(.work-sheet,.soul-page-shell,.task-detail-grid,.learning-detail,.meeting-grid,.person-header,.voice-layout,.mcp-page,.dbs-shell))',
  'main .soul-page-shell>.soul-page-header',
  'main .soul-page-shell:not(.category-workbench)>.soul-page-content:not(:has(>.sp-kpi-grid,>.sp-two-col))',
  'main .soul-page-content:has(>.sp-kpi-grid,>.sp-two-col)>:is(.sp-kpi-grid,.soul-page-card,.observations,.mem-library-section,.mem-core-section,.mod-filter-bar,.notif-tabs,.notification-messages)',
  'main .soul-page-content>.sp-two-col>:is(.soul-page-card,:has(>.soul-page-card))>.soul-page-card',
  'main .soul-page-content>.sp-two-col>.soul-page-card',
  'main .soul-page-content>.mod-industry-sections>.mod-industry-group',
  'main .soul-page-content>.notif-tabs~div',
  'main .ghs-rail-card',
  'main .ghs-main',
  'main .focus-preview',
].join(',')

const scrollPanes =
  '.soul-subpage > .soul-page-shell, .chat-page > .transcript, .kanban-board, .page-today .overview'

function optics(canvas) {
  let renderer = createRenderer(canvas)
  if (!renderer) return
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const events = new AbortController()
  const on = (element, key, callback, options = {}) =>
    element.addEventListener(key, callback, { passive: true, signal: events.signal, ...options })
  let image,
    loaded = false,
    scene,
    panes = [],
    clips = new Map(),
    frame,
    until = 0,
    geometryDirty = true,
    boxes = [],
    screen,
    floatingDock,
    background
  let x = -1000,
    y = -1000,
    tx = x,
    ty = y,
    glintStart = 0
  function schedule(millis = 0, measure = true) {
    geometryDirty ||= measure
    if (!loaded || document.hidden || !renderer) return
    if (millis && !motion.matches) until = Math.max(performance.now() + millis, until)
    frame ||= requestAnimationFrame(draw)
  }
  function draw(time) {
    frame = 0
    if (!loaded || !renderer) return
    if (geometryDirty || time < until) {
      screen = canvas.getBoundingClientRect()
      if (!screen.width || !screen.height) return
      background = sceneBounds(screen, image, scene)
      boxes = []
      floatingDock = null
      const bar = document.querySelector('.workbar')
      const barEnd = bar?.getBoundingClientRect().bottom || 0
      let contentTop = barEnd
      const measured = new Map()
      for (const pane of panes) {
        const rect = pane.getBoundingClientRect()
        if (
          !rect.width ||
          !rect.height ||
          rect.bottom < 0 ||
          rect.top > screen.height ||
          rect.right < 0 ||
          rect.left > screen.width
        )
          continue
        const style = getComputedStyle(pane)
        if (style.visibility !== 'visible' || !Number(style.opacity)) continue
        const r = style.borderTopLeftRadius
        const half = Math.min(rect.width, rect.height) / 2
        const radius = Math.min(half, r.endsWith('%') ? half : parseFloat(r))
        if (pane.classList.contains('dock') && rect.top > barEnd) floatingDock = rect
        const foreground = bar?.contains(pane) || pane.classList.contains('focus-card')
        const parent = clips.get(pane)
        if (parent && !measured.has(parent)) measured.set(parent, parent.getBoundingClientRect())
        const clip = measured.get(parent) || screen
        if (radius > 3 && rect.top < clip.bottom && rect.bottom > clip.top)
          boxes.push([rect, radius, Number(style.opacity), foreground ? -1 : contentTop, clip])
        if (pane.classList.contains('soul-page-header') && style.position === 'sticky')
          contentTop = Math.max(contentTop, rect.bottom)
      }
      geometryDirty = false
    }
    x += (tx - x) * 0.24
    y += (ty - y) * 0.24
    const progress = (time - glintStart) / 1320
    const sweep =
      !motion.matches && progress >= 0 && progress < 1
        ? (screen.width + 0.44 * screen.height + 500) * progress - 250
        : -1000
    renderer.frame(screen, background, x, y, sweep, floatingDock)
    for (const box of boxes) renderer.pane(...box)
    if (time < until || sweep !== -1000 || Math.abs(tx - x) + Math.abs(ty - y) > 0.7)
      schedule(0, time < until)
  }
  function light(e) {
    if (motion.matches) return
    tx = e.clientX
    ty = e.clientY
    if (x < 0) {
      x = tx
      y = ty
    }
    schedule(0, false)
  }
  function reset() {
    x = tx = -1000
    y = ty = -1000
    schedule(0, false)
  }
  async function changeScene() {
    const id = document.documentElement.dataset.scene
    const source = document.documentElement.dataset.sceneSource
    scene = id
    glintStart = performance.now()
    loaded = false
    delete canvas.dataset.ready
    const photo = await decodedPoster(id).catch(() => null)
    if (
      !photo ||
      scene !== id ||
      source !== document.documentElement.dataset.sceneSource ||
      events.signal.aborted
    )
      return
    image = photo
    renderer?.texture(image)
    loaded = true
    if (renderer) canvas.dataset.ready = ''
    schedule(600)
  }
  const sizes = new ResizeObserver(() => schedule())
  function collect() {
    const focused = document.querySelector('.focus-overlay .focus-card')
    const next = focused ? [focused] : Array.from(document.querySelectorAll(targets))
    if (panes.length === next.length && panes.every((pane, i) => pane === next[i])) return
    glintStart = performance.now()
    sizes.disconnect()
    panes = next
    clips.clear()
    for (const pane of panes) {
      sizes.observe(pane)
      const parent = pane.parentElement?.closest(scrollPanes)
      if (parent) {
        clips.set(pane, parent)
        sizes.observe(parent)
      }
    }
    schedule(850)
  }
  const sceneChange = new MutationObserver(changeScene)
  sceneChange.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-scene', 'data-scene-source'],
  })
  const mounted = new MutationObserver((records) => {
    if (
      records.some((r) =>
        [...r.addedNodes, ...r.removedNodes].some(
          (el) =>
            el.nodeType === 1 &&
            ((!el.isConnected && panes.some((pane) => el.contains(pane))) ||
              el.matches(targets) ||
              el.querySelector(targets)),
        ),
      )
    )
      collect()
  })
  mounted.observe(document.body, { subtree: true, childList: true })
  on(document, 'pointermove', light)
  on(document, 'pointerdown', light)
  on(document, 'pointerleave', reset)
  on(motion, 'change', reset)
  // Scrolling an inner editor or conversation doesn't bubble to window.
  on(
    window,
    'scroll',
    (event) => {
      if (event.target === document || event.target.matches?.(scrollPanes)) schedule()
    },
    { capture: true },
  )
  on(window, 'resize', () => schedule())
  on(document, 'visibilitychange', () => schedule())
  function transition(e) {
    if (e.target.matches?.(targets) || e.target.closest?.('.overview,.workbar,.soul-subpage,.capture'))
      schedule(700)
  }
  on(document, 'animationstart', transition)
  on(document, 'transitionrun', (e) => {
    if (['scale', 'transform', 'width', 'translate'].includes(e.propertyName)) transition(e)
  })
  on(
    canvas,
    'webglcontextlost',
    (e) => {
      e.preventDefault()
      renderer = null
      delete canvas.dataset.ready
    },
    { passive: false },
  )
  on(canvas, 'webglcontextrestored', () => {
    renderer = createRenderer(canvas)
    if (renderer && loaded) {
      renderer.texture(image)
      canvas.dataset.ready = ''
      schedule()
    }
  })
  collect()
  changeScene()
  return () => {
    events.abort()
    sceneChange.disconnect()
    mounted.disconnect()
    sizes.disconnect()
    cancelAnimationFrame(frame)
    renderer?.dispose()
  }
}

export function useOptics() {
  const canvas = useRef(null)
  useEffect(() => {
    const reduce = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)')
    let dispose
    function sync() {
      dispose?.()
      dispose = reduce.matches ? undefined : optics(canvas.current)
    }
    sync()
    reduce.addEventListener('change', sync)
    return () => {
      reduce.removeEventListener('change', sync)
      dispose?.()
    }
  }, [])
  return canvas
}
