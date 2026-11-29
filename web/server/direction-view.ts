// A direction proposal as its review page shows it (components/direction-card.tsx, app/t/[team]/direction): the words
// that change between the direction today and as proposed, marked on each side.

export interface Part {
  text: string;
  changed: boolean;
}

// Word by word, by their longest common run: on today's side the words that go, on the proposed side the words that
// come. Whitespace stays with the word before it, so each side reads as it was written.
export function wordDiff(today: string, proposed: string): { today: Part[]; proposed: Part[] } {
  const split = (text: string): string[] => text.match(/\S+\s*/g) ?? [];
  const a = split(today);
  const b = split(proposed);
  const key = (word: string) =>
    word
      .trim()
      .toLowerCase()
      .replace(/[.,;:!?]+$/, "");
  // Longest common subsequence over the words, kept small: a direction is a few sentences.
  const n = Math.min(a.length, 600);
  const m = Math.min(b.length, 600);
  const len: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) len[i]![j] = key(a[i]!) === key(b[j]!) ? len[i + 1]![j + 1]! + 1 : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
  const left: Part[] = [];
  const right: Part[] = [];
  const push = (parts: Part[], text: string, changed: boolean) => {
    const last = parts.at(-1);
    if (last && last.changed === changed) last.text += text;
    else parts.push({ text, changed });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (key(a[i]!) === key(b[j]!)) {
      push(left, a[i++]!, false);
      push(right, b[j++]!, false);
    } else if (len[i + 1]![j]! >= len[i]![j + 1]!) push(left, a[i++]!, true);
    else push(right, b[j++]!, true);
  }
  for (; i < a.length; i++) push(left, a[i]!, true);
  for (; j < b.length; j++) push(right, b[j]!, true);
  return { today: left, proposed: right };
}
