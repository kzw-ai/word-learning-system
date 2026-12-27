import React, { useEffect, useRef } from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import Calendar, { weeksTo } from '@/components/app/Calendar';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { Stat } from '@/components/app/Meter';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle, Zh } from '@/components/app/PageTitle';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { Panel, Section } from '@/components/app/Section';
import MissedRows from '@/components/exercise/MissedRows';
import PracticeBar from '@/components/learning/PracticeBar';
import WordTiles from '@/components/learning/WordTiles';
import type { WordData } from '@/hooks/useWordData';
import { useClickSettle } from '@/src/hooks/useClickSettle';
import { definitionPlain, definitionSenses } from '@/src/lib/definition';
import { Gloss, useGlossFit } from '@/components/exercise/Gloss';
import { briefMeaning } from '@/src/lib/exercise/questions';
import { formatHiddenReviewTime, formatReviewTime, reviewMillis, nextStudyDay } from '@/src/lib/reviewTime';
import type { PracticeQuestion } from '@/src/lib/types';

/** 做完一个词的小结要显示的数据 */
export interface PracticeResult {
  /** 每道题第一次作答对不对，按出题的顺序 */
  firstTries: boolean[];
  /** 第一次就答错的题 */
  missed: PracticeQuestion[];
  /** 这个词刚排好的下次复习时间；没查到时为 null */
  nextReviewAt: string | null;
  /** 本级学过几个词、一共几个（算上这个词）；没查到时不显示 */
  level: { hskLevel: number; studied: number; words: number } | null;
  /** 复习时：今天还剩几个到期的词；没查到、不在复习时为 null */
  dueLeft: number | null;
}

// 标题折行时不拆开「comes back」
const NBSP = '\u00a0';
/** 深蓝画板里一个田字格的边长 */
const TILE = 60;
const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

/** 下次复习是哪一天、离今天几天，和句子里的说法（tomorrow、on Dec 28、today at 9:07 PM、now） */
const nextReview = (at: string | null, hiddenToday: boolean, today: Date) => {
  const millis = reviewMillis(at);
  if (!at || millis === null) return null;
  // 复习时答错的词又排在今天，但今天的复习列表不再出现复习过的词：下一次见到它是明天。
  // 收尾拖过了午夜、没记成今天复习过的照实写（今天的列表里还有它）
  if (hiddenToday) {
    const day = new Date(Math.max(millis, nextStudyDay(today).getTime()));
    return { when: formatHiddenReviewTime(at), day };
  }
  return { when: formatReviewTime(at), day: new Date(Math.max(millis, new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime())) };
};

/**
 * 做完一个词的小结：标题写这个词什么时候再来，下面是这个词、日历上的那一天、几道一次答对、哪些题错了，然后往下学（复习时接着复习）。
 * 错过的题不给徽章也不打分：说清楚下次复习还会再考
 */
export default function PracticeSummary({ result, wordLabel, word, definition, audioRef, primaryRef, onPlay, reviewing, hiddenToday, fullMeaning = false, exitLabel, onExit, onNextWord, onProgress, onContinueReview, onHome }: {
  result: PracticeResult;
  wordLabel: string;
  word: WordData | null;
  definition: string;
  audioRef: React.RefObject<HTMLDivElement>;
  primaryRef: React.RefObject<HTMLButtonElement>;
  onPlay: () => void;
  reviewing: boolean;
  /** 记成今天复习过了：今天的复习列表里不再有它 */
  hiddenToday: boolean;
  /** 意思有几行写几行。一、二级的语法词，意思是一整句用法，截断了看不懂 */
  fullMeaning?: boolean;
  exitLabel: string;
  onExit: () => void;
  onNextWord: () => void;
  onProgress: () => void;
  onContinueReview: () => void;
  onHome: () => void;
}) {
  // 换成小结以后 Continue 按钮没了：焦点交给小结的标题，读屏器接着读这里
  const heroRef = useRef<HTMLDivElement>(null);
  useEffect(() => heroRef.current?.focus({ preventScroll: true }), []);
  // 小结换上来的主按钮和刚点的 Continue 在同一个位置
  const settle = useClickSettle(true);
  const { firstTries, missed, level, dueLeft } = result;
  const total = firstTries.length;
  const firstTry = total - missed.length;
  // 这是最后一个到期的：按钮不能还写「接着复习」，点下去是「今天都复习完了」
  const lastReview = reviewing && dueLeft === 0;

  const today = new Date();
  const next = nextReview(result.nextReviewAt, hiddenToday, today);
  const soon = next?.when === 'now';
  const daysAway = next ? Math.round((new Date(next.day.getFullYear(), next.day.getMonth(), next.day.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000) : 0;
  const fullDate = next?.day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  // 有几种词性的只写第一种：这里是回头看一眼，不是再学一遍
  const brief = briefMeaning(definition, true);
  const meaningRef = useRef<HTMLParagraphElement>(null);
  useGlossFit(meaningRef);

  const zh = <Zh>{wordLabel}</Zh>;
  const title = !next ? <>{zh} is done for today</>
    : soon ? <>{zh} needs another look today</>
      : <>{zh} comes{NBSP}back {next.when}</>;
  // 连词成句下次复习不一定考（句子里的词要大多学过，几种新题还轮着来），不说会再看到
  const back = missed.filter(({ type }) => type !== 'order').length;
  const which = back < missed.length ? plural(back, 'one of them', `${back} of them`) : plural(back, 'it', 'them');
  const again = soon ? ' It’s already in today’s reviews.' : back > 0 ? ` You’ll see ${which} again ${next ? 'then' : 'when you review it'}.` : '';
  const sub = [
    missed.length > 0
      ? `You missed ${missed.length} of ${total} ${plural(total, 'question')}.${again}`
      : next ? (soon ? 'It’s already in today’s reviews.' : 'Just before you’d forget it.') : 'It’ll come back in your reviews.',
    ...(lastReview ? ['That was your last review for today.'] : [])
  ].join(' ');
  const letters = Array.from(wordLabel).length;
  // 画板里意思写全了：三、四级的最多两行，几个词性的只写第一个，都不算
  const writtenInFull = fullMeaning && definitionSenses(definition).length === 1;

  return (
    <Screen
      nav={(
        <NavBar
          left={<NavIconButton kind="close" label={exitLabel} onClick={onExit} />}
          center={<PracticeBar states={firstTries.map(ok => (ok ? 'right' : 'wrong'))} label={`${firstTry} of ${total} right on the first try`} />}
          right={<span className="w-2" />}
        />
      )}
      footer={(
        <>
          <div className="flex flex-col flat:flex-row-reverse gap-2.5 short:gap-2 flat:gap-3">
            <PrimaryButton ref={primaryRef} {...settle(reviewing ? onContinueReview : onNextWord)}>{lastReview ? 'Finish' : reviewing ? 'Continue reviewing' : 'Next word'}</PrimaryButton>
            <SecondaryButton {...settle(reviewing ? onHome : onProgress)}>{reviewing ? 'Back to home' : 'See my progress'}</SecondaryButton>
          </div>
          <KeyHint><Key>Enter</Key> {lastReview ? 'finish' : reviewing ? 'continue' : 'next word'}, <Key>Space</Key> listen</KeyHint>
        </>
      )}
    >
      <main className="flex-1 flex flex-col" data-summary="">
        <div ref={heroRef} tabIndex={-1} className="outline-none"><PageTitle sub={sub}>{title}</PageTitle></div>
        {/* 刚学的词。三四个字的词、窄屏上，拼音和意思折到田字格下面 */}
        <Panel tone="brand" className="mt-4 p-5 short:p-4 flex flex-wrap items-center gap-x-4 gap-y-3">
          <span className="max-w-full" style={{ width: letters * TILE + (letters - 1) * 5 }}><WordTiles word={wordLabel} max={TILE} /></span>
          <div className="flex-1 basis-[150px] min-w-0 flex items-center gap-3">
            <div className="flex-1 min-w-0">
              {word?.pinyin && <p className="text-[22px] leading-tight font-semibold tracking-normal">{word.pinyin}</p>}
              {brief && <p ref={meaningRef} className="mt-1 text-body leading-snug text-tidy"><Gloss text={brief} className={fullMeaning ? '' : '[--lines:2]'} /></p>}
            </div>
            <span ref={audioRef as React.RefObject<HTMLSpanElement>} className="inline-flex rounded-full bg-ios-surface">
              <AudioPlayer text={wordLabel} audioUrl={word?.audio || undefined} language="zh-CN" label={word?.pinyin ? `Play ${word.pinyin}` : undefined} onPlay={onPlay} />
            </span>
          </div>
        </Panel>
        {next && (weeksTo(next.day, today) <= 3 ? (
          <Panel className="mt-3 px-4 py-5 short:py-3"><Calendar weeks={3} today={today} next={[next.day]} label={`Next review: ${fullDate}`} /></Panel>
        ) : (
          // 三周以外：日历上画不到那一天，直接写日期
          <Panel className="mt-3 px-5 py-5 short:py-4 flex items-center gap-4">
            <span className="pop-in shrink-0 w-14 h-14 rounded-full bg-ios-tint-bg text-ios-tint text-[22px] font-semibold tabular-nums ring-2 ring-inset ring-ios-tint flex items-center justify-center" aria-hidden="true">{next.day.getDate()}</span>
            <p className="text-lead font-semibold">{fullDate}<span className="block text-body font-normal text-ios-secondary">{daysAway} days from now</span></p>
          </Panel>
        ))}
        <div className="mt-6 short:mt-4 flex gap-4">
          {/* 一道都没一次答对的不写「0 of 3」：错过的后面都重新练过了，这时最要紧的是下次什么时候再来 */}
          {firstTry > 0 ? <Stat value={`${firstTry} of ${total}`}>right on the first try</Stat> : <Stat value={total}>{plural(total, 'question')} practiced</Stat>}
          {reviewing ? Boolean(dueLeft) && <Stat value={dueLeft}>{plural(dueLeft ?? 0, 'word')} still due today</Stat>
            : level && <Stat value={`${level.studied} of ${level.words}`}>HSK {level.hskLevel} words studied</Stat>}
        </div>
        {missed.length > 0 && (
          <Section title="Missed the first time" className="mt-7 short:mt-5">
            <Panel><MissedRows items={missed.map(question => ({ question, word, wordLabel, definition: definitionPlain(definition) }))} full={fullMeaning} shown={writtenInFull ? wordLabel : undefined} /></Panel>
          </Section>
        )}
      </main>
    </Screen>
  );
}
