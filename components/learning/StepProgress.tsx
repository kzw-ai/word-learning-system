import React, { useEffect, useState } from 'react';
import { safeGetItem, safeSetItem } from '@/src/lib/guestIdentity';

// 五个标签要在 360px 宽的屏幕上排成一行。320 宽的放不下，第一个换成短的「Chars」（见下面）
const STEPS = [
  { key: 'character', label: 'Characters' },
  { key: 'word', label: 'Word' },
  { key: 'collocation', label: 'Phrases' },
  { key: 'sentence', label: 'Sentences' },
  { key: 'exercise', label: 'Practice' },
] as const;

/** 手机上每一格占多宽：按名字长短 */
const GROW: Record<string, string> = {
  character: 'grow-[1.3] narrow:grow',
  word: 'grow-[0.85] narrow:grow',
  collocation: 'grow-[1.05]',
  sentence: 'grow-[1.25]',
  exercise: 'grow-[1.05]',
};

// 第一次见到自评或复习跳过的步骤时，进度条下面说一句怎么回事；只说一次，之后不再占注意力。
// 不说具体理由（自评选了什么、上次哪类题错了）：每个词都解释一遍太啰嗦，学习者只要知道浅色是跳过、能点开。
// 记在本机浏览器里，和新手引导一样；换设备最多再看到一次
const HINT_SEEN_KEY = 'learningSystem.skippedStepsHintSeen';
let hintSeenInMemory = false;

interface StepProgressProps {
  /** 当前所在步骤 */
  current: string;
  /**
   * 本轮从哪一步进入（VKS 自评或复习推荐决定）。之前的步骤显示为「跳过」，
   * 未知时按从第一步开始处理
   */
  entry?: string | null;
  /** 单字词跳过字页：「Characters」这一格显示为跳过（格子照留，五格不变） */
  skipCharacter?: boolean;
  /** 没有搭配的词跳过搭配页：「Phrases」这一格同样显示为跳过 */
  skipCollocation?: boolean;
  /** 点一格跳到那一步（不必按顺序左右滑）；不传时只显示位置。当前这一步和这个词没有的那一页（见上面两项）不能点 */
  onSelect?: (key: string) => void;
  /**
   * 词的数据到了没有。没到时还不知道是不是单字词（skipCharacter 先是 false），会把「Characters」误算成跳过：
   * 「跳过了哪几步」的提示要等数据到了再决定，否则单字词会先亮出提示、再变成「We skipped …」，
   * 还把只出现一次的提示用掉了
   */
  ready?: boolean;
}

/**
 * 学习链路的步骤进度：字 → 词 → 搭配 → 例句 → 练习。传了 onSelect 时每一格都能点，直接跳到那一步
 * （包括自评后跳过的步骤，想回头看也行）；上一步、下一步按钮和左右滑动照旧。
 *
 * 每一步占等宽的一格、标签一直显示，状态只改颜色：左右滑动换页时标签和进度条都不挪位置
 * （以前已完成的步骤收成对勾、当前步骤放大成胶囊，每换一页整行都在动）。
 * 单字词也是五格、「Characters」按跳过显示：以前单字词去掉这一格，页面先按五格画、词的数据到了再变四格，换页时跳一下。
 *
 * 单色（同 App）：当前一步黑字黑条，做完的和没到的灰字、横条一深一浅（学到后面看得出填满了），跳过的最浅。
 * 导航只用黑灰，蓝色留给页面里能点的主要操作。跳过的不划线：划线读起来像「错了、作废」
 */
export default function StepProgress({ current, entry, skipCharacter = false, skipCollocation = false, onSelect, ready = true }: StepProgressProps) {
  // 这个词没有的那一页：不是跳过，点不开
  const absent = (key: string) => (skipCharacter && key === 'character') || (skipCollocation && key === 'collocation');
  const currentIndex = STEPS.findIndex(step => step.key === current);
  const entryIndex = Math.max(0, STEPS.findIndex(step => step.key === entry));
  // 当前步骤在入口之前（例如从后面的步骤点了「上一步」）时，按当前步骤为起点
  const startIndex = Math.min(entryIndex, Math.max(currentIndex, 0));
  // 单字词的「Characters」、没有搭配的词的「Phrases」不算：那是没有这一页，不是跳过，也点不开。
  // 提示里直接点名跳过的步骤：说「浅色的」分不清，还没到的步骤也是灰的
  const skippedLabels = STEPS.slice(0, startIndex)
    .filter(step => !absent(step.key))
    .map(step => step.label);
  const hasSkipped = skippedLabels.length > 0 && Boolean(onSelect);

  const [showHint, setShowHint] = useState(false);
  useEffect(() => {
    if (!ready || !hasSkipped || hintSeenInMemory || safeGetItem(HINT_SEEN_KEY) === '1') return;
    hintSeenInMemory = true;
    safeSetItem(HINT_SEEN_KEY, '1');
    setShowHint(true);
  }, [ready, hasSkipped]);

  return (
    <>
    <ol
      // 手机上五格等宽时「Sentences」比格子宽，会和旁边的字挤在一起：长的名字格子宽一点
      // 浏览器把默认字号调大、五格放不下时折成两行，不撑出屏幕
      className="flex flex-wrap gap-x-1 gap-y-2 desk:grid desk:grid-cols-5 desk:gap-2"
      aria-label="Learning steps"
    >
      {STEPS.map((step, index) => {
        const skipped = index < startIndex || absent(step.key);
        const done = !skipped && index >= startIndex && index < currentIndex;
        const active = index === currentIndex;
        const state = active ? 'current' : done ? 'done' : skipped ? 'skipped' : 'not started';
        const selectable = onSelect && !active && !absent(step.key);
        // 跳过的步骤还能点：字要看得清（对比度 4.5），用细一点的字和更浅的横条区分；没有那一页的（单字词的 Characters、没有搭配的 Phrases）点不了，用浅灰
        const text = active ? 'font-bold text-ios-label'
          : !skipped ? 'font-medium text-ios-secondary' : selectable ? 'font-normal text-ios-secondary' : 'font-medium text-ios-tertiary';
        const bar = active ? 'bg-ios-label' : done ? 'bg-[#8e8e93]' : skipped ? 'bg-[#e3e3e8]' : 'bg-[#d1d1d6]';
        const label = (
          <>
            <span className={`text-sm leading-5 desk:text-base desk:leading-6 whitespace-nowrap ${text}`} aria-hidden="true">
              {index === 0 ? <><span className="narrow:hidden">{step.label}</span><span className="hidden narrow:inline">Chars</span></> : step.label}
            </span>
            <span className={`h-[3px] w-full rounded-full ${bar}`} aria-hidden="true" />
          </>
        );
        // 整格都是按钮，至少 36px 高，手指点得准
        const box = 'w-full min-h-9 flex flex-col items-center justify-center gap-1 rounded-lg';
        return (
          <li key={step.key} aria-current={active ? 'step' : undefined} className={`basis-0 min-w-fit ${GROW[step.key]}`}>
            {selectable ? (
              <button
                type="button"
                onClick={() => onSelect(step.key)}
                className={`${box} hover:opacity-60 active:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint`}
                aria-label={`${step.label}: ${state}. Go to this step`}
              >
                {label}
              </button>
            ) : (
              <div className={box}><span className="sr-only">{`${step.label}: ${state}`}</span>{label}</div>
            )}
          </li>
        );
      })}
    </ol>
    {showHint && hasSkipped && (
      <p className="mt-2 text-center text-sm desk:text-[15px] text-ios-secondary text-balance">
        We skipped {skippedLabels.length === 1 ? skippedLabels[0] : `${skippedLabels.slice(0, -1).join(', ')} and ${skippedLabels[skippedLabels.length - 1]}`} this time.
        Select {skippedLabels.length === 1 ? 'it' : 'one'} to look anyway.
      </p>
    )}
    </>
  );
}
