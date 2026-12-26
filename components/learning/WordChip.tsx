import React from 'react';
import { cleanCollocation, splitCollocation } from '@/components/CollocationText';
import ZhText, { Spoken, Unbroken, Words } from '@/components/ZhText';

/** 正在学的词：浅蓝底、一圈蓝边，和日历上「下次复习」那天同一个样子。字还是黑的：汉字染了色认得更慢 */
export const TARGET = 'bg-ios-tint-bg text-ios-label ring-2 ring-inset ring-ios-tint';

// large：搭配页一两条时，词块是主角；normal：练习题；small：一页有三四条搭配的列表
const TILE_SIZES = {
  large: '[--tile:52px] short:[--tile:40px]',
  normal: '[--tile:40px] short:[--tile:34px]',
  small: '[--tile:32px] short:[--tile:26px]',
};

const split = (text: string, target: string) => {
  const tiles = splitCollocation(text, target);
  return { tiles, chars: tiles.reduce((n, tile) => n + Array.from(tile.text).length, 0) };
};

/**
 * 词块里的字：长的按画板宽度缩小，不折行、不出界。块两边各留半个字宽，练习题的空位（slot）两边是固定的 40px。
 * cqw 是外面那层（@container）宽度的百分之一；不认它的浏览器（iOS 15、2022 年以前的 Chrome）按 270px 宽算
 */
const tileFont = (chars: number, tiles: number, slots: number) => {
  const fit = (width: string) => `min(var(--tile), calc((${width} - ${(tiles - 1) * 6 + slots * 40}px) / ${Math.max(chars, 1) + tiles - slots}))`;
  return { '--font-fixed': fit('270px'), '--font-fit': fit('100cqw') } as React.CSSProperties;
};
const TILE_FONT = 'text-[length:var(--font-fixed)] supports-[width:1cqw]:text-[length:var(--font-fit)]';

/**
 * 一条搭配拆成几块拼起来：目标词蓝圈，其余白块（「考试」「顺利」）。原文里没有目标词时整条一块白的。
 * slot：练习题，目标词的位置换成虚线空位、选中的词、答对答错的颜色。这时读屏器一块一块念，不念完整的搭配（那就是答案）。
 * beside：同一页的几条搭配，字都按其中最长的那条定，几块画板里的一样大
 */
export function PhraseTiles({ text, target, slot, beside = [], size = 'normal', pinyin }: {
  text: string;
  target: string;
  slot?: React.ReactNode;
  beside?: string[];
  size?: keyof typeof TILE_SIZES;
  /** 一、二级的搭配题：每一块上面的拼音，和词块一一对应，空着的占住位置 */
  pinyin?: string[];
}) {
  const { tiles } = split(text, target);
  const longest = [text, ...beside].map(item => split(item, target)).reduce((a, b) => (b.chars + b.tiles.length > a.chars + a.tiles.length ? b : a));
  const row = (
    <span className={`flex items-center gap-1.5 ${TILE_SIZES[size]} ${TILE_FONT}`} style={tileFont(longest.chars, longest.tiles.length, slot ? tiles.filter(tile => tile.target).length : 0)}>
      {tiles.map((tile, i) => {
        const block = tile.target && slot ? slot : (
          <span className={`h-[1.9em] inline-flex items-center justify-center font-zh font-medium whitespace-nowrap px-[0.5em] rounded-[0.5em] ${tile.target ? TARGET : 'bg-ios-surface text-ios-label'}`}>{tile.text}</span>
        );
        return pinyin ? (
          <span key={i} className="inline-flex flex-col items-center gap-1.5">
            <span className="font-sans text-body leading-tight font-medium tracking-normal whitespace-nowrap text-ios-pinyin">{pinyin[i] || '\u00a0'}</span>
            {block}
          </span>
        ) : <React.Fragment key={i}>{block}</React.Fragment>;
      })}
    </span>
  );
  return (
    <span className="[container-type:inline-size] block w-full" lang="zh-CN">
      {slot ? row : <Spoken text={cleanCollocation(text)}>{row}</Spoken>}
    </span>
  );
}

/** 一段中文，里面正在学的词圈出来；没有这个词就只显示原文。折行时不拆开词 */
export const TextWithTarget = ({ text, target }: { text: string; target?: string | null }) => {
  if (!target || !text.includes(target)) return <ZhText text={text} />;
  return (
    <Spoken text={text}>
      {text.split(target).map((chunk, i) => (
        <React.Fragment key={i}>
          {i > 0 && <Unbroken><mark className={`mx-0.5 px-1 py-0.5 rounded-lg ${TARGET}`}>{target}</mark></Unbroken>}
          <Words text={chunk} />
        </React.Fragment>
      ))}
    </Spoken>
  );
};
