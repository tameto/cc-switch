/** BLUEISH 版: 名前の順。数字は数として比べる（note2 → note10） */
const collator = new Intl.Collator("ja", {
  numeric: true,
  sensitivity: "base",
});

export function compareNames(a: string, b: string): number {
  return collator.compare(a, b);
}
