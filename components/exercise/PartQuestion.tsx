import React, { useEffect, useMemo } from 'react';
import { TextButton } from '@/components/app/PillButton';
import OptionGrid from '@/components/exercise/OptionGrid';
import type { WrongOption } from '@/components/exercise/OptionNote';
import PartStem, { glyphSide, PartGlyph, usePartData } from '@/components/exercise/PartStem';
import QuestionCard from '@/components/exercise/QuestionCard';
import { asPractice } from '@/src/lib/exercise/kinds';
import { briefMeaning } from '@/src/lib/exercise/questions';
import type { PartPuzzle, PracticeQuestion } from '@/src/lib/types';

/** 结果面板里用的：选错的部件（wrongPart），笔画数据和题干是同一份 */
export const usePartNotes = (puzzle: PartPuzzle | undefined) => {
  const { data } = usePartData(puzzle);
  return (picked: string | undefined): WrongOption | null => (puzzle ? wrongPart(puzzle, picked, data) : null);
};

/** 选错的部件是什么意思（或读什么），接在「再选一个」和结果面板里：「氵 means “water”.」 */
const wrongPart = (puzzle: PartPuzzle, picked: string | undefined, data: ReturnType<typeof usePartData>['data']): WrongOption | null => {
  const option = puzzle.options.find(({ part }) => part === picked);
  if (!option || option.part === puzzle.answer || !(option.meaning || option.pinyin)) return null;
  return {
    word: option.part,
    meaning: option.meaning ?? option.pinyin ?? '',
    byMeaning: true,
    sound: !option.meaning,
    drawn: data ? <><PartGlyph option={option} data={data} className="inline-block align-[-0.15em] h-[1.1em] max-w-[1.4em] mr-0.5 text-ios-label" /><span className="sr-only" lang="zh-CN">{option.part}</span></> : undefined,
  };
};

/**
 * 补部件：Which part is missing? 题干是整个词、缺一块的字，选项是四个部件。选错一次划掉再选。
 * 笔画数据取不到就画不出来，由外面换成别的题（onUnavailable）
 */
export default function PartQuestion({ question, word, pinyin, definition, selected, eliminated, revealed, correct, onChoose, onUnavailable, onWriteInstead, gridRef, noticeRef, children }: {
  question: PracticeQuestion & { part: PartPuzzle };
  word: string;
  pinyin: string;
  definition: string;
  selected: string;
  eliminated: string[];
  revealed: boolean;
  correct: boolean;
  onChoose: (part: string) => void;
  onUnavailable: () => void;
  /** 改成手写同一个字。单独的补部件题（平时就手写的字）没有 */
  onWriteInstead?: () => void;
  gridRef?: React.Ref<HTMLDivElement>;
  noticeRef?: React.Ref<HTMLDivElement>;
  /** 选项下面说一声（换了一道题之类） */
  children?: React.ReactNode;
}) {
  const puzzle = question.part;
  const { data, failed } = usePartData(puzzle);
  useEffect(() => {
    if (failed) onUnavailable();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failed]);
  const practice = asPractice(question);
  const side = useMemo(() => glyphSide(puzzle.options), [puzzle]);
  const optionOf = (part: string) => puzzle.options.find(option => option.part === part);
  return (
    <QuestionCard
      question={practice}
      word={word}
      mode="write"
      revealed={revealed}
      prompt={{
        title: 'Which part is missing?',
        stem: (
          <PartStem
            word={word} pinyin={pinyin} meaning={briefMeaning(definition)} puzzle={puzzle} data={data}
            picked={selected ? optionOf(selected) : undefined} revealed={revealed} animate={correct} missed={eliminated.length}
          />
        )
      }}
      tall
    >
      <OptionGrid
        options={practice.options}
        answer={practice.correctAnswer}
        selected={selected}
        eliminated={eliminated}
        revealed={revealed}
        wrongOf={option => wrongPart(puzzle, option, data)}
        onChoose={onChoose}
        gridRef={gridRef}
        noticeRef={noticeRef}
        // 笔画还没取到时空着，位置不变
        draw={part => {
          const option = optionOf(part);
          return <span className="block h-[calc(var(--opt,100px)*0.7)]">{option && data && <PartGlyph option={option} data={data} side={side} className="h-full aspect-square" />}</span>;
        }}
      />
      {children}
      {onWriteInstead && !revealed && (
        <TextButton className="mt-3 short:mt-1.5" onClick={onWriteInstead}>Write it instead</TextButton>
      )}
    </QuestionCard>
  );
}
