// `Array.prototype.findLast` is ES2023 and the browser demo must also run on
// the repository's Firefox 92 floor, so the DSL keeps its own last-match scan.
export function findLast(items, predicate) {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index], index, items)) return items[index]
  }
  return undefined
}
