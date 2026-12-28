export function isCardDue(card, today) {
  if (!card || card.deletedAt || card.hidden || card.suspended) return false
  return !card.nextReviewDate || card.nextReviewDate <= today
}
