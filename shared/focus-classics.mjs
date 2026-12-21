// Open Goldberg Variations, in the recording's original order.
const subtitles = {
  3: '同度卡农',
  6: '二度卡农',
  9: '三度卡农',
  10: '小赋格',
  12: '四度卡农',
  15: '五度卡农',
  16: '序曲',
  18: '六度卡农',
  21: '七度卡农',
  24: '八度卡农',
  27: '九度卡农',
  30: '集成曲',
}

export const classics = Array.from({ length: 32 }, (_, variation) => {
  let title = `第 ${variation} 变奏`
  if (variation === 0) title = '咏叹调'
  if (variation === 31) title = '咏叹调再现'
  if (subtitles[variation]) title += ` · ${subtitles[variation]}`
  return {
    id: `bach-${String(variation + 1).padStart(2, '0')}`,
    title,
    category: '古典钢琴',
    description: '哥德堡变奏曲 · 巴赫 · BWV 988 · Kimiko Ishizaka',
    kind: 'music',
  }
})
