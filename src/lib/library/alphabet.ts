/** Keep the first visible row for each initial, even in descending order. */
export function alphabetIndex(rows: readonly { title: string }[], descending: boolean) {
  const first = new Map<string, number>();
  rows.forEach(({ title }, index) => {
    const initial = title.trimStart().charAt(0).normalize("NFD").charAt(0).toUpperCase();
    const letter = /^[A-Z]$/.test(initial) ? initial : "#";
    if (!first.has(letter)) first.set(letter, index);
  });
  const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  if (first.has("#")) letters.unshift("#");
  if (descending) letters.reverse();
  return letters.map(letter => ({ letter, index: first.get(letter) }));
}
