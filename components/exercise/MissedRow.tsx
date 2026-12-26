import React from 'react';
import ZhText from '@/components/ZhText';
import type { WordData } from '@/hooks/useWordData';
import { curly } from '@/src/lib/definition';
import { asPractice } from '@/src/lib/exercise/kinds';
import { answerPhrase, answerSentence } from '@/src/lib/exercise/questions';
import type { PracticeQuestion } from '@/src/lib/types';

const NAMES: Record<PracticeQuestion['type'], string> = {
  definition: 'Meaning', meaning: 'Meaning', collocation: 'Phrase', choose_word: 'Sentence', fill_word: 'Writing', listen: 'Listening', part: 'Character', order: 'Word order'
};

/** 小结里一道第一次就答错的题：中文、英文，和考的是什么。word 是词条，没有时搭配用题目自带的英文 */
export default function MissedRow({ question, word, wordLabel, definition }: { question: PracticeQuestion; word: WordData | null; wordLabel: string; definition: string }) {
  // 补部件的字形题考的不是那句话，和单独的补部件一样写整个词
  const practice = asPractice(question);
  const answer = question.order ? { text: question.order.sentence, translation: question.order.translation }
    : answerPhrase(practice, word) ?? answerSentence(practice, word) ?? { text: wordLabel, translation: definition };
  return (
    <li className="ml-4 pr-4 min-h-[56px] py-2.5 flex items-center gap-3 border-t border-ios-separator first:border-t-0">
      <div className="flex-1 min-w-0">
        <p className="text-[18px] leading-snug font-medium text-balance" lang="zh-CN"><ZhText text={answer.text} /></p>
        {/* 整句的翻译不截断 */}
        {answer.translation && <p className={`text-note leading-snug text-ios-secondary ${question.order ? 'text-tidy' : 'line-clamp-2'}`}>{curly(answer.translation)}</p>}
      </div>
      <span className="shrink-0 text-note text-ios-secondary">
        {question.part ? NAMES.part : NAMES[question.type]}
      </span>
    </li>
  );
}
