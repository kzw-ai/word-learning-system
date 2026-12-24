import React, { useEffect, useState, type RefObject } from 'react';
import { BookOpen, LayoutGrid } from 'lucide-react';
import AudioPlayer from '@/components/AudioPlayer';
import CollocationText, { cleanCollocation, TextWithTarget } from '@/components/CollocationText';
import { Card, Section } from '@/components/app/Section';
import StrokeOrderAnimation from '@/components/learning/StrokeOrderAnimation';
import type { WordData } from '@/hooks/useWordData';
import { curly, definitionSenses } from '@/src/lib/definition';
import { pinyinLine, toneMarks } from '@/src/lib/pinyinLine';

/**
 * 四个学习页的内容（同 App 对应的页面）。每页只放这一步的内容，前面学过的点步骤条回去看；
 * 汉字、拼音、释义都是黑灰，蓝色只给能点的东西
 */

const EmptyNote = ({ children }: { children: React.ReactNode }) => (
  <p className="mt-6 desk:mb-6 laptop:mb-7 text-center text-[15px] desk:text-[17px] text-ios-secondary">{children}</p>
);

/** 白底列表里的一行：行间的细线从文字左边开始，不贯穿整行 */
const ROW = 'flex gap-3 pr-3 desk:pr-4 border-t border-ios-separator first:border-t-0';
const LIST = 'pl-4 desk:pl-5';

/** 词性：灰底小标签，全站一个样 */
const PosTag = ({ children }: { children: string }) => (
  <span className="mr-1.5 px-1.5 py-px rounded-md bg-ios-fill text-sm font-semibold leading-normal align-[0.1em] whitespace-nowrap text-ios-secondary">{children}</span>
);

/** 释义排成一段：每个词性前面带标签（一个字的释义、释义题的题干） */
export const Senses = ({ definition }: { definition: string }) => (
  <>
    {definitionSenses(definition).map((sense, i) => (
      <React.Fragment key={i}>
        {i > 0 && '; '}
        {/* 标签后面可以换行：不然标签加上粘住的一条意思放不下时，会从单词中间断开（appointmen / t） */}
        {sense.pos && <><PosTag>{sense.pos}</PosTag><wbr /></>}
        {sense.text}
      </React.Fragment>
    ))}
  </>
);

/** 词页开头：楷体大字居中，拼音和发音紧跟在下面。电脑上拼音和发音并成一行，省出高度，整页不用滚动 */
export function WordHero({ word, audio }: { word: WordData; audio?: RefObject<HTMLSpanElement> }) {
  return (
    <div className="bg-ios-surface rounded-[22px] desk:rounded-3xl px-5 py-8 short:py-5 desk:py-6 laptop:py-4 flex flex-col items-center gap-2 laptop:gap-1">
      <h2
        className="font-hanzi text-ios-label leading-[1.2] whitespace-nowrap [--col:min(100vw,480px)] desk:[--col:640px] [--hero:80px] short:[--hero:68px] desk:[--hero:92px] laptop:[--hero:76px]"
        // 四字以上的词在手机上按屏幕宽度缩小，不折行
        style={{ fontSize: `min(var(--hero), calc((var(--col) - 5.5rem) / ${Math.max(1, Array.from(word.hanzi).length)}))` }}
        lang="zh-CN"
      >
        {word.hanzi}
      </h2>
      <div className="flex flex-col desk:flex-row items-center gap-4">
        <p className="text-2xl desk:text-[28px] laptop:text-2xl font-medium text-ios-pinyin">{word.pinyin}</p>
        <span ref={audio} className="inline-flex">
          <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" variant="circle" label="Play the word" />
        </span>
      </div>
    </div>
  );
}

/**
 * 释义：素材里多个词性用「 | 」隔开（「n. science | adj. scientific」），拆成几段；
 * 每段开头的词性缩写做成灰底小标签，后面是释义
 */
export function DefinitionBlock({ word }: { word: WordData }) {
  const senses = definitionSenses(word.definition);
  return (
    <Section title="Meaning" icon={BookOpen}>
      <Card className="p-4 desk:px-5 desk:py-6 laptop:py-4 flex flex-col gap-3">
        {senses.length === 0 && <p className="text-[17px] text-ios-secondary">No definition yet.</p>}
        {senses.map((sense, i) => (
          // 词性和释义排在一行：两条释义在小屏上少占两行，下面的「Characters」露得出来
          <div key={i} className="flex items-baseline gap-2.5">
            {sense.pos && <span className="shrink-0 px-2 py-0.5 rounded-md bg-ios-fill text-sm desk:text-[15px] font-semibold text-ios-secondary">{sense.pos}</span>}
            <p className="flex-1 min-w-0 text-[17px] desk:text-xl leading-snug text-tidy text-ios-label">{sense.text}</p>
          </div>
        ))}
      </Card>
    </Section>
  );
}

/** 词页下面的逐字拆解。单字词拆不出字，不显示 */
export function CharacterBreakdown({ word }: { word: WordData }) {
  const characters = word.characters ?? [];
  if (characters.length === 0) return null;
  return (
    <Section title="Characters" icon={LayoutGrid}>
      <Card className={LIST}>
        {characters.map((item, i) => (
          <div key={`${item.character}-${i}`} className="group flex items-center gap-3 desk:gap-4">
            <span className="my-3 w-[52px] h-[52px] desk:w-14 desk:h-14 laptop:w-[52px] laptop:h-[52px] rounded-xl bg-ios-bg flex items-center justify-center shrink-0 font-hanzi text-[30px] desk:text-[32px] laptop:text-[30px] leading-none text-ios-label" lang="zh-CN">
              {item.character}
            </span>
            {/* 分隔线从字块右边开始 */}
            <div className="flex-1 min-w-0 self-stretch py-3 pr-3 desk:pr-4 flex items-center gap-3 border-t border-ios-separator group-first:border-t-0">
              <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                <span className="text-[17px] desk:text-lg font-semibold text-ios-pinyin">{toneMarks(item.pinyin)}</span>
                <span className="text-[15px] desk:text-[17px] leading-snug text-ios-secondary break-words"><Senses definition={item.definition} /></span>
              </div>
              <AudioPlayer text={item.character} audioUrl={item.audio || undefined} language="zh-CN" label={`Play character ${i + 1}`} />
            </div>
          </div>
        ))}
      </Card>
    </Section>
  );
}

/**
 * 字页：每个字一张卡，笔顺动画是主角，下面是拼音、发音和释义。
 * 几个字的动画依次播放，播完一个再播下一个。电脑上按字数并排，省得上下滚动
 */
export function CharacterCards({ word }: { word: WordData }) {
  const characters = word.characters ?? [];
  const [playUpTo, setPlayUpTo] = useState(0);
  useEffect(() => setPlayUpTo(0), [word.id]);
  if (characters.length === 0) return <EmptyNote>No character breakdown for this word.</EmptyNote>;
  const columns = characters.length === 3 || characters.length > 4 ? 'desk:grid-cols-3' : characters.length > 1 ? 'desk:grid-cols-2' : '';
  return (
    <div className={`grid gap-4 ${columns}`}>
      {characters.map((item, i) => (
        <div key={`${word.id}-${i}`} className="min-w-0 bg-ios-surface rounded-[22px] p-5 desk:px-4 desk:py-6 laptop:py-5 flex flex-col items-center gap-2">
          <StrokeOrderAnimation
            character={item.character}
            size={156}
            autoPlay={i <= playUpTo}
            onComplete={() => setPlayUpTo(prev => Math.max(prev, i + 1))}
          />
          {/* 喇叭挂在拼音右边、不占位：拼音和上面的字在同一条中线上 */}
          <div className="relative flex items-center">
            <p className="text-[22px] desk:text-2xl font-medium text-ios-pinyin"><span className="sr-only" lang="zh-CN">{item.character}, </span>{toneMarks(item.pinyin)}</p>
            <span className="absolute left-full ml-2 inline-flex">
              <AudioPlayer text={item.character} audioUrl={item.audio || undefined} language="zh-CN" label={`Play character ${i + 1}`} />
            </span>
          </div>
          <p className="max-w-full text-base desk:text-[17px] leading-snug text-center text-balance text-ios-secondary break-words"><Senses definition={item.definition} /></p>
        </div>
      ))}
    </div>
  );
}

// 八成多的词只有一条例句、一两条搭配：照列表的字号排，一屏八成是空的，前一页的大字到这里突然变成小字。
// 只有一两条时放大，和词页的主卡一个分量
const FEW = 2;

export function CollocationList({ word }: { word: WordData }) {
  const collocations = word.collocations ?? [];
  if (collocations.length === 0) return <EmptyNote>No phrases for this word.</EmptyNote>;
  const big = collocations.length <= FEW;
  return (
    <Card className={LIST}>
      {collocations.map((item, i) => (
        <div key={i} className={`${ROW} items-center ${big ? 'py-6 short:py-5' : 'py-3.5 desk:py-4'}`}>
          <div className={`flex-1 min-w-0 flex flex-col ${big ? 'gap-2' : 'gap-1'}`}>
            <p
              className={`font-medium text-ios-label ${big ? 'text-[28px] short:text-2xl desk:text-[32px] laptop:text-[28px] leading-tight' : 'text-xl desk:text-2xl laptop:text-[22px] leading-7 desk:leading-8'}`}
              lang="zh-CN"
            >
              <CollocationText text={item.collocation} target={word.hanzi || word.pinyin} />
            </p>
            {item.translation && <p className={`leading-snug text-tidy text-ios-secondary desk:text-[17px] ${big ? 'text-[17px]' : 'text-[15px]'}`}>{curly(item.translation)}</p>}
          </div>
          <AudioPlayer text={cleanCollocation(item.collocation)} audioUrl={item.audio} language="zh-CN" label={`Play phrase ${i + 1}`} />
        </div>
      ))}
    </Card>
  );
}

export function ExampleList({ word }: { word: WordData }) {
  const examples = word.examples ?? [];
  if (examples.length === 0) return <EmptyNote>No example sentences for this word.</EmptyNote>;
  const big = examples.length <= FEW;
  return (
    <Card className={LIST}>
      {examples.map((item, i) => {
        const audio = (
          <AudioPlayer text={item.sentence} audioUrl={item.audio} language="zh-CN" variant={big ? 'circle' : 'plain'} label={`Play sentence ${i + 1}`} />
        );
        return (
          <div key={i} className={`${ROW} items-start ${big ? 'py-6 short:py-5' : 'py-4 desk:py-5 laptop:py-4'}`}>
            <div className={`flex-1 min-w-0 flex flex-col ${big ? 'gap-2.5' : 'gap-1.5'}`}>
              <p
                className={`text-balance text-ios-label ${big ? 'text-[26px] short:text-[22px] desk:text-[30px] laptop:text-[26px] leading-[1.45]' : 'text-[19px] desk:text-[22px] leading-[30px] desk:leading-[34px]'}`}
                lang="zh-CN"
              >
                <TextWithTarget text={item.sentence} target={word.hanzi} />
              </p>
              {item.pinyin && <p className={`leading-snug text-tidy text-ios-pinyin desk:text-[17px] ${big ? 'text-[17px]' : 'text-[15px]'}`}>{pinyinLine(item.pinyin)}</p>}
              {item.translation && <p className={`leading-snug text-tidy text-ios-secondary desk:text-[17px] ${big ? 'text-[17px]' : 'text-[15px]'}`}>{curly(item.translation)}</p>}
              {big && <span className="mt-2 inline-flex">{audio}</span>}
            </div>
            {/* 句子可能折几行：发音按钮和第一行对齐 */}
            {!big && <span className="-mt-[3px] inline-flex">{audio}</span>}
          </div>
        );
      })}
    </Card>
  );
}
