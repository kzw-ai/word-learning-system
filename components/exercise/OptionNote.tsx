import React from 'react';
import { ResultIcon } from '@/components/app/icons';
import { Zh } from '@/components/app/PageTitle';
import { Gloss } from '@/components/exercise/Gloss';
import { curly } from '@/src/lib/definition';
import type { ExerciseQuestionPayload } from '@/src/lib/types';

/** 选错的那一项：它是哪个词、什么意思。byMeaning：选项本来就是英文意思（看词选意思），要说的是它是哪个词的 */
export interface WrongOption {
  word: string;
  meaning: string;
  byMeaning: boolean;
  /** 听音题：它怎么读。只差声调的，光写意思看不出错在哪 */
  pinyin?: string;
  /** 补部件的选项：照笔画画的部件（有的部件字体里没有） */
  drawn?: React.ReactNode;
  /** meaning 是读音，不是意思 */
  sound?: boolean;
}

/** 只说「不对」学不到东西，还要说选的是什么。没选错、素材里没有的为 null */
export const wrongOption = (question: ExerciseQuestionPayload, option: string | undefined): WrongOption | null => {
  if (!option || option === question.correctAnswer) return null;
  const word = question.optionWord?.[option];
  if (word) return { word, meaning: option, byMeaning: true };
  const meaning = question.optionMeaning?.[option];
  return meaning ? { word: option, meaning, byMeaning: false, pinyin: question.optionPinyin?.[option] } : null;
};

const Hanzi = ({ children }: { children: string }) => <Zh className="font-medium text-ios-label">{children}</Zh>;

/** 「重要: important」，听音题「买 mǎi: to buy」；选的是意思时「重要 means “important”.」 */
export const OptionNote = ({ option: { word, meaning, byMeaning, pinyin, drawn, sound } }: { option: WrongOption }) => (byMeaning
  ? <span className="block">{drawn ?? <Hanzi>{word}</Hanzi>} {sound ? <>sounds like {meaning}.</> : <>means “{curly(meaning)}”.</>}</span>
  : <Gloss className="[--lines:2]" before={<><Hanzi>{word}</Hanzi>{pinyin && <span className="font-medium text-ios-pinyin"> {pinyin}</span>}: </>} text={meaning} />);

/** 结果面板里「哪个词是什么意思」的一行，行首的小勾小叉说清是对的那个还是选错的那个 */
export const MarkedLine = ({ correct, label = correct ? 'Correct answer' : 'You picked', children, className = '', ...props }: React.HTMLAttributes<HTMLDivElement> & {
  correct: boolean;
  /** 读屏器把勾叉念成什么 */
  label?: string;
}) => (
  <div {...props} className={`flex items-start gap-1.5 text-note leading-snug text-ios-secondary ${className}`}>
    <ResultIcon correct={correct} className="w-4 h-4 mt-[2.5px]" label={label} />
    <div className="flex-1 min-w-0 text-tidy">{children}</div>
  </div>
);
