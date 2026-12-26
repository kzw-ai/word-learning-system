import React from 'react';
import { TARGET } from '@/components/learning/WordChip';
import WordTiles from '@/components/learning/WordTiles';

/**
 * 引导三页的小图：用学习页真实的样子画（自评选项、字到句、复习日历），一眼看出接下来会碰到什么。
 * 只是配图，读屏器不念（外面 aria-hidden）。尺寸都写像素：浏览器默认字号调大时框的高宽不变，里面的跟着放大会被切掉。
 * App 的 HowItWorks 是同一套，改动两边一起改
 */
// 例子用一级的词，几级的人都看得懂：零基础的人先看到满屏生字，会以为走错了
const WORD = '学生';

const FRAME = 'h-[196px] short:h-[140px] rounded-panel bg-ios-bg flex items-center justify-center overflow-hidden px-[16px] mb-5 short:mb-3.5';

// 选项同 OptionTile：白底、描边、厚底边，选中的浅蓝底蓝圈，字都是黑的
const Option = ({ selected = false, children }: { selected?: boolean; children: string }) => (
  <span className={`flex items-center h-[42px] short:h-[31px] px-[14px] narrow:px-[11px] rounded-chip short:rounded-[11px] text-[14px] short:text-[12px] font-medium whitespace-nowrap text-ios-label ${selected ? TARGET : 'bg-ios-surface shadow-[inset_0_0_0_1.5px_theme(colors.ios.edge),0_2px_0_theme(colors.ios.edge)]'}`}>
    {children}
  </span>
);

/** 自评：左边深蓝画板上的词，右边选熟悉程度 */
export const SelfCheckArt = () => (
  <div className={`${FRAME} gap-[12px] narrow:gap-[8px]`}>
    <span className="shrink-0 w-[132px] narrow:w-[104px] short:w-[104px] h-[142px] short:h-[105px] px-[10px] rounded-tile bg-ios-tint flex items-center"><WordTiles word={WORD} max={56} /></span>
    <span className="flex flex-col gap-[8px] short:gap-[6px]">
      <Option>Never seen it</Option>
      <Option selected>I’ve seen it before</Option>
      <Option>I can use it</Option>
    </span>
  </div>
);

const TILE = 'h-[35px] short:h-[26px] px-[14px] rounded-xl short:rounded-[9px] inline-flex items-center justify-center whitespace-nowrap font-zh font-medium';
const Tile = ({ target = false, children }: { target?: boolean; children: string }) => <span className={`${TILE} text-ios-label ${target ? TARGET : 'bg-ios-surface'}`}>{children}</span>;

/** 学一个词：字（田字格）→ 词 → 搭配 → 句子，一行比一行长；正在学的词一直是蓝圈 */
export const StepsArt = () => (
  <div className={`${FRAME} flex-col gap-[6px] short:gap-[4px] text-[21px] short:text-[15px]`} lang="zh-CN">
    <span className="w-[95px] short:w-[65px]"><WordTiles word={WORD} max={45} /></span>
    <Tile target>{WORD}</Tile>
    <span className="flex gap-[6px]"><Tile>好</Tile><Tile target>{WORD}</Tile></span>
    <span className={`${TILE} bg-ios-surface text-ios-label text-[17px] short:text-[14px]`}>
      他是<span className={`ml-[4px] mr-[2px] px-[6px] py-[2px] rounded-lg font-zh ${TARGET}`}>{WORD}</span>。
    </span>
  </div>
);

// 从周三开始学：第 1、3、5、8、11、14 天回来（同 app_phase.LEARNING_PHASE_INTERVALS）
const FIRST = 10;
const LEARNED = FIRST + 2;
const REVIEWS = [1, 3, 5, 8, 11, 14].map(day => LEARNED + day);

/** 复习：日历上标出这个词回来的日子 */
export const ReviewArt = () => (
  <div className={FRAME}>
    <span className="grid grid-cols-7 gap-x-[8px] narrow:gap-x-[4px] gap-y-[4px] short:gap-y-[2px] justify-items-center tabular-nums text-[15px] short:text-[13px] font-medium">
      {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, i) => <span key={i} className="text-[12px] leading-[20px] short:leading-[16px] text-ios-secondary">{day}</span>)}
      {Array.from({ length: 21 }, (_, i) => FIRST + i).map(date => (
        <span
          key={date}
          className={`w-[36px] h-[36px] short:w-[28px] short:h-[28px] rounded-full flex items-center justify-center ${date === LEARNED ? 'bg-ios-tint text-white font-semibold'
            : REVIEWS.includes(date) ? 'bg-ios-surface text-ios-tint font-semibold ring-[1.5px] ring-inset ring-ios-tint' : 'text-ios-secondary'}`}
        >
          {date}
        </span>
      ))}
    </span>
  </div>
);
