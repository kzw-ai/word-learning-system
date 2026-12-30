import React from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import { Panel } from '@/components/app/Section';
import { Phrases } from '@/components/ZhText';
import PhraseStem, { fitsTiles, joined } from '@/components/exercise/PhraseStem';
import Stem, { FILLED } from '@/components/learning/Stem';
import { RubyText } from '@/components/learning/WordBlocks';
import { curly, definitionSenses, splitLastAside } from '@/src/lib/definition';
import { parseFillHint } from '@/src/lib/fillHint';
import { hasLongOptions, questionTitle, type AnswerText, type FillMode } from '@/src/lib/exercise/questions';
import { isSentenceChoice, isWholeWord } from '@/src/lib/exercise/upper';
import { stemWords, tilePinyin } from '@/src/lib/exercise/reading';
import type { ExerciseQuestionPayload } from '@/src/lib/types';

/**
 * 选择题答完，底栏换成更高的结果面板，选项一格都不能挪、也不能被面板盖住。画板高度跟内容走，能让的是选项一格的高度（--opt）：
 * --free 是整个应用的高度减掉刘海、底部安全区和快捷键说明；再减掉顶栏、说明、画板、留白和结果面板，剩下的两行平分，最高 100px。
 * 用手点的一格不小于 56px，鼠标点的可以到 48px（--least）。矮屏上放不下的话还是会滚（练习页滚到刚好露出选项）
 */
const FREE = '[--kbd:0px] [--least:56px] mouse:[--kbd:32px] mouse:[--least:48px] [--free:calc(var(--app-h)-var(--safe-t)-var(--safe-b)-var(--kbd))]';
const TILES = `${FREE} [--opt:clamp(60px,calc((var(--free)-653px)/2),100px)] short:[--opt:clamp(var(--least),calc((var(--free)-541px)/2),72px)]`;
const TALL_TILES = `${FREE} [--opt:clamp(60px,calc((var(--free)-660px)/2),100px)] short:[--opt:clamp(var(--least),calc((var(--free)-570px)/2),68px)]`;

/** 说明：做什么。小字、灰的，主角是下面的题干 */
const Instruction = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => (
  <h1 className={`text-lead short:text-body leading-snug font-semibold text-ios-secondary ${className}`}>{children}</h1>
);

/** 释义越长字越小：短的一两行大字，最长的一百多个字母也不撑出一大块 */
const definitionSize = (length: number) => (length <= 40 ? 'text-[30px] short:text-[25px] leading-[1.2] font-bold tracking-[-0.03em]'
  : length <= 80 ? 'text-[24px] short:text-[21px] leading-[1.25] font-bold tracking-[-0.025em]' : 'text-[20px] short:text-[18px] leading-[1.35] font-semibold tracking-[-0.015em]');

/** 释义题的题干：每条意思上面一行小字是词性。asideBelow：最后的补充另起一行、小一号，大字不断在括号中间（一、二级） */
const DefinitionStem = ({ definition, asideBelow }: { definition: string; asideBelow: boolean }) => {
  const senses = definitionSenses(definition).map(sense => {
    const { main, aside } = asideBelow ? splitLastAside(sense.text) : { main: sense.text, aside: null };
    return { ...sense, text: main, aside };
  });
  const size = definitionSize(definition.length - senses.reduce((n, { aside }) => n + (aside ? aside.length + 1 : 0), 0));
  return (
    <span className="flex flex-col gap-2.5">
      {senses.map((sense, i) => (
        <span key={i} className="block">
          {sense.pos && <span className="block mb-1.5 short:mb-1 text-note font-medium text-ios-secondary">{sense.pos}</span>}
          <span className={`block text-balance ${size}`}>{asideBelow ? <Phrases text={sense.text} weight="" /> : sense.text}</span>
          {sense.aside && <span className="block mt-1.5 text-[19px] short:text-[17px] leading-snug font-medium text-balance text-ios-secondary">{sense.aside}</span>}
        </span>
      ))}
    </span>
  );
};

/** 一、二级的题干：每个词上面标着拼音，考的词里缺的那个字（搭配题是整个词）是空位。叠字词（哥哥）两个字一起空：只空一个的话，旁边那个就是答案 */
const RubyStem = ({ stem: { text, words }, missing, filled, tone, className }: {
  stem: NonNullable<ReturnType<typeof stemWords>>;
  /** 缺的字，或者整个词 */
  missing: string;
  filled?: string | null;
  tone: 'right' | 'picked';
  className: string;
}) => {
  const whole = missing.length > 1;
  // 空着和填上一样高：填上以后整句不往下挪
  const slot = (key: number) => (filled
    ? <span key={key} className={`mx-[0.12em] rounded-[8px] inline-block align-top h-[1.25em] text-center leading-[1.25] ${whole ? 'px-[0.3em]' : 'w-[1.2em]'} ${FILLED[tone]}`}>{filled}</span>
    : <span key={key} className={`mx-[0.12em] rounded-[8px] inline-block align-top h-[1.25em] border-2 border-dashed ${whole ? 'w-[2.4em] border-[#b3bac9]' : 'w-[1.2em] border-ios-tint bg-ios-tint-bg'}`} />);
  // 读屏器念整句，空位念 blank。叠字词（妈妈）缺两个字，念两次
  const spoken = words.map((item, i) => (item.target
    ? <React.Fragment key={i}>{item.zh.split(missing).map((piece, n) => <React.Fragment key={n}>{n > 0 && <span lang="en"> (blank) </span>}{piece}</React.Fragment>)}</React.Fragment>
    : item.zh));
  return (
    <RubyText
      words={words}
      sentence={filled ? text : <>{spoken}</>}
      className={className}
      gap="mb-2.5"
      // 空位比一个字宽的那点，同 slot 里的宽度和左右留白
      targetEms={whole ? 0.84 : 0.44 * words.reduce((n, item) => (item.target ? item.zh.split(missing).length - 1 : n), 0)}
      target={word => (whole ? slot(0) : Array.from(word).map((char, i) => (char === missing ? slot(i) : <React.Fragment key={i}>{char}</React.Fragment>)))}
    />
  );
};
const RUBY_SIZE = '[--pinyin:16px] text-[25px] short:text-[23px] narrow:text-[23px] narrow:[--pinyin:15px]';

/**
 * 一道题：一行小字写要做什么，浅灰画板里是题干，作答的地方由 children 给（选择题放在画板下面，填字题放在画板里、题干下面）。
 * 揭晓（revealed）以后空位里放正确答案，答对答错都一样：错的只在选项上标红，学习者最后看到、听到的是对的那条。
 * 只管显示，选了什么、揭晓没有都由外面传进来。横过来的手机左右两栏：左边题干，右边作答
 */
export default function QuestionCard({ question, word, mode, revealed, selected, copying = false, copyPinyin, tracing = false, sentence, sentenceAudioRef, onPlaySentence, prompt, tall = false, beginner = false, children }: {
  question: ExerciseQuestionPayload;
  /** 正在练的词。空位是词里的一个字时，折行不拆开这个词 */
  word: string;
  mode: FillMode;
  /** 答案揭晓了没有。第一次选错、还能再选时没有揭晓 */
  revealed: boolean;
  /** 选择题选中、还没揭晓的那一项，直接填进空位 */
  selected?: string;
  /** 填字题答错以后照着再写一遍：给出答案字（打整词是整个词） */
  copying?: boolean;
  /** 照着再打整词：这个词的拼音，用拼音输入法打要知道怎么拼 */
  copyPinyin?: string;
  /** 填字题：手写格里垫着字，照着描（一、二级第一次练习） */
  tracing?: boolean;
  /**
   * 填字题整句的英文和发音，答完才给：不然不用想就知道缺哪个字。一、二级的英文答题前就给：拼音本来就写着，考的是字形，
   * 句子里别的词又多半没学过，没有英文分不出 tā 是 他 还是 她。五级的打整词也是答题前就给：没有英文，说得通的词太多
   */
  sentence?: AnswerText | null;
  sentenceAudioRef?: React.Ref<HTMLDivElement>;
  onPlaySentence?: () => void;
  /** 换掉说明和题干：混合复习的听音选词、看词选意思（见 components/review/），版式照选择题 */
  prompt?: { title: string; stem: React.ReactNode };
  /** 题干比别的选择题高（补部件：田字格下面还有拼音和意思），选项让出来一点 */
  tall?: boolean;
  /** 一、二级的词 */
  beginner?: boolean;
  children?: React.ReactNode;
}) {
  const title = prompt?.title ?? questionTitle(question, mode, tracing);
  const wholeWord = isWholeWord(question);

  if (question.type === 'fill_word') {
    const { stem, hint, initialOnly } = parseFillHint(question.question, question.reading !== undefined);
    const ruby = stemWords(question, word, revealed);
    return (
      // 横过来的手机：整块当画板，标题和句子在左、手写格在右，竖着排的话格子会被底栏切掉、写不下一个字
      <main className={`flex-1 flex flex-col flat:bg-ios-bg flat:rounded-panel flat:p-4 ${revealed ? '' : 'flat:grid flat:grid-cols-[1fr_auto] flat:grid-rows-[auto_1fr] flat:gap-x-5'}`}>
        {/* 矮屏上答完就不再写要做什么：地方留给句子和结果面板 */}
        <Instruction className={`mb-3 flat:mb-1.5 ${revealed ? 'short:sr-only' : ''}`}>{title}</Instruction>
        {/* 手写时画板撑满，格子尽量大；打字时跟内容走，输入框靠上，手机键盘弹出来也挡不住 */}
        <Panel className={`p-5 short:p-4 flex flex-col flat:contents ${revealed || mode === 'type' ? '' : 'flex-1'}`}>
          <div className="flat:col-start-1">
            {ruby ? (
              <div data-stem="" className="-mb-2.5"><RubyStem stem={ruby} missing={question.correctAnswer} filled={revealed ? question.correctAnswer : null} tone="right" className={RUBY_SIZE} /></div>
            ) : (
              <p
                className={`leading-[1.5] font-medium text-balance ${stem.length > 28 ? 'text-[21px] short:text-[20px]' : 'text-[23px] short:text-[21px]'}`}
                lang="zh-CN"
                data-stem=""
              >
                {wholeWord ? <Stem text={joined(stem)} answer={revealed ? question.correctAnswer : null} typing />
                  : <Stem text={stem} answer={revealed ? question.correctAnswer : null} word={word} oneChar />}
              </p>
            )}
            {(ruby || wholeWord) && !revealed && sentence?.translation && (
              <p className="mt-2 short:mt-1.5 text-body short:text-note leading-snug text-tidy text-ios-label" data-sentence-hint="">{curly(sentence.translation)}</p>
            )}
            {copying && !revealed ? (
              // 照着再写：答案字放在这里对照
              <p className="mt-2 flex items-center gap-3 text-body font-semibold text-ios-secondary">
                {wholeWord ? 'Type this word:' : mode === 'write' ? 'Copy this character:' : 'Type this character:'}
                {wholeWord ? <span className="flex flex-wrap items-baseline gap-x-2 text-ios-label"><span className="font-zh font-semibold text-[28px] short:text-[26px] leading-tight whitespace-nowrap" lang="zh-CN">{question.correctAnswer}</span>{copyPinyin && <span className="text-body font-medium tracking-normal text-ios-pinyin">{copyPinyin}</span>}</span>
                  : <span className="font-hanzi font-normal text-[40px] short:text-[34px] leading-none text-ios-label" lang="zh-CN">{question.correctAnswer}</span>}
              </p>
            ) : hint && !revealed && (
              // 括号里的字母是答案那个字的拼音提示（还能填别的字时才给）
              // 放在白色小块里，只给了开头的写成「l…」：单独一个 l 像一条竖线
              <p className="mt-1.5 text-body text-ios-secondary">
                {initialOnly ? 'Its pinyin starts with ' : 'Its pinyin is '}
                <b className="ml-0.5 px-2 py-0.5 rounded-md bg-ios-surface font-semibold text-ios-label whitespace-nowrap">{hint}{initialOnly && '…'}</b>
              </p>
            )}
            {revealed && sentence && (
              <div className="mt-2 flex items-center gap-3">
                <p className="flex-1 min-w-0 text-body leading-snug text-tidy text-ios-label" data-sentence-meaning={sentence.translation ? '' : undefined}>{curly(sentence.translation)}</p>
                <span ref={sentenceAudioRef} className="inline-flex">
                  <AudioPlayer text={sentence.text} audioUrl={sentence.audio} language="zh-CN" variant="soft" label="Play the sentence" onPlay={onPlaySentence} />
                </span>
              </div>
            )}
          </div>
          {children}
        </Panel>
      </main>
    );
  }

  const filled = revealed ? question.correctAnswer : selected;
  const tone = revealed ? 'right' : 'picked';
  const long = hasLongOptions(question.options);
  const isDefinition = question.type === 'definition';
  // 五级的句子选词：总是照句子排，空位宽窄固定
  const inSentence = isSentenceChoice(question);
  const tiles = question.type === 'collocation' && !inSentence && fitsTiles(question.question, question.options, question.correctAnswer, word);
  const ruby = question.type === 'collocation' && !tiles ? stemWords(question, word, revealed) : null;
  return (
    <main className={`${tall ? TALL_TILES : TILES} flex-1 flex flex-col flat:grid flat:grid-cols-2 flat:grid-rows-[auto_1fr] flat:gap-x-5`}>
      <Instruction className="mb-3 flat:mb-2">{title}</Instruction>
      <Panel className={`shrink-0 flex flex-col justify-center ${isDefinition ? 'p-6 short:px-5 short:py-4' : 'p-5 short:py-4 gap-4 short:gap-3'} ${inSentence ? 'min-h-[130px] short:min-h-[96px]' : long ? 'min-h-[130px]' : isDefinition ? 'min-h-[170px] short:min-h-[130px] short:narrow:min-h-[100px]' : 'min-h-[190px] short:min-h-[150px]'} flat:min-h-0 flat:self-start`}>
        {/* 释义题的题干是英文释义，学习者自己读；不给朗读 */}
        {prompt || ruby ? <div data-stem="">{prompt?.stem ?? <RubyStem stem={ruby!} missing={question.correctAnswer} filled={filled} tone={tone} className={RUBY_SIZE} />}</div> : <p lang={isDefinition ? 'en' : 'zh-CN'} data-stem="" className={tiles || isDefinition ? '' : `${inSentence ? 'text-[22px] short:text-[20px] leading-[1.55]' : 'text-[24px] short:text-[22px] leading-[1.6]'} font-medium text-balance`}>
          {isDefinition ? <DefinitionStem definition={question.question} asideBelow={beginner} />
            : tiles ? <PhraseStem stem={question.question} options={question.options} filled={filled} tone={tone} pinyin={tilePinyin(question, word, revealed)} />
              : <Stem text={question.type === 'collocation' ? joined(question.question) : question.question} answer={filled} tone={tone} word={inSentence ? undefined : word} />}
        </p>}
        {/* 搭配的英文意思：「知道 ( )」后面几乎什么词都能接上，按意思选才只有一个答案 */}
        {question.type === 'collocation' && question.gloss && <p className="text-[20px] short:text-[18px] leading-snug font-medium tracking-[-0.015em] text-tidy" lang="en">{curly(question.gloss)}</p>}
      </Panel>
      <div className="mt-5 short:mt-4 flat:mt-0 flat:col-start-2 flat:row-start-1 flat:row-span-2">{children}</div>
    </main>
  );
}
