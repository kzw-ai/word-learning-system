import React, { useEffect, useState } from 'react';
import { safeGetItem, safeSetItem } from '@/src/lib/guestIdentity';

const STEPS = [
  { key: 'character', label: 'Characters' },
  { key: 'word', label: 'Word' },
  { key: 'collocation', label: 'Phrases' },
  { key: 'sentence', label: 'Sentences' },
  { key: 'exercise', label: 'Practice' },
] as const;

/** 这一步叫什么：没有可见大标题时给读屏器的标题 */
export const stepName = (key: string): string => STEPS.find(step => step.key === key)?.label ?? key;

// 第一次见到自评或复习跳过的步骤时，标题上面说一句怎么回事，给一个去看的按钮；只说一次，之后不再占注意力。
// 不说具体理由（自评选了什么、上次哪类题错了）：每个词都解释一遍太啰嗦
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

/** 本轮跳过了哪几步。单字词的「Characters」、没有搭配的词的「Phrases」不算：那是没有这一页，不是跳过 */
const skippedSteps = ({ current, entry, skipCharacter = false, skipCollocation = false }: StepProgressProps) => {
  const absent = (key: string) => (skipCharacter && key === 'character') || (skipCollocation && key === 'collocation');
  const currentIndex = STEPS.findIndex(step => step.key === current);
  const entryIndex = Math.max(0, STEPS.findIndex(step => step.key === entry));
  // 当前步骤在入口之前（例如从后面的步骤点了「上一步」）时，按当前步骤为起点
  const startIndex = Math.min(entryIndex, Math.max(currentIndex, 0));
  return { absent, currentIndex, startIndex, skipped: STEPS.slice(0, startIndex).filter(step => !absent(step.key)) };
};

/**
 * 学习链路的步骤进度：字 → 词 → 搭配 → 例句 → 练习。放在顶栏里，和退出按钮一行；这一页叫什么由内容开头的大标题说。
 * 五段横条，当前一段宽一点、实心蓝，做过的浅蓝，没到的、跳过的灰。传了 onSelect 时每一段都能点，直接跳到那一步
 * （包括自评后跳过的步骤，想回头看也行）；左右滑动、← → 键照旧。
 * 单字词也是五段、「Characters」按没有画：以前单字词去掉这一格，页面先按五格画、词的数据到了再变四格，换页时跳一下
 */
export default function StepProgress(props: StepProgressProps) {
  const { onSelect } = props;
  const { absent, currentIndex, startIndex } = skippedSteps(props);
  return (
    <ol className="flex items-center gap-1.5" aria-label="Learning steps">
      {STEPS.map((step, index) => {
        const skipped = index < startIndex || absent(step.key);
        const done = !skipped && index < currentIndex;
        const active = index === currentIndex;
        const state = active ? 'current' : done ? 'done' : skipped ? 'skipped' : 'not started';
        const bar = <span aria-hidden="true" className={`block h-2 w-full rounded-full transition-colors ${active ? 'bg-ios-tint' : done ? 'bg-ios-tint-soft' : 'bg-ios-fill'}`} />;
        return (
          <li key={step.key} data-step={step.key} data-state={state} aria-current={active ? 'step' : undefined} className={`transition-[flex-grow] duration-300 motion-reduce:transition-none ${active ? 'flex-[2.2]' : 'flex-1'}`}>
            {onSelect && !active && !absent(step.key) ? (
              // 横条只有 8px 高，按钮有 44px：手指点得准
              <button
                type="button"
                onClick={() => onSelect(step.key)}
                title={step.label}
                aria-label={`${step.label}: ${state}. Go to this step`}
                className="w-full h-11 flex items-center rounded-lg hover:opacity-70 active:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
              >
                {bar}
              </button>
            ) : (
              <div className="h-11 flex items-center"><span className="sr-only">{`${step.label}: ${state}`}</span>{bar}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** 第一次跳过前面几步时说一句，能回去看（内容最上面，标题之前） */
export function SkippedStepsNote(props: StepProgressProps) {
  const { onSelect, ready = true } = props;
  const { skipped } = skippedSteps(props);
  const hasSkipped = skipped.length > 0 && Boolean(onSelect);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!ready || !hasSkipped || hintSeenInMemory || safeGetItem(HINT_SEEN_KEY) === '1') return;
    hintSeenInMemory = true;
    safeSetItem(HINT_SEEN_KEY, '1');
    setShow(true);
  }, [ready, hasSkipped]);
  if (!show || !hasSkipped) return null;
  const labels = skipped.map(step => step.label);
  return (
    <p className="mb-4 text-note text-ios-secondary text-balance">
      We skipped {labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`} this time.{' '}
      <button type="button" onClick={() => onSelect?.(skipped[0].key)} className="py-2 -my-2 font-semibold text-ios-tint hover:text-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint rounded">
        Look anyway
      </button>
    </p>
  );
}
