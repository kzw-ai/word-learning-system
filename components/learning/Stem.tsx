import React from 'react';
import { TARGET } from '@/components/learning/WordChip';
import ZhText, { Spoken, Unbroken, Words } from '@/components/ZhText';
import { splitWords } from '@/src/lib/zhText';

const BLANK = /\s*\(\s*\)\s*/;

/**
 * 填进空位的字词：选中还没交的和「正在学的词」一样是蓝圈，揭晓以后是绿圈。字都是黑的。没有「答错」的样子：
 * 揭晓以后空位里放的总是正确答案，错的只在选项上标红。搭配题的词块（PhraseStem）也用这两个样子
 */
export type FilledTone = 'picked' | 'right';
export const FILLED: Record<FilledTone, string> = {
  picked: TARGET,
  right: 'bg-ios-green-bg text-ios-label ring-2 ring-inset ring-ios-green',
};

const HANZI = /[\u3400-\u9fff]/;
/** 紧挨着空位的那个词有几个字；挨着的是标点时为 0 */
const neighbour = (text: string, side: 'before' | 'after'): number => {
  const runs = splitWords(text);
  const run = side === 'before' ? runs[runs.length - 1] : runs[0];
  if (!run) return 0;
  if (run.word) return run.text.length;
  return HANZI.test(side === 'before' ? run.text.slice(-1) : run.text[0]) ? 1 : 0;
};

/**
 * 题干：括号「( )」画成虚线框。填进去的字词（answer）就放在框原来的地方，学习者看到的是一个完整的句子。没有空位的题干照原样显示。
 * tone：填的是选中的（picked）还是正确答案，不写就是正确答案。
 * word：正在练的词。空位是词里的一个字时（「发 ( ) 的事情」），这个词连同空位不拆到两行。
 * oneChar：填字题，缺的总是一个字（单字词也是），空位和填上的字一样宽；是蓝框，和下面正在写的格子是一回事。空位和前后的字词不拆到两行
 * typing：打整词，也是蓝框，宽窄固定，看不出缺几个字
 */
export default function Stem({ text, answer, tone = 'right', word, oneChar: fill = false, typing = false }: {
  text: string;
  answer?: string | null;
  tone?: FilledTone;
  word?: string | null;
  oneChar?: boolean;
  typing?: boolean;
}) {
  const at = text.search(BLANK);
  if (at < 0) return <ZhText text={text} />;
  let before = text.slice(0, at);
  let after = text.slice(at).replace(BLANK, '');
  // 叠字词（爷爷、常常）两个字一起空，填上时也一起填：只空一个的话，旁边那个就是答案（一、二级见 QuestionCard 的 RubyStem）
  const twin = Boolean(fill && word && word.length === 2 && word[0] === word[1] && (before.endsWith(word[0]) || after.startsWith(word[0])));
  if (twin && before.endsWith(word![0])) before = before.slice(0, -1);
  else if (twin) after = after.slice(1);
  // 空位两边属于同一个词的字
  let left = 0;
  let right = 0;
  if (word && word.length > 1 && !twin) {
    for (let n = word.length - 1; n > 0 && !left; n -= 1) if (before.endsWith(word.slice(0, n))) left = n;
    for (let n = word.length - 1; n > 0 && !right; n -= 1) if (after.startsWith(word.slice(-n))) right = n;
    if (left + right >= word.length) right = 0;
  }
  // 缺的是词里的一个字：空位和填上的字一样宽，答完句子不重新折行、字不挪地方。缺整个词的不这么做：空位的宽窄会漏出是几个字
  const oneChar = fill || left + right > 0;
  if (fill) {
    left = Math.max(left, neighbour(before, 'before'));
    right = Math.max(right, neighbour(after, 'after'));
  }
  // 紧跟着的标点也连在一起：空位后面单独折下一个句号不好看，有的浏览器会这样折
  const end = right + (/^[，。！？、；：”’）》…]*/.exec(after.slice(right))?.[0].length ?? 0);
  const box = `mx-[0.12em] rounded-[8px] ${oneChar ? 'w-[1.2em]' : ''}`;
  const one = answer ? (
    <span className={`${box} inline-block text-center leading-[1.3] ${oneChar ? '' : 'px-[0.3em]'} ${FILLED[tone]}`}>{answer}</span>
  ) : (
    <span className={`${box} inline-block h-[1.2em] align-[-0.24em] border-2 border-dashed ${oneChar ? '' : 'w-[2.4em]'} ${fill || typing ? 'border-ios-tint bg-ios-tint-bg' : 'border-[#b3bac9]'}`} />
  );
  const filled = twin ? <>{one}{one}</> : one;
  const spoken = answer || ' (blank) ';
  return (
    <Spoken text={`${before}${spoken}${twin ? spoken : ''}${after}`}>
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
