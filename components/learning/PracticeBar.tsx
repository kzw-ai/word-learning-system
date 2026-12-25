import React from 'react';

/** again：正在重新答的那一题（第一次选错后再选一次、一轮最后再考） */
export type QuestionState = 'todo' | 'now' | 'again' | 'right' | 'wrong';

const LOOK: Record<QuestionState, string> = {
  todo: 'bg-ios-fill', now: 'bg-ios-tint', again: 'bg-ios-amber-bar', right: 'bg-ios-green-bar', wrong: 'bg-ios-amber-bar'
};

const isCurrent = (state: QuestionState) => state === 'now' || state === 'again';

/** 一个词的练习最多七八题。混合复习一轮最多 28 题，一题一段会细得像条形码：连成一条，相邻颜色一样的看着就是一段；正在答的宽一点，两边各留 2px 白缝 */
const MAX_SEGMENTS = 10;

/** 练习的进度：一题一段，正在答的宽一点（第一次答是蓝的，重新答是琥珀），答对绿，答错琥珀（之后会再考一遍）。和学习页的步骤条同一个位置、同一个样子 */
export default function PracticeBar({ states, label, ...props }: React.HTMLAttributes<HTMLDivElement> & { states: QuestionState[]; label: string }) {
  if (states.length > MAX_SEGMENTS) {
    return (
      <div {...props} role="img" aria-label={label} className="flex h-2 rounded-full overflow-hidden">
        {states.map((state, i) => (
          <span key={i} className={`transition-[flex-grow,background-color] duration-300 motion-reduce:transition-none ${isCurrent(state) ? 'flex-[1.8] mx-0.5 first:ml-0 last:mr-0' : 'flex-1'} ${LOOK[state]}`} />
        ))}
      </div>
    );
  }
  return (
    <div {...props} role="img" aria-label={label} className="flex items-center gap-1.5">
      {states.map((state, i) => (
        <span key={i} className={`h-2 rounded-full transition-[flex-grow,background-color] duration-300 motion-reduce:transition-none ${isCurrent(state) ? 'flex-[1.8]' : 'flex-1'} ${LOOK[state]}`} />
      ))}
    </div>
  );
}
