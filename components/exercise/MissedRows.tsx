import React from 'react';
import { Clauses } from '@/components/ZhText';
import { TextWithTarget } from '@/components/learning/WordChip';
import type { WordData } from '@/hooks/useWordData';
import { curly } from '@/src/lib/definition';
import { asPractice } from '@/src/lib/exercise/kinds';
import { isSentenceChoice, isWholeWord } from '@/src/lib/exercise/upper';
import { answerPhrase, answerSentence } from '@/src/lib/exercise/questions';
import type { PracticeQuestion } from '@/src/lib/types';

const NAMES: Record<PracticeQuestion['type'], string> = {
  definition: 'Meaning', meaning: 'Meaning', collocation: 'Phrase', choose_word: 'Sentence', fill_word: 'Writing', listen: 'Listening', part: 'Character', order: 'Word order'
};

/** 考的是什么。五级的句子选词、打整词题型记的是搭配、填字，另有叫法 */
const nameOf = (question: PracticeQuestion): string =>
  (question.part ? NAMES.part : isWholeWord(question) ? 'Typing' : isSentenceChoice(question) ? NAMES.choose_word : NAMES[question.type]);

/** 一道第一次就答错的题。word 是词条，没有时搭配用题目自带的英文 */
export interface Missed {
  question: PracticeQuestion;
  word: WordData | null;
  wordLabel: string;
  definition: string;
}

/** 小结里写的中文、英文 */
const answerOf = ({ question, word, wordLabel, definition }: Missed): { text: string; translation: string } => {
  // 补部件的字形题考的不是那句话，和单独的补部件一样写整个词
  const practice = asPractice(question);
  return question.order ? { text: question.order.sentence, translation: question.order.translation }
    : answerPhrase(practice, word) ?? answerSentence(practice, word) ?? { text: wordLabel, translation: definition };
};

/**
 * 小结里第一次就答错的题：中文、英文，和考的是什么。中文相同的几道（同一个词听错、意思选错、部件补错）合成一行，
 * 下面写考过哪几样，不把同一个词写好几遍。full：意思写全，不限几行（一、二级的语法词，意思是一整句用法）。
 * shown：意思在上面写全了的那个词，这里不再写一遍
 */
export default function MissedRows({ items, full = false, shown }: { items: Missed[]; full?: boolean; shown?: string }) {
  const rows: { text: string; translation: string; names: string[]; whole: boolean; target?: string }[] = [];
  items.forEach(item => {
    const { text, translation } = answerOf(item);
    const name = nameOf(item.question);
    const same = rows.find(row => row.text === text);
    if (!same) rows.push({ text, translation: text === shown ? '' : translation, names: [name], whole: full || Boolean(item.question.order || item.question.face), target: item.question.face ? item.wordLabel : undefined });
    else if (!same.names.includes(name)) same.names.push(name);
  });
  return (
    <ul data-missed="">
      {rows.map(({ text, translation, names, whole, target }) => (
        <li key={text} className="ml-4 pr-4 min-h-[56px] py-2.5 flex items-center gap-3 border-t border-ios-separator first:border-t-0">
          <div className="flex-1 min-w-0">
            <p className="text-[18px] leading-snug font-medium text-balance" lang="zh-CN">{target ? <TextWithTarget text={text} target={target} /> : <Clauses text={text} />}</p>
            {/* 连词成句、五级那两种题的整句翻译总是写全 */}
            {translation && <p className={`text-note leading-snug text-ios-secondary ${whole ? 'text-tidy' : 'line-clamp-2'}`}>{curly(translation)}</p>}
            {names.length > 1 && <p className="mt-0.5 text-note leading-snug text-ios-secondary">{names.join(' · ')}</p>}
          </div>
          {names.length === 1 && <span className="shrink-0 text-note text-ios-secondary">{names[0]}</span>}
        </li>
      ))}
    </ul>
  );
}
