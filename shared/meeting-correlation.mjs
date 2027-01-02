// A 160 ms input at 4 kHz has 640 samples. The reference also includes
// both search margins. Convolution with the reversed input yields all
// coarse dot products together. Only the interior offsets are used.
// Retain trigonometric constants only. No samples survive the call.
let currentPlan
function transformPlan(size) {
  if (currentPlan?.order.length === size) return currentPlan
  const order = new Uint32Array(size)
  const cosine = new Float64Array(size / 2)
  const sine = new Float64Array(size / 2)
  for (let i = 1; i < size; i++)
    order[i] = (order[i >> 1] >> 1) | ((i & 1) * (size >> 1))
  for (let i = 0; i < size / 2; i++) {
    cosine[i] = Math.cos((2 * Math.PI * i) / size)
    sine[i] = Math.sin((2 * Math.PI * i) / size)
  }
  currentPlan = { order, cosine, sine }
  return currentPlan
}

function transform(re, im, direction) {
  const n = re.length
  const { order, cosine, sine } = transformPlan(n)
  for (let i = 0; i < n; i++) {
    const j = order[i]
    if (j <= i) continue
    let swap = re[i]
    re[i] = re[j]
    re[j] = swap
    swap = im[i]
    im[i] = im[j]
    im[j] = swap
  }
  for (let width = 2; width <= n; width *= 2) {
    const half = width / 2
    const step = n / width
    for (let start = 0; start < n; start += width) {
      for (let j = start, k = 0; j < start + half; j++, k += step) {
        const right = j + half
        const c = cosine[k], s = direction * sine[k]
        const x = re[right] * c - im[right] * s
        const y = re[right] * s + im[right] * c
        re[right] = re[j] - x
        im[right] = im[j] - y
        re[j] += x
        im[j] += y
      }
    }
  }
}

export function correlations(input, reference) {
  if (!input.length || input.length > reference.length) return new Float64Array()
  const size = 2 ** Math.ceil(Math.log2(reference.length + input.length - 1))
  const x = new Float64Array(size)
  const y = new Float64Array(size)
  const a = new Float64Array(size)
  const b = new Float64Array(size)
  x.set(reference)
  for (let i = 0; i < input.length; i++) a[i] = input[input.length - i - 1]
  transform(x, y, -1)
  transform(a, b, -1)
  for (let i = 0; i < size; i++) {
    const r = x[i] * a[i] - y[i] * b[i]
    y[i] = y[i] * a[i] + x[i] * b[i]
    x[i] = r
  }
  transform(x, y, 1)
  const out = x.subarray(input.length - 1, reference.length)
  for (let i = 0; i < out.length; i++) out[i] /= size
  return out
}
