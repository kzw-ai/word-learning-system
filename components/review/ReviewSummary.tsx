import React, { useEffect, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { Key, KeyHint } from '@/components/app/KeyHint';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle, Zh } from '@/components/app/PageTitle';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { ListRow, Panel, Section } from '@/components/app/Section';
import { DoneIcon, NoticeLine, ResultIcon } from '@/components/app/icons';
import { Gloss, useGlossFit } from '@/components/exercise/Gloss';
import MissedRows from '@/components/exercise/MissedRows';
import PracticeBar from '@/components/learning/PracticeBar';
import RoundNoteLine from '@/components/review/RoundNoteLine';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useClickSettle } from '@/src/hooks/useClickSettle';
import { briefMeaning } from '@/src/lib/exercise/questions';
import type { ContrastLink, RoundView, WordSummary } from '@/src/lib/reviewRound';
import { formatHiddenReviewTime, formatReviewTime, reviewMillis } from '@/src/lib/reviewTime';
import type { ExerciseQuestionPayload } from '@/src/lib/types';

type SummaryView = Extract<RoundView, { phase: 'summary' }>;

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

/** 单独写的时候句首大写、不带 on：Tomorrow、Dec 28、Today at 9:07 PM */
const asLabel = (when: string) => {
  const text = when === 'now' ? 'today' : when.replace(/^on /, '');
  return text[0].toUpperCase() + text.slice(1);
};

/** 这个词下次什么时候复习。reviewed：今天的复习列表不再出现的词，刚答错的下一次见到是明天 */
const nextTime = ({ wordId, nextReviewAt }: WordSummary, reviewed: number[]): string | null =>
  (nextReviewAt === null ? null : reviewed.includes(wordId) ? formatHiddenReviewTime(nextReviewAt) : formatReviewTime(nextReviewAt));

/** 最早的那次复习：哪天（大字，写上星期几：Sun, Dec 27）、有几个词 */
const soonest = (words: WordSummary[], reviewed: number[]) => {
  const times = words.map(word => ({ word, at: reviewMillis(word.nextReviewAt), when: nextTime(word, reviewed) }))
    .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  const first = times[0];
  if (!first?.when) return null;
  const day = first.when.startsWith('on ') && first.at !== null
    ? new Date(first.at).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : asLabel(first.when);
  return { when: first.when, day, words: times.filter(({ when }) => when === first.when).map(({ word }) => word) };
};

/** 时间还没查到时占着位置 */
const Blank = ({ className }: { className: string }) => <span className={`block rounded-md ${className}`} aria-hidden="true" />;

/** 蓝板上的完成徽章：勾是镂空的，后面垫白，不然透出来是蓝的 */
const Done = () => (
  <span className="pop-in relative w-16 h-16 narrow:w-12 narrow:h-12 [&>svg]:relative [&>svg]:w-full [&>svg]:h-full" data-done="">
    <span className="absolute inset-[22%] rounded-full bg-white" />
    <DoneIcon />
  </span>
);

/** 一个词：错了几道、拼音和意思（回头看一眼，写得下几条写几条）。dated：几个词下次不是同一天，右边写各自哪天，错了几道挪到意思后面 */
const WordRow = ({ word, reviewed, dated }: { word: WordSummary; reviewed: number[]; dated: boolean }) => {
  const { missed, fixed } = word;
  const when = dated ? nextTime(word, reviewed) : null;
  const missedNote = missed > 0 && <span className="whitespace-nowrap">Missed {missed}</span>;
  return (
    <li className="ml-4 pr-4 min-h-[64px] py-2.5 flex items-center gap-3.5 border-t border-ios-separator first:border-t-0" data-reviewed-word={word.word}>
      {/* 错过、末尾重考答对了的也是绿勾；还没答对的琥珀：下次还会考 */}
      {missed <= fixed ? <ResultIcon correct className="w-6 h-6" label={missed ? 'Right in the end' : 'All right'} /> : (
        <span role="img" aria-label="Needs more practice" className="shrink-0 w-6 h-6 rounded-full bg-ios-amber-bar text-white inline-flex items-center justify-center"><RotateCcw size={14} strokeWidth={2.8} aria-hidden="true" /></span>
      )}
      <div className="flex-1 min-w-0">
        <p className="flex items-baseline justify-between gap-3">
          <span lang="zh-CN" className="font-zh font-medium text-[26px] narrow:text-[23px] leading-tight">{word.word}</span>
          <span className="shrink-0 text-note text-ios-secondary">{dated ? when && asLabel(when) : missedNote}</span>
        </p>
        <p className="mt-0.5 text-note leading-snug text-ios-secondary">
          <Gloss
            className="[--lines:1]"
            before={word.pinyin && <><span className="mr-1 font-medium text-ios-pinyin">{word.pinyin}</span>{' '}</>}
            text={briefMeaning(word.definition, true)}
            after={dated && missedNote && <> · {missedNote}</>}
          />
        </p>
      </div>
    </li>
  );
};

/**
 * 一轮做完：几个词、下一次什么时候、每个词怎么样（错得多的在前）、错了哪几条搭配，有易混淆词的从这里去辨析。
 * 今天没有剩下的了，标题换成「Reviews done for today」。
 * 作答先交上才查得到下次的时间：没交上时说一声，存在本机、连上网会自动补
 */
export default function ReviewSummary({ view, reviewed, kept, exitLabel, onExit, onNextRound, onHome, onContrast }: {
  view: SummaryView;
  /** 今天复习过的词 */
  reviewed: number[];
  /** 没交上的作答存进了本机，关掉页面也不会丢 */
  kept: boolean;
  exitLabel: string;
  onExit: () => void;
  onNextRound: () => void;
  onHome: () => void;
  onContrast: (link: ContrastLink) => void;
}) {
  // 刚点的 Continue 不在了：焦点交给标题，读屏器接着读这里
  const titleRef = useRef<HTMLDivElement>(null);
  useEffect(() => titleRef.current?.focus({ preventScroll: true }), []);
  const settle = useClickSettle(true);
  const primary = useRef<HTMLButtonElement>(null);
  const noAudio = useRef<HTMLElement>(null);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary, audio: noAudio });

  const { words, saving, dueLeft, contrasts } = view;
  const waiting = saving === 'waiting';
  // 正在交、正在查：主按钮先转圈，不然刚要点就从「Back to home」换成「Review 3 more words」
  const loading = view.details === 'loading' && !waiting;
  const total = words.reduce((sum, word) => sum + word.total, 0);
  const right = words.reduce((sum, word) => sum + word.right, 0);
  const states = words.flatMap(word => word.questions.map(({ first, fixed }) => (first || fixed ? 'right' as const : 'wrong' as const)));
  const next = soonest(words, reviewed);
  const more = dueLeft ?? 0;
  const firstTries = `${right} of ${total}`;
  // 今天不再有要复习的（下一次就在今天晚些时候的不算）
  const done = dueLeft === 0 && !next?.when.startsWith('today');
  const count = `${words.length} ${plural(words.length, 'word')}`;
  const sub = [
    // 查不到下次的时间时，答对几道写在画板里
    ...(done ? [next ? `${count}, ${firstTries} right on the first try.` : `${count} reviewed.`]
      : loading || next ? [`${firstTries} right on the first try.`] : []),
    ...(more > 0 ? [`${more} ${plural(more, 'word')} still due today.`] : [])
  ];
  // 还没答对的、错得多的在前：最该看的是它们
  const ranked = [...words].sort((a, b) => (b.missed - b.fixed) - (a.missed - a.fixed) || b.missed - a.missed);
  const dated = next !== null && next.words.length < words.length;
  // 整条的搭配，和五级的整句（句子选词、打整词）
  const phrases = ranked.flatMap(word => word.questions
    .filter(({ question, first }) => (question.type === 'collocation' || question.face) && !first)
    .map(({ question }) => ({ word, question: question as ExerciseQuestionPayload })));
  const sentences = phrases.filter(({ question }) => question.face).length;
  const missedTitle = sentences === 0 ? 'Phrases you missed' : sentences === phrases.length ? 'Sentences you missed' : 'Phrases and sentences you missed';
  const listRef = useRef<HTMLUListElement>(null);
  useGlossFit(listRef);

  return (
    <Screen
      nav={(
        <NavBar
          left={<NavIconButton kind="close" label={exitLabel} onClick={onExit} />}
          center={<PracticeBar states={states} label={`${firstTries} right on the first try`} />}
          right={<span className="w-2" aria-hidden="true" />}
        />
      )}
      footer={(
        <>
          <div className="flex flex-col flat:flex-row-reverse gap-2.5 short:gap-2 flat:gap-3">
            <PrimaryButton ref={primary} loading={loading} className={more > 0 ? 'flat:w-auto flat:flex-1' : ''} {...settle(more > 0 ? onNextRound : onHome)}>
              {more > 0 ? `Review ${more} more ${plural(more, 'word')}` : 'Back to home'}
            </PrimaryButton>
            {more > 0 && <SecondaryButton className="flat:w-auto flat:px-6" {...settle(onHome)}>Back to home</SecondaryButton>}
          </div>
          <KeyHint off={loading}><Key>Enter</Key> {more > 0 ? 'keep reviewing' : 'go home'}</KeyHint>
        </>
      )}
    >
      <main className="flex-1 flex flex-col" data-round-summary={saving}>
        <div ref={titleRef} tabIndex={-1} className="outline-none">
          {/* 一行放不下时整句换行 */}
          <PageTitle sub={sub.length > 0 && sub.map((sentence, i) => <React.Fragment key={i}><span className="inline-block">{sentence}</span> </React.Fragment>)}>{done ? 'Reviews done for today' : `${count} reviewed`}</PageTitle>
        </div>
        {/* 一句最要紧的：下次什么时候来。查不到就写第一次答对了几道 */}
        <Panel tone="brand" className="mt-4 px-6 narrow:px-5 py-5 short:py-4" data-next-review="">
          {loading ? (
            <>
              <Blank className="w-24 h-4 bg-white/25" />
              <Blank className="mt-2.5 mb-1 w-40 h-8 bg-white/25" />
              <Blank className="mt-2.5 w-48 h-4 bg-white/25" />
            </>
          ) : next ? (
            // 都做完了的徽章放在日期右边：查完才知道是不是都做完了，放在标题上，下面的都会往下跳
            <div className="grid grid-cols-[1fr_auto] items-center gap-x-3">
              <div>
                <p className="text-note font-semibold text-white/90">Next review</p>
                <p className="mt-0.5 text-display narrow:text-title">{next.day}</p>
              </div>
              {done && <Done />}
              <p className="col-span-2 mt-1 text-body">
                {next.words.length === 1 ? <><Zh className="font-semibold">{next.words[0].word}</Zh> comes back then</>
                  : `${next.words.length === words.length ? (words.length === 2 ? 'Both' : `All ${words.length}`) : next.words.length} words come back then`}
              </p>
            </div>
          ) : (
            <>
              <p className="text-display tabular-nums">{firstTries}</p>
              <p className="mt-1 text-body">right on the first try</p>
            </>
          )}
        </Panel>
        {view.note && <RoundNoteLine note={view.note} className="mt-4 px-1" />}
        {waiting && (
          <NoticeLine role="status" className="mt-4 px-1">
            {kept ? 'Some answers haven’t been sent yet. They’re saved on this device and will be sent when you’re back online.'
              : 'Some answers haven’t been sent yet. Keep this page open until you’re back online.'}
          </NoticeLine>
        )}
        <Panel className="mt-3"><ul ref={listRef}>{ranked.map(word => <WordRow key={word.wordId} word={word} reviewed={reviewed} dated={dated} />)}</ul></Panel>
        {phrases.length > 0 && (
          // 上面每个词写着错了几道，这里只列得出整条的搭配、整句：不叫「Missed the first time」，数目对不上
          <Section title={missedTitle} className="mt-7 short:mt-5">
            <Panel data-missed-phrases=""><MissedRows items={phrases.map(({ word, question }) => ({ question, word: null, wordLabel: word.word, definition: word.definition }))} /></Panel>
          </Section>
        )}
        {contrasts.length > 0 && (
          <Section title="Easy to mix up" className="mt-7 short:mt-5">
            <Panel>
              {contrasts.map(link => (
                <ListRow
                  key={link.pairId}
                  data-contrast={link.pairId}
                  label={link.names.length === 2 ? <>Compare <Zh className="font-medium">{link.names[0]}</Zh> and <Zh className="font-medium">{link.names[1]}</Zh></>
                    : <>A word like <Zh className="font-medium">{words.find(({ wordId }) => wordId === link.wordId)?.word}</Zh></>}
                  onClick={() => onContrast(link)}
                />
              ))}
            </Panel>
          </Section>
        )}
      </main>
    </Screen>
  );
}
