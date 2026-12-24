import React from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import { FlameIcon } from '@/components/app/icons';
import ZhText from '@/components/ZhText';
import { HandwritingThumb } from '@/components/learning/HandwritingPad';
import ResultSheet from '@/components/learning/ResultSheet';
import StrokeOrderAnimation from '@/components/learning/StrokeOrderAnimation';
import type { WordData } from '@/hooks/useWordData';
import { curly, definitionPlain } from '@/src/lib/definition';
import { normaliseAnswer } from '@/src/lib/exercise/answers';
import { answerPhrase, answerSentence, briefMeaning, type AnswerText, type FillMode } from '@/src/lib/exercise/questions';
import type { Stroke } from '@/src/lib/handwriting';
import type { ExerciseQuestionPayload } from '@/src/lib/types';

/** 自己写的字和标准写法并排对照，两个方格一样大（--pair 在下面按屏幕定，横过来的手机上小一号） */
const PAIR = 'var(--pair)';

/** 题目里已经写着英文时，矮屏的面板只写第一条意思，后面几条收起来：少一行，选项就不会被顶走。分号在括号里的不拆 */
const splitGloss = (text: string): [string, string] => {
  const at = text.indexOf('; ');
  const first = text.slice(0, at);
  return at < 0 || first.split('(').length !== first.split(')').length ? [text, ''] : [first, text.slice(at)];
};

/** 正确的那一条：中文、拼音、英文，右边是发音。brief 是矮屏上只写哪一部分英文，和收起来的那部分 */
const AnswerLine = ({ answer, brief, label, onPlay }: { answer: AnswerText; brief?: [string, string]; label: string; onPlay: () => void }) => (
  <div className="flex items-center gap-3">
    <div className="flex-1 min-w-0">
      {/* 整句比一条搭配长得多，字小一号 */}
      <p className={`font-semibold text-balance ${Array.from(answer.text).length > 10 ? 'text-[20px] leading-snug' : 'text-[26px] short:text-[24px] leading-tight'}`} lang="zh-CN"><ZhText text={answer.text} /></p>
      {answer.pinyin && <p className="mt-0.5 text-lead leading-snug font-medium tracking-normal text-ios-pinyin">{answer.pinyin}</p>}
      {answer.translation && (
        <p className={`text-body leading-snug text-tidy text-ios-label ${brief ? 'line-clamp-3 short:line-clamp-1' : ''}`}>
          {brief ? <>{curly(brief[0])}{brief[1] && <span className="short:hidden">{curly(brief[1])}</span>}</> : curly(answer.translation)}
        </p>
      )}
    </div>
    <span className="inline-flex rounded-full bg-ios-surface">
      <AudioPlayer text={answer.text} audioUrl={answer.audio} language="zh-CN" label={label} onPlay={onPlay} />
    </span>
  </div>
);

/**
 * 答完一题的结果面板：对错、正确的词或整条搭配（整句）和发音；填字题是自己写的字和标准笔顺对照。
 * 下面的按钮由外面给（action）。放在 Screen 的 sheet 里
 */
const AnswerSheet = React.forwardRef<HTMLDivElement, {
  question: ExerciseQuestionPayload;
  /** 这道题的词：词形，和词条（拼音、录音、搭配、例句；没取到时只显示词形） */
  wordLabel: string;
  word: WordData | null;
  definition: string;
  correct: boolean;
  /** 不是第一次答这道题 */
  retried: boolean;
  /** 连着几道第一次就答对，两题以上显示小火苗 */
  streak: number;
  /** 这一轮最后还会再考它 */
  comesBack: boolean;
  /** 填字题交上去的那份答案：手写的笔迹，或者打的字 */
  fill?: { mode: FillMode; strokes: Stroke[]; text: string; hint: string | null };
  onPlay: (id: string) => void;
  action: React.ReactNode;
}>(({ question, wordLabel, word, definition, correct, retried, streak, comesBack, fill, onPlay, action }, ref) => {
  const meaning = definitionPlain(definition);
  // 顺带提一句这个词的意思时只写第一条：面板每高一行，上面的选项就可能被顶走
  const brief = briefMeaning(definition);
  const phrase = answerPhrase(question, word);
  const sentence = question.type === 'choose_word' ? answerSentence(question, word) : null;
  // 搭配、整句上面已经带着拼音和英文。不再重复；搭配答错了多给一行这个词本身的意思（整句的英文已经有两三行，不再加）
  const complete = phrase?.pinyin || sentence?.pinyin;
  const typed = fill?.mode === 'type' ? fill.text.trim() : '';
  const own = fill && (
    fill.mode === 'write' && fill.strokes.length > 0 ? <HandwritingThumb strokes={fill.strokes} size={PAIR} result={correct ? 'right' : 'wrong'} />
      // 打的就是答案字时不放：和右边的标准写法一模一样。用系统字体：楷体只收了词库里的字
      : typed && normaliseAnswer(typed) !== normaliseAnswer(question.correctAnswer) ? (
        <span
          className={`rounded-tile bg-ios-surface ring-2 ring-inset flex items-center justify-center overflow-hidden px-1.5 leading-none ${correct ? 'ring-ios-green' : 'ring-ios-red'}`}
          style={{ width: PAIR, height: PAIR, fontSize: Array.from(typed).length > 1 ? 26 : 54 }}
          lang="zh-CN"
        >
          {typed}
        </span>
      ) : null
  );

  return (
    <ResultSheet
      ref={ref}
      tabIndex={-1}
      data-feedback={correct ? 'correct' : 'wrong'}
      correct={correct}
      title={(
        <>
          <span>{!correct ? 'Not quite' : retried ? 'That’s it!' : streak >= 3 ? 'Excellent!' : 'Correct'}</span>
          {correct && !retried && streak >= 2 && (
            <span className="ml-auto inline-flex items-center gap-1 text-note font-semibold tracking-normal text-ios-secondary tabular-nums whitespace-nowrap">
              <FlameIcon size={18} />{streak} in a row
            </span>
          )}
        </>
      )}
      action={action}
    >
      {/* 正确的那项在上面标成了绿色：读屏器念一遍是哪一项 */}
      {!correct && (
        <p className="sr-only">
          {fill ? 'The answer is ' : `Correct answer: ${String.fromCharCode(65 + question.options.indexOf(question.correctAnswer))}. `}
          <span lang="zh-CN">{question.correctAnswer}</span>
        </p>
      )}
      <div className="flex flex-col gap-2 short:gap-1.5">
        {/* 搭配的英文题目里就有：矮屏上只写第一条，这个词本身的意思也不写，少把选项顶上去 */}
        {phrase && <AnswerLine answer={phrase} brief={question.gloss ? splitGloss(phrase.translation) : undefined} label="Play the phrase" onPlay={() => onPlay('answer-phrase')} />}
        {sentence && <AnswerLine answer={sentence} label="Play the sentence" onPlay={() => onPlay('answer-sentence')} />}
        {question.type === 'definition' && (
          <AnswerLine
            answer={{ text: wordLabel, pinyin: word?.pinyin ?? '', translation: meaning, audio: word?.audio || undefined }}
            brief={[brief, meaning.slice(brief.length)]}
            label="Play the word"
            onPlay={() => onPlay('answer-word')}
          />
        )}
        {fill && (
          <>
            {!correct && fill.hint && <p className="text-body text-ios-secondary">{fill.hint}</p>}
            {/* 另一种也对的写法（options），对错都告诉学习者 */}
            {question.options.length > 0 && <p className="text-body text-ios-secondary">Also accepted: <span lang="zh-CN">{question.options.join('、')}</span></p>}
            <div className="[--pair:88px] narrow:[--pair:72px] flat:[--pair:68px] flex flex-wrap items-start gap-x-4 gap-y-1">
              {/* 窄屏上两列只占方格那么宽，下面的字居中、两边伸出来一点，右边才放得下词和拼音 */}
              {own && (
                <div className="flex flex-col items-center narrow:w-[--pair]">
                  {own}
                  <span className="h-9 inline-flex items-center whitespace-nowrap text-note text-ios-secondary">{fill.mode === 'write' ? 'Your writing' : 'Your answer'}</span>
                </div>
              )}
              <div className="flex flex-col items-center narrow:w-[--pair]"><StrokeOrderAnimation character={question.correctAnswer} size={PAIR} /></div>
              <div className="flex-1 basis-[88px] min-w-0 pt-0.5">
                <p className="text-[24px] leading-tight font-semibold" lang="zh-CN">{wordLabel}</p>
                {word?.pinyin && <p className="mt-0.5 text-body leading-snug font-medium tracking-normal text-ios-pinyin">{word.pinyin}</p>}
                <p className="text-note leading-snug text-tidy text-ios-label line-clamp-3 narrow:line-clamp-2 flat:line-clamp-1">{briefMeaning(definition, true)}</p>
              </div>
            </div>
          </>
        )}
        {(phrase || sentence) && (!complete || (phrase && !correct)) && brief && (
          <p className={`text-note leading-snug text-ios-secondary ${complete ? 'line-clamp-1 short:hidden' : 'line-clamp-2'}`}>
            <span className="font-semibold text-ios-label" lang="zh-CN">{wordLabel}</span>{!complete && word?.pinyin ? ` ${word.pinyin}` : ''}: {brief}
          </p>
        )}
        {comesBack && <p className="text-note text-ios-secondary">You’ll see this one again at the end.</p>}
      </div>
    </ResultSheet>
  );
});
AnswerSheet.displayName = 'AnswerSheet';
export default AnswerSheet;
