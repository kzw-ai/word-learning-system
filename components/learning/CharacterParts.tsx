import React, { useEffect, useState } from 'react';
import { Phrases } from '@/components/ZhText';
import { Zh } from '@/components/app/PageTitle';
import { curly, keepReading } from '@/src/lib/definition';
import { loadCharacterData } from '@/src/lib/handwriting';
import type { CharacterPart, WordCharacter } from '@/src/lib/types';

// 部件是黑的，字的其余部分是浅灰，和笔顺动画里还没写到的笔画一个意思；比那个深一点，小图里才看得出是同一个字
const INK = '#0e1433';
const REST = '#c9d1e8';

/**
 * 部件旁边的两行字，接着部件念：「讠 means speech」「青 sounds like qīng」。不写 Meaning：像是在说整个字的意思。
 * 第二行是要看的，加粗；以前表音、现在只剩字形的不加粗，也没有白底，不和有用的部件抢
 */
const describe = (part: CharacterPart): { label: string; value?: string; quiet?: boolean } => {
  switch (part.role) {
    case 'meaning': {
      // 「a person standing, in the old form」：古字形画的是它，现在看不出来了
      const [, old] = /^(.+), in the old form$/.exec(part.meaning ?? '') ?? [];
      return old ? { label: 'Once showed', value: curly(old) } : { label: 'Means', value: curly(part.meaning ?? '') };
    }
    case 'sound': return part.pinyin ? { label: 'Sounds like', value: part.pinyin } : { label: 'Gives', value: 'the sound' };
    case 'old sound': return { label: 'Old sound', value: part.pinyin, quiet: true };
    default: return { label: 'Only a shape', quiet: true };
  }
};

/**
 * 部件在字里的样子：整个字都画出来，这个部件的几笔是黑的。不用另外比对，一眼看出它是字的哪一块、长什么样
 * （单独写出来的「⺍冖」是散的，「亻」不像一个字）。笔画没取到、分不出是哪几笔时，单独显示这个部件
 */
const PartGlyph = ({ part, strokes }: { part: CharacterPart; strokes: string[] | null }) => (
  strokes && part.strokes ? (
    <svg viewBox="0 0 1024 1024" className="shrink-0 w-[var(--glyph)] h-[var(--glyph)] forced-color-adjust-none" aria-hidden="true">
      {/* 笔画数据的纵轴朝上 */}
      <g transform="translate(0 900) scale(1 -1)">
        {strokes.map((path, i) => <path key={i} d={path} fill={part.strokes!.includes(i) ? INK : REST} />)}
      </g>
    </svg>
  ) : (
    <span aria-hidden="true" lang="zh-CN" className="shrink-0 min-w-[var(--glyph)] h-[var(--glyph)] flex items-center justify-center font-hanzi leading-none text-ios-label text-[length:calc(var(--glyph)*0.8)]">{part.part}</span>
  )
);

/**
 * 只在字的一边出现的部件，字体里只画在半格里：空着的那半收回来，不和前后的字隔开一大截。
 * 左边的收右边（后面多半是标点），彳、犭 画得宽一些，收多了压住逗号；刂 在右边，收左边
 */
const HALF: [RegExp, string][] = [[/^[讠氵亻扌忄饣纟钅礻衤冫]$/, 'mr-[-0.4em]'], [/^[彳犭]$/, 'mr-[-0.2em]'], [/^刂$/, 'ml-[-0.4em]']];
export const halfPart = (text: string) => {
  const side = HALF.find(([parts]) => parts.test(text));
  return side && <Zh className={`${side[1]} font-medium`}>{text}</Zh>;
};

/**
 * 字页上一个字的讲解（只有一、二级的字有，见 src/lib/types.ts）：由哪几部分组成、各管意思还是读音，一句话，同部件的字。
 * large：单字词，一页只有这一个字，放大。
 * 几个部件都只剩字形的（这、些、它）不画部件：下面那句讲解已经说了，几块「Only a shape」没有给出新东西
 */
export default function CharacterParts({ item, large = false }: { item: WordCharacter; large?: boolean }) {
  const { character, parts = [], note, family } = item;
  const [strokes, setStrokes] = useState<string[] | null>(null);
  const drawn = parts.some(part => part.role !== 'shape');
  useEffect(() => {
    if (!drawn) return;
    let cancelled = false;
    loadCharacterData(character).then(data => { if (!cancelled) setStrokes(data.strokes); }, () => undefined);
    return () => { cancelled = true; };
  }, [character, drawn]);
  return (
    <div className={`flex flex-col ${large ? 'gap-3 roomy:gap-4 mouse:gap-3 [--glyph:56px] short:[--glyph:48px] roomy:[--glyph:76px] mouse:[--glyph:56px]' : 'gap-2 [--glyph:40px] [@media(max-width:374px)]:[--glyph:36px]'} narrow:[--glyph:36px] short:narrow:[--glyph:36px]`}>
      {drawn && (
        <ul aria-label="Parts" className={`flex ${large ? 'gap-2.5' : 'gap-2'} ${parts.length > 2 ? 'flex-wrap' : ''}`}>
          {parts.map((part, i) => {
            const { label, value, quiet } = describe(part);
            return (
              // 大的上下排、小的左右排。宽度跟着字数分：一边的意思长时，另一边让出地方；窄屏上还放不下时小的那种折行，不伸出卡片。没有底色的（只剩字形）两边不留空，少折一些行
              <li key={i} className={`rounded-chip flex items-center ${quiet ? '' : 'bg-ios-surface'} ${large ? 'flex-1 flex-col gap-1.5 px-2 py-2.5 text-center short:flex-auto short:flex-row short:gap-2 short:p-1.5 short:pr-2.5 short:narrow:pr-1.5 short:narrow:gap-1.5 short:text-left' : `gap-1.5 ${quiet ? 'py-1.5 flex-initial' : 'p-1.5 pl-1 flex-auto'}`}`}>
                <PartGlyph part={part} strokes={strokes} />
                <p className="text-note leading-tight text-ios-secondary">
                  <span className="sr-only" lang="zh-CN">{part.part}, </span>
                  <span className={large ? `whitespace-nowrap short:whitespace-normal ${quiet ? 'narrow:whitespace-normal' : ''}` : undefined}>{label}</span>
                  {value && (
                    <span className={`block mt-0.5 ${large ? 'text-body leading-tight' : ''} ${quiet ? '' : 'font-semibold text-ios-label'} ${value.length > (large ? 10 : 8) ? '' : large ? 'whitespace-nowrap short:whitespace-normal' : 'whitespace-nowrap'}`}>{value}</span>
                  )}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {note && <p className={`text-tidy text-ios-label ${large ? 'text-body' : 'text-note leading-snug'}`}><Phrases text={keepReading(curly(note))} special={halfPart} /></p>}
      {family && family.chars.length > 0 && (
        // 同部件的字：多半还没学过，带上读音和意思。小的把「More with」放在最左边一列，只占两行
        <div className={`flex text-note leading-tight text-ios-secondary ${large ? 'flex-col gap-1.5' : 'items-start gap-3.5'}`}>
          <p className={large ? undefined : 'shrink-0 pt-1 leading-[1.35]'}>More{large ? ' ' : <br />}with <span className="text-ios-label">{halfPart(family.part) ?? <Zh className="font-medium">{family.part}</Zh>}</span></p>
          <ul className={large ? 'grid grid-cols-3 gap-2.5' : 'flex-1 flex flex-wrap gap-x-3.5 gap-y-1.5'}>
            {family.chars.map(char => (
              <li key={char.character}>
                <p className="flex items-baseline gap-1 whitespace-nowrap"><Zh className={`font-medium leading-snug text-ios-label ${large ? 'text-[24px]' : 'text-[19px]'}`}>{char.character}</Zh>{char.pinyin}</p>
                <p className={char.definition.length <= 10 ? 'whitespace-nowrap' : ''}>{curly(char.definition)}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
