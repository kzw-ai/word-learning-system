import React, { useImperativeHandle, useRef } from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import { FlameIcon } from '@/components/app/icons';
import { Zh } from '@/components/app/PageTitle';
import { fitGloss, Gloss, useGlossFit } from '@/components/exercise/Gloss';
import { MarkedLine, OptionNote, wrongOption, type WrongOption } from '@/components/exercise/OptionNote';
import ZhText, { Phrases, Spoken, Unbroken } from '@/components/ZhText';
import { halfPart } from '@/components/learning/CharacterParts';
import { HandwritingThumb } from '@/components/learning/HandwritingPad';
import ResultSheet from '@/components/learning/ResultSheet';
import WordNotes from '@/components/learning/WordNotes';
import StrokeOrderAnimation from '@/components/learning/StrokeOrderAnimation';
import type { WordData } from '@/hooks/useWordData';
import { autoPlayOn } from '@/src/lib/autoPlay';
import { curly, definitionPlain, definitionSenses, keepReading, splitMeanings } from '@/src/lib/definition';
import { normaliseAnswer } from '@/src/lib/exercise/answers';
import type { WroteInstead } from '@/src/lib/exercise/soundAlikes';
import { answerPhrase, answerSentence, briefMeaning, everyMeaning, isHanzi, type AnswerText, type FillMode } from '@/src/lib/exercise/questions';
import { isQuiet } from '@/src/lib/exercise/quiet';
import { facedSentence, isWholeWord, tidyTyped } from '@/src/lib/exercise/upper';
import type { Stroke } from '@/src/lib/handwriting';
import type { ExerciseQuestionPayload } from '@/src/lib/types';
import type { WordNotes as Notes } from '@/src/lib/wordNotes';

/** 自己写的字和标准写法并排对照，两个方格一样大（--pair 在下面按屏幕定，横过来的手机上小一号） */
const PAIR = 'var(--pair)';
/** 填字题：每个词性头一条意思加起来不超过这么多个字母，就写在两个方格右边（那一栏三行放得下） */
const BESIDE = 40;

/** 正确的那一条：中文、拼音、英文，右边是发音。lines 是英文最多几行（见 Gloss），整句的翻译不限 */
const AnswerLine = ({ answer, lines, label, onPlay, autoPlay = false }: { answer: AnswerText; lines?: string; label: string; onPlay: () => void; autoPlay?: boolean }) => (
  <div className="flex items-center gap-3">
    <div className="flex-1 min-w-0">
      {/* 整句比一条搭配长得多，字小一号 */}
      <p className={`font-semibold text-balance ${Array.from(answer.text).length > 10 ? 'text-[20px] leading-snug' : 'text-[26px] short:text-[24px] leading-tight'}`} lang="zh-CN">
        {answer.pieces ? <Spoken text={answer.text}>{answer.pieces.map((piece, i) => <Unbroken key={i}>{piece}</Unbroken>)}</Spoken> : <ZhText text={answer.text} />}
      </p>
      {answer.pinyin && <p className="mt-0.5 text-lead leading-snug font-medium tracking-normal text-ios-pinyin">{answer.pinyin}</p>}
      {answer.translation && (
        <p className="text-body leading-snug text-tidy text-ios-label">
          {lines ? <Gloss text={answer.translation} className={lines} /> : curly(answer.translation)}
        </p>
      )}
    </div>
    <span className="inline-flex rounded-full bg-ios-surface">
      <AudioPlayer text={answer.text} audioUrl={answer.audio} language="zh-CN" label={label} onPlay={onPlay} autoPlay={autoPlay} />
    </span>
  </div>
);

/** 「You wrote 她 tā “she”. This one is 他 “he”.」：写成了同音、形近的另一个字。虚字的意思是一句说明，本来就在括号里，不加引号；没有意思的只写字 */
const WroteAnother = ({ wrote, answer }: WroteInstead) => {
  // 整个不拆行：「(like -ly)」会在连字符后面断开
  const meaning = (text: string) => <span className="whitespace-nowrap">{text.startsWith('(') ? text : `“${text}”`}</span>;
  const hanzi = (char: string) => <span className="font-zh font-medium" lang="zh-CN">{char}</span>;
  return (
    <p className="text-body text-tidy text-ios-label" data-wrote-instead="">
      You wrote {hanzi(wrote.char)}{wrote.pinyin && <>{'\u00a0'}<span className="font-medium text-ios-pinyin">{wrote.pinyin}</span></>}{wrote.meaning && <> {meaning(wrote.meaning)}</>}. This one is {hanzi(answer.char)}{answer.meaning && <>{'\u00a0'}{meaning(answer.meaning)}</>}.
    </p>
  );
};

/**
 * 面板高了，上面的选项可能放不下：先收起「一轮末尾还会考」（data-comes-back），几处英文意思再写短一点，
 * 最后收起选错的那个词（data-option-note），正确答案不收。没有选错的那一行时，末尾还会考的那句不收：面板本来就矮。
 * 五级的词答错了面板里还有怎么用、和哪个词容易混（data-word-notes）：这几句最要紧，面板总归要高，只收「末尾还会考」那句。
 * 量的是从头看的时候最后一个选项露不露得全。直接改样式：页面紧接着就要把选项滚到看得见的地方，得先定下来
 */
const fitSheet = (sheet: HTMLElement) => {
  const note = sheet.querySelector<HTMLElement>('[data-option-note]');
  const comesBack = note && sheet.querySelector<HTMLElement>('[data-comes-back]');
  const glosses = Array.from(sheet.querySelectorAll<HTMLElement>('[data-gloss]'));
  const hide = (line: HTMLElement | null, hidden: boolean) => {
    if (line) line.style.display = hidden ? 'none' : '';
  };
  hide(note, false);
  hide(comesBack, false);
  glosses.forEach(gloss => fitGloss(gloss));
  const page = sheet.parentElement?.querySelector('[data-screen-scroll]');
  const options = page?.querySelectorAll('button[aria-pressed]');
  const body = sheet.firstElementChild;
  if (!page || !options?.length || !body) return;
  // 选项下面留 12px：滚到看得见时也留这么多（OptionGrid 的 scroll-my-3），少于它还是会挪
  const tooTall = () => options[options.length - 1].getBoundingClientRect().bottom - page.getBoundingClientRect().bottom + page.scrollTop > -12
    || body.scrollHeight > body.clientHeight + 1;
  const shorter = sheet.querySelector('[data-word-notes]') ? [() => hide(comesBack, true)] : [
    () => hide(comesBack, true),
    () => glosses.forEach(gloss => fitGloss(gloss, 2)),
    () => glosses.forEach(gloss => fitGloss(gloss, 1)),
    () => hide(note, true)
  ];
  shorter.forEach((step) => { if (tooTall()) step(); });
};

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
  /** 选择题里选错的那一项（第二次才选对的，是第一次选的）：说一句它是什么意思 */
  wrongPick?: string;
  /** 填字题交上去的那份答案：手写的笔迹，或者打的字 */
  fill?: { mode: FillMode; strokes: Stroke[]; text: string; hint: string | null; instead?: WroteInstead | null };
  onPlay: (id: string) => void;
  /** 五级的词：怎么用、和哪个词容易混。答错了才写 */
  notes?: Notes | null;
  /** 补部件：缺的部件是什么意思、读音（字页上的那句讲解） */
  about?: string;
  /** 补部件：选错的那一项（照笔画画的，见 wrongPart） */
  wrongOne?: WrongOption | null;
  /** 连词成句：答案是整句，不是这个词 */
  whole?: AnswerText;
  /** 补部件、连词成句答对了就念出来 */
  speak?: boolean;
  action: React.ReactNode;
}>(({ question, wordLabel, word, definition, correct, retried, streak, comesBack, wrongPick, fill, notes = null, onPlay, about, wrongOne, whole, speak = false, action }, ref) => {
  const meaning = definitionPlain(definition);
  // 几个词性的词（花：flower；to spend）题里用的不一定是第一条，只写第一条会对不上（「花钱」下面写 flower）
  const several = definitionSenses(definition).length > 1;
  // 顺带提一句这个词的意思时只写第一条：面板每高一行，上面的选项就可能被顶走
  const brief = several ? meaning : briefMeaning(definition);
  const phrase = answerPhrase(question, word);
  const sentence = question.type === 'choose_word' ? answerSentence(question, word) : null;
  // 五级的句子选词：整句就在上面的题干里，填好了，这里只写英文、放录音
  const inContext = question.type === 'collocation' ? facedSentence(question) : null;
  // 五级的打整词：写词、拼音、意思，不摆田字格。整句和它的英文、录音在上面的画板里
  const wholeWord = isWholeWord(question);
  // 搭配、整句上面已经带着拼音和英文。不再重复；搭配答错了多给一行这个词本身的意思（整句的英文已经有两三行，不再加；几个词性的也不加）
  const complete = phrase?.pinyin || sentence?.pinyin;
  const typed = fill?.mode === 'type' ? fill.text.trim() : '';
  const own = fill && !wholeWord && (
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

  // 填字题：意思写在方格右边，不加高面板；头一条就长的（吗：used at the end of a sentence…）在那一栏里会挤成五行，才放到方格下面。
  // 横过来的手机上面板矮、只有一个方格时右边宽：一律写在右边
  const fillMeanings = everyMeaning(definition);
  const below = Boolean(own) && fillMeanings.map(text => splitMeanings(text)[0]).join('; ').length > BESIDE;

  const sense = (phrase || sentence || inContext) && (!complete || (phrase && !correct && !several)) && brief && (
    <Gloss
      className={complete ? '[--lines:1]' : '[--lines:2]'}
      before={<><Zh className="font-medium text-ios-label">{wordLabel}</Zh>{!complete && word?.pinyin ? ` ${word.pinyin}` : ''}: </>}
      text={brief}
    />
  );
  // 答对了就念出来：关了自动播放、说了听不了的不出声
  const says = speak && correct && autoPlayOn() && !isQuiet();
  const wrong = wrongOne ?? wrongOption(question, wrongPick);
  const sheetRef = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => sheetRef.current as HTMLDivElement);
  useGlossFit(sheetRef, fitSheet);

  return (
    <ResultSheet
      ref={sheetRef}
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
      {!correct && !whole && (
        <p className="sr-only">
          {fill ? 'The answer is ' : `Correct answer: ${String.fromCharCode(65 + question.options.indexOf(question.correctAnswer))}. `}
          <span lang={isHanzi(question.correctAnswer) ? 'zh-CN' : 'en'}>{question.correctAnswer}</span>
        </p>
      )}
      <div className="flex flex-col gap-2 short:gap-1.5">
        {/* 搭配的英文题目里就有：矮屏上只写一行，这个词本身的意思也不写，少把选项顶上去 */}
        {phrase && <AnswerLine answer={phrase} lines={question.gloss ? '[--lines:3] short:[--lines:1]' : undefined} label="Play the phrase" onPlay={() => onPlay('answer-phrase')} />}
        {sentence && <AnswerLine answer={sentence} label="Play the sentence" onPlay={() => onPlay('answer-sentence')} />}
        {inContext && (
          <div className="flex items-center gap-3">
            <p className="flex-1 min-w-0 text-body leading-snug text-tidy text-ios-label" data-sentence-meaning="">{curly(inContext.translation)}</p>
            <span className="inline-flex rounded-full bg-ios-surface">
              <AudioPlayer text={inContext.text} audioUrl={inContext.audio} language="zh-CN" label="Play the sentence" onPlay={() => onPlay('answer-sentence')} />
            </span>
          </div>
        )}
        {/* 补部件：词、拼音、意思都在上面的画板里，这里只说缺的那块管什么，和整个词的发音 */}
        {about && (
          <div className="flex items-center gap-3">
            <p className="flex-1 min-w-0 text-body leading-snug text-tidy text-ios-label" data-about=""><Phrases text={keepReading(curly(about))} special={halfPart} /></p>
            <span className="inline-flex rounded-full bg-ios-surface">
              <AudioPlayer text={wordLabel} audioUrl={word?.audio || undefined} language="zh-CN" label="Play the word" onPlay={() => onPlay('answer-word')} autoPlay={says} />
            </span>
          </div>
        )}
        {question.type === 'definition' && !about && (
          <AnswerLine
            // 连词成句的英文就在上面的画板里，不再写一遍：地方留给排好的那几行
            answer={whole ? { ...whole, translation: '' } : { text: wordLabel, pinyin: word?.pinyin ?? '', translation: meaning, audio: word?.audio || undefined }}
            lines={whole ? undefined : '[--lines:3] short:[--lines:2] flat:[--lines:1]'}
            label={whole ? 'Play the sentence' : 'Play the word'}
            onPlay={() => onPlay(whole ? 'answer-sentence' : 'answer-word')}
            autoPlay={says}
          />
        )}
        {whole?.another && <p className="text-note text-ios-secondary" data-another="">Your order is right too.</p>}
        {wholeWord && (
          <>
            <AnswerLine
              answer={{ text: wordLabel, pinyin: word?.pinyin ?? '', translation: meaning, audio: word?.audio || undefined }}
              lines="[--lines:2]"
              label="Play the word"
              onPlay={() => onPlay('answer-word')}
            />
            {/* 打的和这个词不完全一样：答错了的，和答对了、带上旁边的字的（随时都） */}
            {typed && tidyTyped(typed) !== tidyTyped(question.correctAnswer) && (
              <MarkedLine correct={correct} label={correct ? 'Accepted' : 'Not this'} data-you-typed="">You typed <span className="font-zh font-medium text-ios-label" lang="zh-CN">{typed}</span></MarkedLine>
            )}
          </>
        )}
        {fill && !wholeWord && (
          <>
            {!correct && (fill.instead ? <WroteAnother {...fill.instead} /> : fill.hint && <p className="text-body text-ios-secondary">{fill.hint}</p>)}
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
                <p className={`text-note leading-snug text-tidy text-ios-label ${below ? 'hidden flat:block' : ''}`}><Gloss className="[--lines:3] narrow:[--lines:2] flat:[--lines:3]" text={fillMeanings} /></p>
              </div>
            </div>
            {below && <p className="flat:hidden text-note leading-snug text-tidy text-ios-label"><Gloss className="[--lines:2]" text={fillMeanings} /></p>}
          </>
        )}
        {/* 这个词本身的意思，和选错的那个词上下两行：行首一个勾、一个叉。答对了、没选错过时只有上面这一行，不用标 */}
        {sense && (correct && !wrong ? <p className="text-note leading-snug text-ios-secondary">{sense}</p>
          : <MarkedLine correct className={complete ? 'short:hidden' : ''}>{sense}</MarkedLine>)}
        {wrong && <MarkedLine correct={false} data-option-note=""><OptionNote option={wrong} /></MarkedLine>}
        {!correct && <WordNotes notes={notes} onSheet />}
        {comesBack && <p className={`text-note text-ios-secondary ${fill ? 'flat:hidden' : ''}`} data-comes-back="">You’ll see this one again at the end.</p>}
      </div>
    </ResultSheet>
  );
});
AnswerSheet.displayName = 'AnswerSheet';
export default AnswerSheet;
