import React from 'react';
import ZhText, { Spoken, Unbroken, Words } from '@/components/ZhText';

const BLANK = /\s*\(\s*\)\s*/;

/**
 * 题干：括号「( )」画成一个和字一样高的浅灰格子。答完以后正确的字（词）填进去，标成绿色，
 * 学习者看到的是一个完整、正确的句子。没有空位的题干照原样显示。
 * word：正在练的词。空位是词里的一个字时（「发 ( ) 的事情」），这个词连同空位不拆到两行。
 * oneChar：填字题，缺的总是一个字（单字词也是），空位和填上的字一样宽
 */
export default function Stem({ text, answer, word, oneChar: fill = false }: { text: string; answer?: string | null; word?: string | null; oneChar?: boolean }) {
  const at = text.search(BLANK);
  if (at < 0) return <ZhText text={text} />;
  const before = text.slice(0, at);
  const after = text.slice(at).replace(BLANK, '');
  // 空位两边属于同一个词的字
  let left = 0;
  let right = 0;
  if (word && word.length > 1) {
    for (let n = word.length - 1; n > 0 && !left; n -= 1) if (before.endsWith(word.slice(0, n))) left = n;
    for (let n = word.length - 1; n > 0 && !right; n -= 1) if (after.startsWith(word.slice(-n))) right = n;
    if (left + right >= word.length) right = 0;
  }
  // 紧跟着的标点也连在一起：空位后面单独折下一个句号不好看，有的浏览器会这样折
  const end = right + (/^[，。！？、；：”’）》…]*/.exec(after.slice(right))?.[0].length ?? 0);
  // 缺的是词里的一个字：空位和填上的字一样宽，答完句子不重新折行、字不挪地方。缺整个词的不这么做：空位的宽窄会漏出是几个字
  const oneChar = fill || left + right > 0;
  const filled = answer ? (
    <span className={`font-bold text-ios-green ${oneChar ? 'mx-[0.12em]' : ''}`}>{answer}</span>
  ) : (
    // 高对比度模式（Windows）不画底色：描一圈边，不然空位只是一段空白
    <span className={`mx-[0.12em] inline-block h-[1.15em] ${oneChar ? 'w-[1em]' : 'w-[1.6em]'} align-[-0.22em] rounded-[0.3em] bg-[#dcdce3] forced-colors:border`} />
  );
  return (
    <Spoken text={`${before}${answer || ' (blank) '}${after}`}>
      <Words text={before.slice(0, before.length - left)} />
      <Unbroken>
        {before.slice(before.length - left)}
        {filled}
        {after.slice(0, end)}
      </Unbroken>
      <Words text={after.slice(end)} />
    </Spoken>
  );
}
