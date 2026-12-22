import React from 'react';

/** 浅灰方块里的词：楷体大字。三四个字的词分两行，字不至于太小 */
export default function WordTile({ word, ...props }: Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & { word: string }) {
  const length = Array.from(word).length;
  const size = length === 1 ? 'text-[44px] desk:text-[56px] laptop:text-[44px]' : length === 2 ? 'text-[32px] desk:text-[40px] laptop:text-[32px]' : 'text-[26px] desk:text-[32px] laptop:text-[26px]';
  return (
    <span
      {...props}
      className={`w-[76px] h-[76px] desk:w-24 desk:h-24 laptop:w-[76px] laptop:h-[76px] shrink-0 rounded-2xl desk:rounded-[20px] bg-ios-bg flex items-center justify-center text-center break-all font-hanzi leading-[1.15] text-ios-label ${size} ${length > 2 ? 'px-3 desk:px-4 laptop:px-3' : ''}`}
      lang="zh-CN"
    >
      {word}
    </span>
  );
}
