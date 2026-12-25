// 几个词轮着来的排法

/**
 * 排先后。sections 是一段一段的题（先释义、再搭配、再填字……），段的先后不变，一段里同一个词的题先后也不变。
 * 一段里几个词轮着来；同一个词连着出现的次数压到最少，看的是整串题（一段的最后一道和下一段的第一道也不连着）。
 * 压不掉的只有一种：段的先后定死了，这一段只剩这一个词的题。
 * last：前面刚做的那道题是哪个词的
 */
export const arrange = <T>(sections: T[][], wordOf: (item: T) => number, last: number | null = null): T[] => {
  const words = sections.reduce<number[]>((all, section) => {
    section.forEach(item => {
      if (all.indexOf(wordOf(item)) < 0) all.push(wordOf(item));
    });
    return all;
  }, []);
  // 每一段里每个词的题
  const queues = sections.map(section => words.map(word => section.filter(item => wordOf(item) === word)));
  const counts = queues.map(section => section.map(queue => queue.length));

  // 第 s 段还剩 left、上一道是第 prev 个词的：排完最少有几处同一个词连着
  const memo = new Map<string, number>();
  const fewest = (s: number, left: number[], prev: number): number => {
    if (s >= counts.length) return 0;
    if (left.every(n => n === 0)) return fewest(s + 1, counts[s + 1], prev);
    const key = `${s}|${left.join()}|${prev}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    const best = Math.min(...left.map((n, i) => (n ? step(s, left, prev, i) : Infinity)));
    memo.set(key, best);
    return best;
  };
  /** 下一道出第 i 个词的，连同后面的最少有几处连着 */
  const step = (s: number, left: number[], prev: number, i: number): number =>
    (i === prev ? 1 : 0) + fewest(s, left.map((n, j) => (j === i ? n - 1 : n)), i);

  const out: T[] = [];
  const seenAt = words.map(() => -1);
  let prev = last === null ? -1 : words.indexOf(last);
  queues.forEach((section, s) => {
    let left = counts[s];
    while (left.some(n => n > 0)) {
      const remaining = left;
      const before = prev;
      const costs = remaining.map((n, i) => (n ? step(s, remaining, before, i) : Infinity));
      const best = Math.min(...costs);
      // 一样好的里挑最久没出现的，就是轮着来
      const next = costs.reduce((picked, cost, i) => (cost === best && (picked < 0 || seenAt[i] < seenAt[picked]) ? i : picked), -1);
      out.push(section[next][section[next].length - remaining[next]]);
      seenAt[next] = out.length;
      left = remaining.map((n, i) => (i === next ? n - 1 : n));
      prev = next;
    }
  });
  return out;
};
