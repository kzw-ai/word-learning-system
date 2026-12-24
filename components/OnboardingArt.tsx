import React from 'react';

/**
 * 引导三页的小图：用学习页真实的样子画（自评选项、字到句、复习日历），一眼看出接下来会碰到什么。
 * 只是配图，读屏器不念（外面 aria-hidden）。App 的 HowItWorks 是同一套，改动两边一起改
 */
const FRAME = 'h-[178px] short:h-[132px] desk:h-[196px] laptop:h-[178px] rounded-2xl bg-ios-bg flex items-center justify-center overflow-hidden px-4 mb-5 short:mb-3';

const Option = ({ selected = false, children }: { selected?: boolean; children: string }) => (
  <span className={`flex items-center gap-2 h-9 short:h-7 px-2.5 rounded-[10px] text-[13px] font-medium whitespace-nowrap ${selected ? 'bg-ios-tint-bg text-ios-tint ring-[1.5px] ring-inset ring-ios-tint' : 'bg-ios-surface text-ios-secondary'}`}>
    <span className={`w-3.5 h-3.5 shrink-0 rounded-full ${selected ? 'border-[4.5px] border-ios-tint bg-white' : 'border-[1.5px] border-ios-tertiary'}`} />
    {children}
  </span>
);

/** 自评：左边是词，右边选熟悉程度 */
export const SelfCheckArt = () => (
  <div className={`${FRAME} gap-3 desk:gap-5`}>
    <span className="w-[92px] h-[92px] narrow:w-[76px] narrow:h-[76px] short:w-[76px] short:h-[76px] desk:w-[108px] desk:h-[108px] shrink-0 rounded-2xl bg-ios-surface flex items-center justify-center font-hanzi text-[38px] narrow:text-[32px] short:text-[32px] desk:text-[44px] text-ios-label" lang="zh-CN">发生</span>
    <span className="flex flex-col gap-1.5">
      <Option>Never seen it</Option>
      <Option selected>I’ve seen it before</Option>
      <Option>I can use it</Option>
    </span>
  </div>
);

const Mark = ({ children }: { children: string }) => <span className="bg-ios-fill rounded-[4px]">{children}</span>;
const TILE = 'bg-ios-surface rounded-[10px] h-[34px] short:h-[26px] desk:h-[38px] laptop:h-[34px] px-3.5 flex items-center justify-center whitespace-nowrap text-ios-label';

/** 学一个词：字 → 词 → 搭配 → 句子，一行比一行长 */
export const StepsArt = () => (
  <div className={`${FRAME} flex-col gap-1.5 short:gap-1`} lang="zh-CN">
    <span className="flex gap-1.5 font-hanzi text-xl short:text-base desk:text-[22px]"><span className={TILE}>发</span><span className={TILE}>生</span></span>
    <span className={`${TILE} font-hanzi text-xl short:text-base desk:text-[22px]`}>发生</span>
    <span className={`${TILE} text-[17px] short:text-sm desk:text-lg`}><Mark>发生</Mark>变化</span>
    <span className={`${TILE} text-[17px] short:text-sm desk:text-lg`}>这里<Mark>发生</Mark>了很大的变化。</span>
  </div>
);

// 从周三开始学：第 1、3、5、8、11、14 天回来（同 app_phase.LEARNING_PHASE_INTERVALS）
const FIRST = 10;
const LEARNED = FIRST + 2;
const REVIEWS = [1, 3, 5, 8, 11, 14].map(day => LEARNED + day);

/** 复习：日历上标出这个词回来的日子 */
export const ReviewArt = () => (
  <div className={FRAME}>
    <span className="grid grid-cols-7 gap-x-2 narrow:gap-x-1 desk:gap-x-3 gap-y-1 short:gap-y-0.5 justify-items-center tabular-nums text-[15px] short:text-[13px] font-medium">
      {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, i) => <span key={i} className="text-xs leading-5 short:leading-4 text-ios-secondary">{day}</span>)}
      {Array.from({ length: 21 }, (_, i) => FIRST + i).map(date => (
        <span
          key={date}
          className={`w-9 h-9 short:w-7 short:h-7 rounded-full flex items-center justify-center ${date === LEARNED ? 'bg-ios-tint text-white font-semibold'
            : REVIEWS.includes(date) ? 'bg-ios-tint-bg text-ios-tint font-semibold ring-[1.5px] ring-inset ring-ios-tint' : 'text-ios-secondary'}`}
        >
          {date}
        </span>
      ))}
    </span>
  </div>
);
