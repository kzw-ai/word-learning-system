import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { curly, splitAsides, splitMeanings } from '@/src/lib/definition';

/**
 * 英文意思，放不下时从最后一条起整条去掉，写出来的都是完整的，不出现「…」。最少留第一条，它自己放不下就多占一行，
 * 还不够（「classifier for things with mouths (people, domestic animals, …)」）才去掉括号里的补充：短的补充往往要紧（以为：think (mistakenly)）。
 * 几个词性的词 text 给一组，每个词性一条：去掉时先去各词性后面的，每个词性的头一个意思最后才去（面：side；noodles）。
 * 最多几行写在 className 里（[--lines:2]，各断点可以不同）；外面那一层要用 useGlossFit 量。
 * before、after 是同一行里前后跟着的（词、拼音，「Missed 2」），一直都在
 */
export const Gloss = ({ text, before, after, className = '' }: { text: string | string[]; before?: React.ReactNode; after?: React.ReactNode; className?: string }) => {
  const senses = (Array.isArray(text) ? text : [text]).map(splitMeanings);
  const [first, ...more] = senses.flatMap((meanings, i) => meanings.map((meaning, n) => ({ meaning, lead: i > 0 && n === 0 })));
  return (
    <span className={`block ${className}`} data-gloss="">
      {before}{splitAsides(curly(first?.meaning ?? '')).map((part, i) => (i % 2 ? <span key={i} data-aside="">{part}</span> : part))}{more.map(({ meaning, lead }, i) => <span key={i} data-more={lead ? 'lead' : ''}>; {curly(meaning)}</span>)}{after}
    </span>
  );
};

/** atMost：地方不够时比 --lines 再少几行 */
export const fitGloss = (gloss: HTMLElement, atMost = Infinity) => {
  const style = getComputedStyle(gloss);
  const lines = Math.min(atMost, Number(style.getPropertyValue('--lines')) || Infinity);
  // 从后往前去：每个词性头一个意思排在最前面，最后才轮到
  const more = Array.from(gloss.querySelectorAll<HTMLElement>('[data-more]')).sort((a, b) => Number(b.dataset.more === 'lead') - Number(a.dataset.more === 'lead'));
  const asides = Array.from(gloss.querySelectorAll<HTMLElement>('[data-aside]'));
  const show = (part: HTMLElement, shown: boolean) => {
    part.style.display = shown ? '' : 'none';
  };
  [...more, ...asides].forEach(part => show(part, true));
  // 行里夹着的汉字可能把一行撑高一点，多算半行
  const over = (limit: number) => gloss.offsetHeight > parseFloat(style.lineHeight) * (limit + 0.5);
  while (more.length > 0 && over(lines)) show(more.pop() as HTMLElement, false);
  if (over(lines + 1)) asides.forEach(aside => show(aside, false));
};

const fitAll = (root: HTMLElement) => root.querySelectorAll<HTMLElement>('[data-gloss]').forEach(gloss => fitGloss(gloss));

/**
 * 量这一块里的 Gloss。直接改样式、不走状态：每次画完就定下来，看不到先长后短地跳一下；转了屏幕、字体晚到也重新量
 */
export const useGlossFit = (root: React.RefObject<HTMLElement>, fit: (_root: HTMLElement) => void = fitAll) => {
  const latest = useRef(fit);
  latest.current = fit;
  useLayoutEffect(() => {
    if (root.current) latest.current(root.current);
  });
  useEffect(() => {
    const refit = () => {
      if (root.current) latest.current(root.current);
    };
    window.addEventListener('resize', refit);
    void document.fonts?.ready.then(refit);
    return () => window.removeEventListener('resize', refit);
  }, [root]);
};
