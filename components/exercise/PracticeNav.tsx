import React from 'react';
import NavBar, { NavIconButton, NavNote } from '@/components/app/NavBar';
import PracticeBar, { type QuestionState } from '@/components/learning/PracticeBar';

/** 练习的顶栏：左边退出，中间一题一段的进度，右边第几题。again：一轮最后再考第一次答错的题，不接着原来的题号往上数，单独标出来 */
export default function PracticeNav({ exitLabel, onExit, states, at, total, again = false }: {
  exitLabel: string;
  onExit: () => void;
  states: QuestionState[];
  /** 第几题（从 1 起）、一共几题；again 时是再考的第几题、一共几题 */
  at: number;
  total: number;
  again?: boolean;
}) {
  const count = (state: QuestionState) => states.filter(s => s === state).length;
  return (
    <NavBar
      left={<NavIconButton kind="close" label={exitLabel} onClick={onExit} />}
      center={<PracticeBar states={states} label={`So far: ${count('right')} right, ${count('wrong') + count('again')} missed`} data-round-progress="" />}
      right={again
        ? <NavNote label={`Once more: ${at} of ${total}`}>Once more · {at}/{total}</NavNote>
        : <NavNote label={`Question ${at} of ${total}`}>{at} of {total}</NavNote>}
    />
  );
}
