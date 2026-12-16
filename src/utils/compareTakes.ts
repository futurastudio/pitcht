// Keep the comparison grounded in the two saved transcripts. A change in
// wording is not a quality score. Ignore spacing, case and final punctuation.
export function compareTakes(before?: string | null, after?: string | null) {
  if (!before?.trim() || !after?.trim()) return;
  const a = before.trim().split(/\s+/), b = after.trim().split(/\s+/);
  const word = (s: string) => s.toLowerCase().replace(/[.,?!;:]+$/u, '');
  let first = 0, end = 0;
  const limit = Math.min(a.length, b.length);
  while (first < limit && word(a[first]) === word(b[first])) first++;
  if (first === a.length && first === b.length) return { kind: 'same' } as const;
  while (first + end < limit && word(a[a.length-end-1]) === word(b[b.length-end-1])) end++;
  function excerpt(words: string[]) {
    const text = words.slice(first, words.length - end).join(' ');
    return text.length > 210 ? text.slice(0, 207).replace(/\s+\S*$/, '') + '…' : text;
  }
  const from = excerpt(a), to = excerpt(b);
  return { kind: from && to ? 'changed' : from ? 'removed' : 'added', from, to } as const;
}
