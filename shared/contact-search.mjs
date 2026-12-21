// Search normalization only. Always keep the entered number for display and export.
function digits(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\D/g, '')
}

function domesticMobile(number) {
  return number.replace(/^(?:0086|86)(?=1[3-9]\d{9}$)/, '')
}

export function contactNumbers(person) {
  const fields = (person.customFields || []).filter((f) => f.type === 'phone').map((f) => f.value)
  return [person.phone, ...fields]
    .flatMap((value) => String(value ?? '').split(/[,;；，、/|\r\n]/))
    .map(digits)
    .filter(Boolean)
}

export function matchesContactNumber(numbers, term) {
  if (!numbers?.length || !/^[+\d#() .转分机-]+$/u.test(term)) return false
  const query = digits(term)
  if (!query) return false
  const local = domesticMobile(query)
  return numbers.some(
    (phone) => phone.includes(query) || (local !== query && domesticMobile(phone) === local),
  )
}
