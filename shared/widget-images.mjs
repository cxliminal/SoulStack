// Keep the synchronized layout small. Data URLs are included in state snapshots.
export const widgetImageLimit = 150 * 1024
export const widgetImageBudget = 640 * 1024
export const pictureTypes = ['image/jpeg', 'image/png', 'image/webp']

export function imageBytesInLayout(widgets) {
  return widgets.reduce(
    (sum, { custom }) => sum + (custom?.image?.startsWith('data:') ? custom.image.length : 0),
    0,
  )
}
