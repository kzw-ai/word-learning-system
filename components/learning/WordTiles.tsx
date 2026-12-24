import React from 'react';

/**
 * 正在学的词：一个字一格白色田字格，楷体大字，黑字。全站凡是「这个词」当主角的地方都用它（词页、首页、自评、小结），
 * 放在深蓝画板（Panel tone="brand"）上，学习者一眼认得出是哪个词。
 * 一到两个字最大 max；三个字排一行、四个字以上排成两行（一行两个的话太高，按字数定列数），都按外面那层的宽度缩小，不出界。
 * 外面不用再套 @container。读屏器念整个词。
 * 不认 cqw 的浏览器（iOS 15、2022 年以前的 Chrome）按 184px 宽（矮屏首页给它的宽度）算一个固定的大小，不然整个样式作废，字缩成正文大小
 */
export default function WordTiles({ word, max = 148, className = '' }: { word: string; max?: number; className?: string }) {
  const characters = Array.from(word);
  const columns = characters.length <= 3 ? characters.length : characters.length === 4 ? 4 : Math.ceil(characters.length / 2);
  const gap = max > 90 ? 8 : 5;
  const fit = (width: string) => `min(${max}px, calc((${width} - ${(columns - 1) * gap}px) / ${columns}))`;
  const size = 'var(--tile-size)';
  return (
    <span className={`[container-type:inline-size] block w-full ${className}`}>
      <span className="sr-only" lang="zh-CN">{word}</span>
      <span aria-hidden="true" className="[--tile-size:var(--tile-fixed)] supports-[width:1cqw]:[--tile-size:var(--tile-fit)] flex flex-wrap justify-center mx-auto" lang="zh-CN"
        style={{ '--tile-fixed': fit('184px'), '--tile-fit': fit('100cqw'), gap, maxWidth: `calc(${columns} * ${size} + ${(columns - 1) * gap}px)` } as React.CSSProperties}>
        {characters.map((character, i) => (
          <span key={i} className="relative shrink-0 bg-ios-surface" style={{ width: size, height: size, borderRadius: `calc(${size} * 0.14)` }}>
            <span className="absolute inset-y-[9%] left-1/2 -ml-px border-l-[1.5px] border-dashed border-[#d3daef]" />
            <span className="absolute inset-x-[9%] top-1/2 -mt-px border-t-[1.5px] border-dashed border-[#d3daef]" />
            <span className="absolute inset-0 flex items-center justify-center font-hanzi leading-none text-ios-label" style={{ fontSize: `calc(${size} * 0.8)` }}>{character}</span>
          </span>
        ))}
      </span>
    </span>
  );
}
