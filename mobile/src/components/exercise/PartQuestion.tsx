import { useEffect, type ComponentRef, type ReactNode, type Ref } from 'react';
import type { View } from 'react-native';
import OptionGrid from '@/components/exercise/OptionGrid';
import type { WrongOption } from '@/components/exercise/OptionNote';
import PartStem, { PartGlyph, type PartData } from '@/components/exercise/PartStem';
import QuestionCard from '@/components/exercise/QuestionCard';
import TextButton from '@/components/exercise/TextButton';
import { glyphSide } from '@/lib/exercise/glyph';
import { asPractice } from '@/lib/exercise/kinds';
import { firstSense } from '@/lib/exercise/questions';
import type { PartPuzzle, PracticeQuestion } from '@/lib/types';
import { useScreenClass } from '@/theme';

/** 选错的部件是什么意思（或读什么），接在「再选一个」和结果面板里：「氵 means “water”.」 */
export const wrongPart = (puzzle: PartPuzzle, picked: string | undefined, data: PartData['data']): WrongOption | null => {
  const option = puzzle.options.find(({ part }) => part === picked);
  if (!option || option.part === puzzle.answer || !(option.meaning || option.pinyin)) return null;
  return {
    word: option.part,
    meaning: option.meaning ?? option.pinyin ?? '',
    byMeaning: true,
    sound: !option.meaning,
    drawn: data ? height => <PartGlyph option={option} data={data} height={height} /> : undefined,
  };
};

/**
 * 补部件（同网页 PartQuestion）：Which part is missing? 题干是整个词、缺一块的字，选项是四个部件。选错一次划掉再选。
 * 笔画（parts，外面用 usePartData 取：它没到时外面的 Check 也不能用）没到时转圈、不能选；
 * 取不到就画不出来，由外面换成别的题（onUnavailable）
 */
export default function PartQuestion({ turn, question, parts: { data, failed }, word, pinyin, definition, selected, eliminated, revealed, correct, onChoose, onUnavailable, onWriteInstead, ref, children }: {
  /** 第几次出题，见 QuestionCard */
  turn: string;
  question: PracticeQuestion & { part: PartPuzzle };
  parts: PartData;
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
  /** 几个选项外面那层：结果面板不盖住它 */
  ref?: Ref<ComponentRef<typeof View>>;
  /** 选项下面说一声（换了一道题之类） */
  children?: ReactNode;
}) {
  const { short } = useScreenClass();
  const puzzle = question.part;
  useEffect(() => {
    if (!failed) return;
    // 重考同一道、一出来就知道取不到时，外面换题的清理还没跑完：排在它后面，不然刚改成手写又被清掉
    const timer = setTimeout(onUnavailable);
    return () => clearTimeout(timer);
    // 只在取不到的那一下报一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failed]);
  const practice = asPractice(question);
  const side = glyphSide(puzzle.options);
  const optionOf = (part: string) => puzzle.options.find(option => option.part === part);
  return (
    <QuestionCard
      turn={turn}
      question={practice}
      word={word}
      mode="write"
      revealed={revealed}
      prompt={{
        title: 'Which part is missing?',
        stem: (
          <PartStem
            word={word} pinyin={pinyin} meaning={firstSense(definition)} puzzle={puzzle} data={data}
            picked={selected ? optionOf(selected) : undefined} revealed={revealed} animate={correct} missed={eliminated.length > 0}
          />
        ),
      }}
    >
      <OptionGrid
        ref={ref}
        options={practice.options}
        answer={practice.correctAnswer}
        selected={selected}
        eliminated={eliminated}
        revealed={revealed}
        wrongOf={option => wrongPart(puzzle, option, data)}
        onChoose={onChoose}
        waiting={!data}
        draw={{
          // 笔画还没取到时空着，位置不变
          glyph: (part, height, color) => {
            const option = optionOf(part);
            return option && data ? <PartGlyph option={option} data={data} side={side} height={Math.round(height * 0.7)} color={color} /> : null;
          },
          // 念部件和它的意思（读音）：看不见它长什么样
          spoken: part => {
            const says = optionOf(part)?.meaning ?? optionOf(part)?.pinyin;
            return says ? `${part}, ${says}` : part;
          },
        }}
      />
      {children}
      {onWriteInstead && !revealed && <TextButton title="Write it instead" onPress={onWriteInstead} style={short ? { marginTop: 6 } : undefined} />}
    </QuestionCard>
  );
}
