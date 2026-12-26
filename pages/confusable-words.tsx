import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/router';
import { ArrowLeftRight } from 'lucide-react';
import AudioPlayer from '@/components/AudioPlayer';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError, Loading } from '@/components/app/LoadState';
import NavBar, { NavButton, NavIconButton, NavNote } from '@/components/app/NavBar';
import { PageTitle, Zh } from '@/components/app/PageTitle';
import { PageButton, PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { MessageCard, Panel, Section } from '@/components/app/Section';
import { DoneIcon, ResultIcon } from '@/components/app/icons';
import { OptionTile } from '@/components/learning/OptionTile';
import ResultSheet from '@/components/learning/ResultSheet';
import Stem, { FILLED } from '@/components/learning/Stem';
import { RubyText } from '@/components/learning/WordBlocks';
import { TARGET } from '@/components/learning/WordChip';
import ZhText, { Phrases, Spoken, Unbroken, Words } from '@/components/ZhText';
import { authenticatedFetch, authenticatedPost } from '@/src/lib/authClient';
import { useLearningSession } from '@/src/context/LearningSessionContext';
import { isIdentityCurrent, useLearningContext } from '@/src/context/LearningContext';
import useTimeTracking from '@/hooks/useTimeTracking';
import { alignPhrases, ellipsis, findWords, pairRuby, parseMistake, splitPoint, splitReason, stemRuby, type Example, type Mistake } from '@/src/lib/contrastLayout';
import { parseExamples, splitDifference, type MarkedLine } from '@/src/lib/contrastText';
import { curly, definitionSenses } from '@/src/lib/definition';
import { canGoBackInApp } from '@/src/lib/inAppHistory';
import { splitWords } from '@/src/lib/zhText';
import { activeNow } from '@/src/lib/activeClock';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useClickSettle } from '@/src/hooks/useClickSettle';
import { useLeaveGuard } from '@/src/hooks/useLeaveGuard';

// 辨析页的英文讲解比学习页长（150–250 个词），两次操作之间最多算 180 秒有效时长（见 utils/activeTime.ts）
const CONTRAST_IDLE_CAP_SECONDS = 180;

interface ConfusableWord {
  id: number;
  // 后端从 character 表拼出；拼不出时为 null，此时只能显示拼音
  hanzi: string | null;
  pinyin: string;
  definition: string;
  /** 整词发音地址；没有时 AudioPlayer 用浏览器朗读 */
  audio?: string | null;
}

interface ConfusablePair {
  id: number;
  word1: ConfusableWord;
  word2: ConfusableWord;
  reason: string;
  /** 「为什么会混」里的比例出自哪个语料库 */
  reason_source?: string | null;
  difference: string;
  examples: string;
  tips: string;
  // 辨析题（论文 3.2.4）：句子来自学习材料里的例句，两个选项是这两个词
  questions?: ContrastQuestion[];
  /** 一、二级：例句、常见错误里各句的拼音行 */
  readings?: Record<string, string>;
}

interface ContrastQuestion {
  stem: string;
  options: string[];
  correct_answer: string;
  // 英文讲解：为什么这句用这个词（学习资料制作第 6 步写、作者审核），答完显示
  explanation?: string;
  /** 一、二级：题干填好以后的拼音行 */
  reading?: string;
  /** 一、二级：整句的英文，答完才显示（先给的话，多半看英文就知道选哪个） */
  translation?: string;
  // 后端按题干、选项、答案算出的版本号；作答时带回去，题目改过时后端返回 409
  version: string;
}

// locked：两个词还没分别学到位（直接打开了辨析页），后端判了对错但不记这次作答
type SaveState = 'saving' | 'saved' | 'failed' | 'stale' | 'locked' | 'switched' | 'expired';

// 每次作答一个编号，重试沿用同一个，后端据此去重
const newAttemptId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** 系统开了「减少动态效果」：页面直接跳过去，不滑动 */
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const scrollBehavior = (): ScrollBehavior => (reducedMotion() ? 'auto' : 'smooth');

/** 给读屏器的英文：夹着的中文标出来，换中文语音念 */
const withLang = (text: string) => text.split(/([\u3400-\u9fff…]*[\u3400-\u9fff][\u3400-\u9fff…]*)/).map((piece, i) => (
  i % 2 ? <span key={i} lang="zh-CN">{piece}</span> : piece
));

/** 正在讲的两个词，和其中正在学的是第几个：讲解、搭配、例句里都标出来，正在学的那个在画板、表头、例句里有蓝圈。readings 是各句的拼音行（一、二级） */
const PairWords = createContext<{ words: string[]; target: number; readings?: Record<string, string> }>({ words: [], target: 0 });

/** 这道题没存上（或题目改过）的说明，右边一个按钮就能处理：添加到主屏幕打开时没有浏览器的刷新按钮 */
const QuizNotice = ({ text, action, onAction, disabled, onCard = false }: {
  text: string;
  action: string;
  onAction: () => void;
  disabled?: boolean;
  /** 放在结果面板（浅绿、浅红底）里：按钮用白底 */
  onCard?: boolean;
}) => (
  <div className="flex items-center justify-between gap-3" role="alert">
    <p className="text-note text-ios-label">{text}</p>
    <button
      type="button"
      onClick={onAction}
      disabled={disabled}
      className={`min-h-11 px-4 shrink-0 rounded-full text-note font-semibold text-ios-tint ${onCard ? 'bg-ios-surface' : 'bg-ios-tint-bg'} hover:bg-ios-fill active:bg-ios-fill disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint`}
    >
      {action}
    </button>
  </div>
);

const MARKED = /((?:[\u3400-\u9fff…]{1,8}|[^\s✓✔✗✘])?\s*[✓✔✗✘][，。；、,.;:)）]*)/;

/**
 * 英文讲解的一段。单独出现的这两个词加粗；跟在词后面的 ✓、✗ 换成练习页的对错图标，
 * 和前面那条短语（八个字以内）、后面的标点连着，不单独折到下一行（像在标后面的内容）。
 * 读屏器读完整的原文，勾叉读成 right、wrong
 */
const Explained = ({ text: raw }: { text: string }) => {
  const { words } = useContext(PairWords);
  const text = ellipsis(raw);
  if (!/[\u3400-\u9fff✓✔✗✘]/.test(text)) return <>{text}</>;
  const pairWord = (piece: string) => words.includes(piece) && <Zh className="font-semibold">{piece}</Zh>;
  return (
    <Spoken text={withLang(text.replace(/\s*([✓✔✗✘])/g, (_, mark: string) => (/[✓✔]/.test(mark) ? ' (right)' : ' (wrong)')))}>
      {text.split(MARKED).map((piece, i) => {
        const [, before, mark, after] = (i % 2 === 1 && /^([^✓✔✗✘]*)([✓✔✗✘])(.*)$/.exec(piece)) || [];
        if (!mark) return <Phrases key={i} text={piece} special={pairWord} />;
        return <Unbroken key={i}><span lang="zh-CN">{before}</span><ResultIcon correct={/[✓✔]/.test(mark)} className="inline-block w-4 h-4 align-[-2px]" />{after}</Unbroken>;
      })}
    </Spoken>
  );
};

/** 标题下面的一句话规则（一、二级）：「着 = still going on. 了 = done, or changed.」一句放得下就整句换行，不断在「了 =」后面。问句和它的答案（「Yes or no? Use 吗.」）算一句 */
const Rule = ({ text }: { text: string }) => (
  <>{(text.match(/.+?(?:\.”?(?=\s+[^a-z\s])|$)\s*/g) ?? [text]).map((sentence, i) => <React.Fragment key={i}><span className="inline-block"><Explained text={sentence.trim()} /></span>{' '}</React.Fragment>)}</>
);

/**
 * 一句中文或一条搭配，放在浅灰画板里：两个词垫白底，一眼看出这一对换的是哪个词（只加粗看不出来，字色又不能变）。
 * ring：正在学的那个用蓝圈（例句里用；搭配、对错对照一行挨一行，都圈就太花）
 */
const Chinese = ({ text: raw, ring = false }: { text: string; ring?: boolean }) => {
  const { words, target } = useContext(PairWords);
  const text = ellipsis(raw);
  const marks = findWords(text, words).map(([start, end, word]) => ({ start, end, className: `font-semibold ${ring && word === target ? `mx-0.5 px-1 py-0.5 rounded-lg ${TARGET}` : `px-0.5 rounded-md bg-ios-surface ${ring ? 'py-0.5' : ''}`}` }));
  return <span lang="zh-CN" className="font-medium"><ZhText text={text} marks={marks} /></span>;
};

/** 例句、常见错误里的一句：一、二级每个词上面标拼音，两个词的标法同 Chinese；没有拼音的（三、四级）是 plain */
const Sentence = ({ text, ring, className, icon, plain }: { text: string; ring?: boolean; className: string; icon?: React.ReactNode; plain: React.ReactNode }) => {
  const { words, target, readings } = useContext(PairWords);
  const ruby = pairRuby(text, readings?.[text], words);
  if (!ruby) return <>{plain}</>;
  // 每个词下面都留了行距，最后一行的收回来
  const line = (
    <div className="-mb-2 min-w-0">
      <RubyText
        words={ruby}
        sentence={text}
        className={className}
        gap="mb-2"
        targetEms={ring ? 0.36 : 0}
        // 白底两边各探出一点，不占地方；蓝圈占着：后面跟着标点时别压在圈上
        target={word => <span className={`inline-block px-1 rounded-lg font-semibold ${ring && word === words[target] ? TARGET : '-mx-1 bg-ios-surface'}`}>{word}</span>}
      />
    </div>
  );
  return icon ? <div className="flex items-start gap-2">{icon}{line}</div> : line;
};

/** 前面带对错图标的一条中文 */
const MarkedChinese = ({ text, right, className = 'text-lead' }: { text: string; right?: boolean; className?: string }) => (
  <p className={`flex items-start gap-2 ${className}`}>
    {right !== undefined && <ResultIcon correct={right} className="w-[18px] h-[18px] mt-[0.24em]" label={right ? 'Right' : 'Wrong'} />}
    <span className="min-w-0 text-balance"><Chinese text={text} /></span>
  </p>
);

/** 常见错误里的一句，前面带对错图标。标了拼音的，图标对着汉字，不对着拼音 */
const MarkedSentence = ({ text, right }: { text: string; right: boolean }) => (
  <Sentence
    text={text}
    className="[--pinyin:15px] text-[20px]"
    plain={<MarkedChinese text={text} right={right} />}
    icon={<ResultIcon correct={right} className="w-[18px] h-[18px] mt-[22px]" label={right ? 'Right' : 'Wrong'} />}
  />
);

/** 说明后面的几个例子，中文在左、意思在右。有错的才放对错图标，都是对的就不放了 */
const Examples = ({ items }: { items: Example[] }) => {
  const marked = items.some(item => item.right === false);
  // 中文太长时意思只剩一窄条，改成上下排
  const long = items.some(item => item.chinese.length > 7);
  return (
    <Panel className={`px-4 py-3.5 grid gap-x-4 ${long ? 'gap-y-2.5' : 'grid-cols-[max-content_1fr] items-baseline gap-y-1.5'}`}>
      {items.map((item, i) => (
        <div key={i} className={long ? '' : 'contents'}>
          <MarkedChinese text={item.chinese} right={marked ? item.right !== false : undefined} />
          <p className="text-note text-tidy text-ios-secondary"><Explained text={item.english ?? ''} /></p>
        </div>
      ))}
    </Panel>
  );
};

/** 讲解的正文：素材里一行一段，段里举的例子单独放一块画板；「·」「1.」开头的是列表，换行后和上一行的字对齐 */
const Points = ({ lines }: { lines: string[] }) => (
  <div className="flex flex-col gap-5">
    {lines.map((line, i) => {
      const item = /^(·|\d+\.(?!\d))\s*(.+)$/.exec(line);
      if (item) {
        return (
          <div key={i} className="flex gap-2 text-body">
            <span className="shrink-0 tabular-nums text-ios-secondary" aria-hidden={item[1] === '·' || undefined}>{item[1] === '·' ? '•' : item[1]}</span>
            <p className="flex-1 min-w-0 text-tidy"><Explained text={item[2]} /></p>
          </div>
        );
      }
      return (
        <div key={i} className="flex flex-col gap-2.5">
          {splitPoint(ellipsis(line)).map((part, j) => (
            typeof part === 'string' ? <p key={j} className="text-body text-tidy"><Explained text={part} /></p> : <Examples key={j} items={part} />
          ))}
        </div>
      );
    })}
  </div>
);

/** 一条搭配：中文在上，意思（错的写为什么不对）在下 */
const Phrase = ({ phrase }: { phrase: MarkedLine }) => (
  <div className="min-w-0">
    <MarkedChinese text={phrase.chinese} right={phrase.right} className="gap-1.5 text-lead narrow:text-body" />
    {phrase.english && <p className="mt-0.5 text-note text-tidy text-ios-secondary"><Explained text={phrase.english} /></p>}
  </div>
);

/** 两个词各占一列，一行是意思对应的两条搭配。不是一边一个的（一行三条）占满一整行 */
const PhraseTable = ({ rows }: { rows: MarkedLine[][] }) => {
  const { words, target } = useContext(PairWords);
  return (
    <Panel className="px-4 pt-3 pb-4">
      <div className="grid grid-cols-2 gap-x-4 justify-items-start pb-3" lang="zh-CN">
        {words.map((word, i) => <span key={i} className={`font-zh text-[20px] leading-[1.7] font-semibold ${i === target ? `px-2 rounded-[10px] ${TARGET}` : ''}`}>{word}</span>)}
      </div>
      {rows.map((row, i) => {
        const pair = alignPhrases(row, words);
        return (
          <div key={i} className={`grid gap-x-4 gap-y-3 py-3 last:pb-0 border-t border-ios-separator ${pair ? 'grid-cols-2' : ''}`}>
            {(pair ?? row).map((phrase, j) => <Phrase key={j} phrase={phrase} />)}
          </div>
        );
      })}
    </Panel>
  );
};

/** 一条常见错误：什么时候会错，红叉、绿勾上下对照，下面是意思和为什么 */
const MistakeRow = ({ when, wrong, right, note }: Mistake) => {
  // 标了拼音的一句有两层，折行时更高：两句之间比一句里的两行隔得开
  const apart = useContext(PairWords).readings ? 'mt-2.5' : '';
  return (
    <div className="py-4 first:pt-0 last:pb-0 border-t border-ios-separator first:border-t-0 flex flex-col gap-1.5">
      {when && <p className="text-note text-tidy text-ios-secondary"><Explained text={when} /></p>}
      {[...wrong, ...right].map((item, i) => (
        <div key={i} className={i > 0 ? apart : undefined}>
          <MarkedSentence text={item.chinese} right={i >= wrong.length} />
          {item.english && <p className="pl-[26px] text-note text-tidy text-ios-secondary"><Explained text={item.english} /></p>}
        </div>
      ))}
      {note && <p className="pl-[26px] text-note text-tidy"><Explained text={note} /></p>}
    </div>
  );
};

/**
 * 一个词性下的几条意思：一行放得下几条就放几条，放不下的整条换到下一行，比一栏还长的那条才在里面折。
 * 一栏只有十几个字母宽，definition.ts 按整行宽度定的不断行空格在这里去掉
 */
const Meanings = ({ text }: { text: string }) => (
  <p>
    {text.replace(/\u00a0/g, ' ').split('; ').map((meaning, i, all) => (
      <React.Fragment key={i}>{i > 0 && ' '}<span className="inline-block"><Explained text={i < all.length - 1 ? `${meaning};` : meaning} /></span></React.Fragment>
    ))}
  </p>
);

const HANZI = /[\u3400-\u9fff]/;

/** 紧挨着空位的那个词；挨着的是标点时为空 */
const neighbour = (text: string, side: 'before' | 'after'): string => {
  const runs = splitWords(text);
  const run = side === 'before' ? runs[runs.length - 1] : runs[0];
  if (!run || run.word) return run?.text ?? '';
  const char = side === 'before' ? run.text.slice(-1) : run.text[0];
  return HANZI.test(char) ? char : '';
};

/**
 * 小测的题干。选哪个词要看空位前后是什么（「更 ( ) 你」），所以空位和前后的词不拆到两行，也不会孤零零落在行首；
 * 前后加起来太长、窄屏一行放不下的，只连前面的词。空位、填上的词和后面的标点交给 Stem 画，
 * 这里只把它们定成一样宽（两个字加边距）：答完句子不重新折行，也不会从空位的宽窄看出是几个字
 */
const QuizStem = ({ text, answer }: { text: string; answer: string | null }) => {
  const blank = /\s*\(\s*\)\s*/.exec(text);
  if (!blank) return <Stem text={text} answer={answer} />;
  const before = text.slice(0, blank.index);
  const after = text.slice(blank.index + blank[0].length);
  const left = neighbour(before, 'before');
  const next = neighbour(after, 'after');
  const joined = next + (/^[，。！？、；：”’）》…]*/.exec(after.slice(next.length))?.[0] ?? '');
  const right = left.length + joined.length <= 7 ? joined : '';
  return (
    <Spoken text={`${before}${answer || ' (blank) '}${after}`}>
      <Words text={before.slice(0, before.length - left.length)} />
      <span className="whitespace-nowrap [&_.inline-block]:w-[2.6em]">{left}<Stem text={`( )${right}`} answer={answer} /></span>
      <Words text={after.slice(right.length)} />
    </Spoken>
  );
};

/**
 * 一、二级的题干：每个词上面标着拼音（同练习页的题干），空位的答完才标。空位按两个词里宽的那个定：答完句子不重新折行，
 * 也不会从空位的宽窄看出是哪个词。没有拼音的（三、四级）照旧是 children
 */
const RubyStem = ({ question, words, answer, children }: { question: ContrastQuestion; words: ConfusableWord[]; answer: string | null; children: React.ReactNode }) => {
  const stem = stemRuby(question.stem, question.correct_answer, question.reading, Boolean(answer));
  if (!stem) return <>{children}</>;
  const box = 'col-start-1 row-start-1 w-full rounded-[8px]';
  return (
    <div className="-mb-2.5 short:-mb-1.5">
      <RubyText
        words={stem.words}
        // 读屏器念整句，空位念 blank
        sentence={answer ? stem.before + answer + stem.after : <>{stem.before}<span lang="en"> (blank) </span>{stem.after}</>}
        // 矮屏上比练习页再小一点：题目、选项和结果面板要在一屏里
        className="[--pinyin:16px] text-[25px] narrow:text-[23px] short:text-[21px] narrow:[--pinyin:15px] short:[--pinyin:15px]"
        gap="mb-2.5 short:mb-1.5"
        // 空位已经按宽的那个词定宽：标点一律贴着空位，不往回收，答完句子不动
        targetEms={9}
        target={() => (
          <span className="mx-[0.12em] min-w-[2.4em] inline-grid justify-items-center align-top">
            {answer ? <span className={`${box} leading-[1.3] text-center ${FILLED.right}`}>{answer}</span> : <span className={`${box} h-[1.3em] border-2 border-dashed border-[#b3bac9]`} />}
            {words.map(word => (
              <React.Fragment key={word.id}>
                <span className="col-start-1 row-start-1 h-0 px-[0.3em] invisible">{word.hanzi}</span>
                <span className="col-start-1 row-start-1 h-0 font-sans text-[length:var(--pinyin)] tracking-normal invisible">{word.pinyin}</span>
              </React.Fragment>
            ))}
          </span>
        )}
      />
    </div>
  );
};

/** 白底的圆喇叭：浅灰、浅蓝、浅绿、浅红的底上都看得清 */
const PlayWord = ({ word }: { word: ConfusableWord }) => (
  <span className="shrink-0 inline-flex rounded-full bg-ios-surface">
    <AudioPlayer text={word.hanzi ?? word.pinyin} audioUrl={word.audio || undefined} language="zh-CN" label={`Play ${word.pinyin}`} />
  </span>
);

/**
 * 两个词并排，正在学的那个浅蓝底加蓝圈。拼音、词性、意思都对齐到同一条线（每块画板用外层 grid 的行），长短不一也能横着比。
 * 字、拼音、意思按画板宽度缩小，不折行、不挤到喇叭；两边一样大。--inner 是画板里面的宽度，电脑上按手机面板算
 */
const WordPanels = ({ words, target }: { words: ConfusableWord[]; target: number }) => {
  const chars = Math.max(...words.map(({ hanzi }) => Array.from(hanzi ?? '').length));
  const letters = Math.max(...words.map(({ pinyin }) => pinyin.length));
  // 意思里最长的一个单词（recommendation）：比一栏还宽时整段小一点，不从单词中间断开
  const longest = Math.max(...words.flatMap(({ definition }) => definition.split(/[\s/]+/)).map(piece => piece.length));
  return (
    <div className="mt-5 short:mt-4 grid grid-cols-2 gap-x-3 [--pad:16px] narrow:[--pad:12px] [--sense:17px] narrow:[--sense:15px] [--inner:calc(min(50vw/var(--zoom,1),215px)-26px-2*var(--pad))]">
      {words.map((word, i) => {
        const [first, ...rest] = definitionSenses(word.definition);
        const pinyinSize = { fontSize: `min(19px, calc(var(--inner) / ${(letters * 0.62).toFixed(2)}))` };
        return (
          <div key={i} className={`row-span-4 grid grid-rows-subgrid grid-cols-[minmax(0,1fr)] p-[var(--pad)] rounded-panel ${i === target ? TARGET : 'bg-ios-bg'}`}>
            <div className="-mr-1.5 flex items-center justify-between">
              {word.hanzi ? (
                <h2 lang="zh-CN" className="font-zh font-medium whitespace-nowrap leading-[1.25]" style={{ fontSize: `min(36px, calc((var(--inner) - 46px) / ${chars}))` }}>{word.hanzi}</h2>
              ) : <h2 className="font-semibold whitespace-nowrap" style={pinyinSize}>{word.pinyin}</h2>}
              <PlayWord word={word} />
            </div>
            <p className="mt-1 text-lead font-medium whitespace-nowrap tracking-normal text-ios-pinyin" style={pinyinSize}>{word.hanzi && word.pinyin}</p>
            <p className="mt-1.5 text-note text-ios-secondary">{first?.pos}</p>
            <div className="mt-0.5 text-body leading-snug text-tidy" style={{ fontSize: `clamp(14px, calc(var(--inner) / ${(longest * 0.59).toFixed(2)}), var(--sense))` }}>
              <Meanings text={first?.text ?? ''} />
              {rest.map((sense, j) => (
                <React.Fragment key={j}>
                  <p className="mt-2 text-note text-ios-secondary">{sense.pos}</p>
                  <Meanings text={sense.text} />
                </React.Fragment>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
};

/**
 * 底栏：主按钮和翻页箭头，样子同 Screen 的 footer。tucked：滚到小测里了，主按钮要带去的那道题就在眼前，
 * 整条收起来，地方让给题目。按钮还在，只是看不见、Tab 走不到：电脑上回车照样带去下一道没答的
 */
const BottomBar = React.forwardRef<HTMLDivElement, { tucked: boolean; children: React.ReactNode }>(({ tucked, children }, ref) => (
  <div
    ref={ref}
    className={`relative z-10 shrink-0 grid transition-[grid-template-rows,visibility] duration-200 ease-out motion-reduce:transition-none ${tucked ? 'grid-rows-[0fr] invisible' : 'grid-rows-[1fr]'} before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-5 short:before:h-3 before:bg-gradient-to-t before:from-ios-surface before:to-ios-surface/0`}
  >
    <div className="min-h-0 overflow-hidden bg-ios-surface">
      <div className="px-5 pt-1 pb-[calc(var(--safe-b)+0.5rem)]">{children}</div>
    </div>
  </div>
));
BottomBar.displayName = 'BottomBar';

/** 下一道没答的题：选项还点得动 */
const nextQuestion = () => Array.from(document.querySelectorAll<HTMLElement>('[data-quiz-question]')).find(q => q.querySelector('[data-state="idle"]:enabled'));

// 点主按钮去下一道时，页面最多滚这么久
const SCROLL_MS = 1200;

const LEAVE_UNSAVED_PROMPT = 'Some answers are still saving or haven’t been saved yet. Leave anyway? They may be lost.';

/**
 * 辨析题：每题选一次，选完即把题号和所选答案交给后端判分记录（不计入论文表 4.2 的复习次数）。
 * 后端按每道题最近一次作答是否都对决定之后还要不要带出这一对；保存失败的题可以重试。
 * 刚答的那道，结果从屏幕底部升起来（同练习页），去下一道以后收进题目下面。
 */
function ContrastQuiz({ pair, locked, sheetFor, sheetSlot, actions, onResult, onReload, onUnsavedChange, onAnswered }: {
  pair: ConfusablePair;
  /** 正在离开这一页：不再接受作答、重试（离开的提醒已经问过了，这时新答的没有机会再提醒） */
  locked: boolean;
  /** 哪一道题的结果显示在底部的面板里；没有就是空 */
  sheetFor: number | null;
  /** 面板放在哪里：外壳的底栏那一格 */
  sheetSlot: HTMLElement | null;
  /** 面板最下面的按钮，就是底栏那一排 */
  actions: React.ReactNode;
  onResult: React.Dispatch<React.SetStateAction<number | null>>;
  /** 题目已经更新：重新加载这一对 */
  onReload: () => void;
  /** 有作答正在保存或没存上：外层离开、换一对之前据此先问一句（同练习页） */
  onUnsavedChange: (unsaved: boolean) => void;
  /** 答了几道：没答完时外层的主按钮先带到下一道 */
  onAnswered: (count: number) => void;
}) {
  const questions = pair.questions ?? [];
  // 这组题属于哪个身份（外层按身份和词对给了 key，身份一换就重建）
  const { userId: ownerUserId } = useLearningContext();
  const [picked, setPicked] = useState<Record<number, string>>({});
  // 刚答的是第几题（念给读屏器用）
  const [last, setLast] = useState<number | null>(null);
  const [saved, setSaved] = useState<Record<number, SaveState>>({});
  // 后端判分结果（对错与正确答案），以它为准；没返回之前先按本地答案显示
  const [judged, setJudged] = useState<Record<number, { ok: boolean; answer: string }>>({});
  // 用时只算页面在前台的时间（见 activeClock）
  const shownAt = useRef(activeNow());
  const elapsed = useRef<Record<number, number>>({});
  const attempts = useRef<Record<number, string>>({});
  // 各题保存状态的同步副本：改状态时当场告诉外层（等渲染以后再告诉的话，刚选完马上离开会漏掉提醒）
  const savedRef = useRef<Record<number, SaveState>>({});
  const mountedRef = useRef(true);
  const setSaveState = (index: number, state: SaveState) => {
    // 这组题已经卸载（换了一对、离开了）：迟到的保存结果不再报给外层，免得外层以为现在这一对有没存上的
    if (!mountedRef.current) return;
    savedRef.current = { ...savedRef.current, [index]: state };
    onUnsavedChange(Object.values(savedRef.current).some(s => s === 'saving' || s === 'failed'));
    setSaved(savedRef.current);
  };
  // 外层按身份和词对给了 key：换一对、换身份、重新加载都是重建这个组件，状态从头开始
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onUnsavedChange(false);
      onAnswered(0);
      onResult(null);
    };
  }, [onUnsavedChange, onAnswered, onResult]);
  const answeredCount = Object.keys(picked).length;
  useEffect(() => onAnswered(answeredCount), [answeredCount, onAnswered]);
  // 结果升起来、又长高（没存上的说明、最后的总数）以后内容区矮了一截：刚答的那道别被挡住
  const sheetState = sheetFor === null ? undefined : saved[sheetFor];
  const reading = sheetFor === null ? undefined : questions[sheetFor]?.reading;
  useEffect(() => {
    if (sheetFor === null || !sheetSlot) return;
    const question = document.querySelector<HTMLElement>(`[data-quiz-question="${sheetFor}"]`);
    const area = document.querySelector('[data-screen-scroll]');
    if (!question || !area) return;
    // 矮屏上题干连同选项露不全时让出题干：选项上的勾叉要看得见
    const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(area);
    const tall = question.offsetHeight > area.clientHeight - parseFloat(scrollPaddingTop) - parseFloat(scrollPaddingBottom);
    (tall ? question.querySelector('[data-quiz-options]') : question)?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
  }, [sheetFor, sheetSlot, sheetState]);

  if (questions.length === 0) return null;

  const save = async (index: number, option: string) => {
    // 只以这组题的主人身份发：别的标签页换了账号或退出以后，共用的凭证当场就变了，本页的身份要等
    // storage 事件送达才跟上（提示层盖住前还能点）；读不出登录凭证时请求头会退成访客。
    // 当场读共用存储核对，对不上就不发，请刷新
    if (!isIdentityCurrent(ownerUserId)) {
      setSaveState(index, 'switched');
      return;
    }
    setSaveState(index, 'saving');
    try {
      const resp = await authenticatedPost('/api/confusable/exercise/record', {
        pair_id: pair.id,
        question_index: index,
        question_version: questions[index].version,
        user_answer: option,
        response_time: elapsed.current[index],
        attempt_id: attempts.current[index],
      });
      const result = await resp.json().catch(() => null);
      if (resp.status === 409) {
        setSaveState(index, 'stale');
        // 题目改过，这次的对错不算数：收起结果，说明写在题目下面
        if (mountedRef.current) onResult(shown => (shown === index ? null : shown));
        return;
      }
      // 登录凭证在页面开着时失效了（过期、在别的设备上退出）：重试也一样，要刷新重新登录
      if (resp.status === 401 && result?.code === 'SESSION_EXPIRED') {
        setSaveState(index, 'expired');
        return;
      }
      const locked = resp.status === 403 && result?.code === 'CONTRAST_LOCKED';
      const ok = resp.ok && result?.success;
      setSaveState(index, locked ? 'locked' : ok ? 'saved' : 'failed');
      if ((ok || locked) && typeof result.is_correct === 'boolean') {
        const answer = typeof result.correct_answer === 'string' ? result.correct_answer : questions[index].correct_answer;
        setJudged(prev => ({ ...prev, [index]: { ok: result.is_correct, answer } }));
      }
    } catch {
      setSaveState(index, 'failed');
    }
  };

  const choose = (index: number, option: string) => {
    if (picked[index] || locked) return;
    setPicked(prev => ({ ...prev, [index]: option }));
    setLast(index);
    onResult(index);
    // 不会是负数（前台时钟单调），仍钳一下：后端拒收负用时，拒了重试也是同一个数
    elapsed.current[index] = Math.max(0, (activeNow() - shownAt.current) / 1000);
    attempts.current[index] = newAttemptId();
    shownAt.current = activeNow();
    void save(index, option);
  };

  const answerOf = (i: number) => judged[i]?.answer ?? questions[i].correct_answer;
  const isRight = (i: number) => judged[i]?.ok ?? picked[i] === answerOf(i);
  // locked：后端判了、没记。都答完再说这次不算，答完第一题就说的话，后面几道就不想做了
  const allJudged = questions.every((_, i) => saved[i] === 'saved' || saved[i] === 'locked');
  const anyLocked = questions.some((_, i) => saved[i] === 'locked');
  const correct = questions.filter((_, i) => isRight(i)).length;

  const wordOf = (i: number) => [pair.word1, pair.word2].find(({ hanzi }) => hanzi === answerOf(i));
  /** 正确的词：大字、拼音、发音，和练习页的结果面板一样。矮屏上拼音跟在字后面，少占一行；题干里已经标着拼音的（一、二级）
   *  只留喇叭，放到「Correct」右边。横过来的手机上不放：题目里填好了，再占一行面板就盖住题目 */
  const answerWord = (i: number) => {
    const word = wordOf(i);
    return word && (
      <div className={`flex flat:hidden items-center gap-3 ${questions[i].reading ? 'short:hidden' : ''}`}>
        <p className="flex-1 min-w-0 short:flex short:flex-wrap short:items-baseline short:gap-x-2.5">
          <span lang="zh-CN" className="block font-zh text-[26px] short:text-[24px] leading-tight font-semibold">{word.hanzi}</span>{' '}
          <span className="block mt-0.5 text-lead font-medium tracking-normal text-ios-pinyin">{word.pinyin}</span>
        </p>
        <PlayWord word={word} />
      </div>
    );
  };
  /** 答完一道题以后的说明：为什么用这个词、没存上时怎么办 */
  const outcome = (i: number) => (
    <>
      {questions[i].translation && <p className="text-note text-tidy text-ios-secondary" data-quiz-translation="">{curly(questions[i].translation ?? '')}</p>}
      {questions[i].explanation && <p className="whitespace-pre-line text-body text-tidy"><Explained text={questions[i].explanation ?? ''} /></p>}
      {saved[i] === 'switched' && (
        <QuizNotice
          text="You signed in or out in another tab, so this answer wasn’t saved."
          action="Reload"
          onAction={() => window.location.reload()}
          onCard={sheetFor === i}
        />
      )}
      {saved[i] === 'expired' && (
        <QuizNotice
          text="Your sign-in has expired, so this answer wasn’t saved."
          action="Reload"
          onAction={() => window.location.reload()}
          onCard={sheetFor === i}
        />
      )}
      {saved[i] === 'failed' && (
        <QuizNotice text="Your answer wasn’t saved." action="Try again" onAction={() => save(i, picked[i])} disabled={locked} onCard={sheetFor === i} />
      )}
    </>
  );
  const summary = allJudged && (
    <p className="flex items-start gap-1.5 text-note text-tidy">
      {correct === questions.length && !anyLocked && <DoneIcon size={20} />}
      <span>
        <b className="font-semibold">{correct} of {questions.length} correct.</b>
        {anyLocked ? ' Just for practice: your answers count once you’ve finished reviewing both words.'
          : correct < questions.length ? ' This pair will come back next time you practice these words.' : ' Well done!'}
      </span>
    </p>
  );

  return (
    // 看完讲解换成动手做：标题和页面开头的大标题一样大，滚过来以后就是这一屏的标题
    <section aria-label="Quick check" className="mt-12 short:mt-10">
      <h2 className="text-title short:text-[25px] text-ios-label">Quick check</h2>
      <p className="mt-1.5 short:mt-1 text-body text-tidy text-ios-secondary">Choose the word that fits each sentence.</p>
      <div className="mt-5 short:mt-4 flex flex-col gap-10 short:gap-8">
        {questions.map((q, i) => {
          const choice = picked[i];
          const answered = Boolean(choice) && saved[i] !== 'stale';
          return (
            // 横过来的手机上题目在左、选项在右：结果面板升起来以后也都看得见
            <div key={i} data-quiz-question={i} tabIndex={-1} className="outline-none flex flex-col gap-3 flat:grid flat:grid-cols-2 flat:items-start">
              <Panel className={`px-5 py-5 ${q.reading ? 'short:py-3.5' : ''}`}>
                <RubyStem question={q} words={[pair.word1, pair.word2]} answer={answered ? answerOf(i) : null}>
                  <p className="text-[24px] short:text-[22px] leading-[1.6] font-medium text-balance" lang="zh-CN"><QuizStem text={q.stem} answer={answered ? answerOf(i) : null} /></p>
                </RubyStem>
              </Panel>
              <div data-quiz-options="" className="grid grid-cols-2 gap-3">
                {q.options.map(option => {
                  const state = !answered ? 'idle' : option === answerOf(i) ? 'right' : option === choice ? 'wrong' : 'other';
                  return (
                    <OptionTile
                      key={option}
                      tight={q.options.some(word => Array.from(word).length > 2)}
                      // 题目改过的那道答不了了，也变浅
                      state={state === 'other' || (state === 'idle' && choice) ? 'dimmed' : state}
                      disabled={Boolean(choice) || locked}
                      onClick={() => choose(i, option)}
                      data-state={state}
                    >
                      <span lang="zh-CN">{option}</span>
                      {(state === 'right' || state === 'wrong') && <span className="sr-only">{state === 'right' ? ', correct answer' : ', your answer, wrong'}</span>}
                    </OptionTile>
                  );
                })}
              </div>
              {answered && sheetFor !== i && (
                <div className="flex flex-col gap-1.5 flat:col-span-2">
                  <p className="flex items-center gap-2 text-lead font-bold"><ResultIcon correct={isRight(i)} />{isRight(i) ? 'Correct' : 'Not quite'}</p>
                  {!isRight(i) && <p className="text-body font-semibold">The answer is <Zh>{answerOf(i)}</Zh>.</p>}
                  {outcome(i)}
                </div>
              )}
              {saved[i] === 'stale' && (
                <div className="flat:col-span-2">
                  <QuizNotice text="This question was updated." action="Reload" onAction={onReload} disabled={locked} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {sheetFor === null && summary}
      {/* 选完以后两个选项都禁用，焦点掉了：把对错念给读屏器 */}
      <p className="sr-only" role="status">
        {last !== null && saved[last] !== 'stale' && (isRight(last) ? 'Correct.' : withLang(`Not quite. The answer is ${answerOf(last)}.`))}
        {allJudged && ` ${correct} of ${questions.length} correct.`}
      </p>
      {sheetFor !== null && sheetSlot && createPortal(
        <ResultSheet
          key={sheetFor}
          correct={isRight(sheetFor)}
          title={(
            <>
              {isRight(sheetFor) ? 'Correct' : 'Not quite'}
              {reading && wordOf(sheetFor) && <span className="hidden short:inline-flex flat:hidden ml-auto -my-1"><PlayWord word={wordOf(sheetFor)!} /></span>}
            </>
          )}
          action={actions}
          data-quiz-result={isRight(sheetFor) ? 'correct' : 'wrong'}
        >
          <div className="flex flex-col gap-2">
            {answerWord(sheetFor)}
            {outcome(sheetFor)}
            {summary}
          </div>
        </ResultSheet>,
        sheetSlot
      )}
    </section>
  );
}

/**
 * 易混淆词辨析学习页面
 */
export default function ConfusableWordsPage() {
  const router = useRouter();
  const { session, updateSession } = useLearningSession();
  const { userId } = useLearningContext();
  const [pairs, setPairs] = useState<ConfusablePair[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAnswer, setShowAnswer] = useState(false);
  // 从练习流程带入时（?pair=<id>&from=exercise）定位到对应组并提供“继续主线”出口
  const fromExercise = router.query.from === 'exercise';
  // 从混合复习的小结进来（&from=review）：看完回小结
  const fromReview = router.query.from === 'review';
  // 两种都只看带来的这一对
  const single = fromExercise || fromReview;
  // 以前做过这一对的辨析题、没全对才再带出（&revisit=1）：直接展开讲解
  const revisit = router.query.revisit === '1';

  useEffect(() => {
    if (router.isReady) loadConfusablePairs();
    // revisit 也在里面：同一对改成 revisit=1 时重新加载，讲解随之展开
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, router.query.pair, router.query.revisit]);

  // 只让最新一次加载更新页面：地址里的词对变了时，先发出的请求后返回也不能覆盖
  const loadSeq = useRef(0);

  /** keepPairId：题目更新后重新加载，留在正在看的这一对（不回到第一对），讲解照旧展开 */
  const keepPairRef = useRef<number | undefined>(undefined);
  const loadConfusablePairs = async (keepPairId?: number) => {
    // 没加载成、点 Try again 时照样回到这一对
    keepPairRef.current = keepPairId;
    const seq = ++loadSeq.current;
    const stale = () => seq !== loadSeq.current;
    try {
      setLoading(true);
      const response = await authenticatedFetch('/api/confusable/pairs?limit=20');
      const data = await response.json();
      if (stale()) return;

      if (data.success) {
        // 从练习带入的那一对不一定在列表的前 20 对里：单独取来放在最前面
        const pairId = keepPairId ?? Number(router.query.pair);
        let list: ConfusablePair[] = data.pairs;
        if (pairId && !list.some(p => p.id === pairId)) {
          const resp = await authenticatedFetch(`/api/confusable/pair/${pairId}`);
          const single = await resp.json().catch(() => null);
          if (stale()) return;
          if (!resp.ok || !single?.success) {
            // 要学的是这一对：加载不到就报错，不能拿列表里别的词对顶替
            setError('Couldn’t load this word pair');
            return;
          }
          list = [single.pair, ...list];
        }
        setError(null);
        // 列表和定位一起设（同一次渲染）：先渲染列表首项的话，停留时长会给没看的那一对记一个会话
        const idx = pairId ? list.findIndex(p => p.id === pairId) : -1;
        setPairs(list);
        setCurrentIndex(Math.max(idx, 0));
        setShowAnswer(idx >= 0 && (revisit || keepPairId !== undefined));
      } else {
        setError('Couldn’t load the word pairs');
      }
    } catch (err) {
      if (stale()) return;
      setError('Couldn’t load the word pairs');
      console.error('加载易混淆词失败:', err);
    } finally {
      if (!stale()) setLoading(false);
    }
  };

  const currentPair = pairs[currentIndex];

  // 停留时长：每对按目标词（word1）记一个学习会话，模块记作 contrast；不计入论文表 4.2 的复习
  // （复习进度只看练习作答）。换到另一对时结束上一个会话，目标词相同的两对也分开记（sessionKey）
  const { trackEvent } = useTimeTracking({
    userId,
    wordId: currentPair?.word1.id ?? 0,
    sessionKey: currentPair?.id,
    moduleType: 'contrast',
    sessionType: session.reviewMode || fromReview ? 'review' : 'learning',
    idleCapSeconds: CONTRAST_IDLE_CAP_SECONDS,
    // 加载另一对的过程中、加载出错时，页面上已经不是这一对：结束它的会话
    ready: !!currentPair && !loading && !error,
  });

  useEffect(() => {
    if (currentPair) trackEvent('contrast_pair', String(currentPair.id), { revisit });
  }, [currentPair, trackEvent, revisit]);

  // 辨析题有作答正在保存或没存上：离开这一页、换一对之前先问一句
  const quizUnsavedRef = useRef(false);
  const noteQuizUnsaved = useCallback((unsaved: boolean) => {
    quizUnsavedRef.current = unsaved;
  }, []);
  const [leaving, setLeaving] = useState(false);
  const confirmLeave = useLeaveGuard({
    hasUnsaved: () => quizUnsavedRef.current,
    prompt: LEAVE_UNSAVED_PROMPT,
    onLeaving: () => setLeaving(true),
    // 改用整页跳转时页面马上换掉：还算正在离开
    onStay: reloading => setLeaving(reloading)
  });

  // 展开以后，同一个位置的主按钮从「看对比」变成「做完了」：焦点交给刚展开的讲解，连点两下也不会直接离开
  const differenceRef = useRef<HTMLDivElement>(null);
  const settle = useClickSettle(showAnswer);
  const [justExpanded, setJustExpanded] = useState(false);
  useEffect(() => {
    if (!justExpanded) return;
    setJustExpanded(false);
    differenceRef.current?.focus({ preventScroll: true });
    differenceRef.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
  }, [justExpanded]);

  // 小测答了几道。没答完时主按钮先带到下一道没答的：展开后主按钮马上就是「Continue」的话，下面的讲解、小测没看就过去了
  const [answered, setAnswered] = useState(0);
  const questionCount = currentPair?.questions?.length ?? 0;
  const quizLeft = showAnswer && answered < questionCount;
  const finished = useClickSettle(showAnswer && !quizLeft);
  // 刚答的那道题的结果，从底部升起来的面板代替底栏。去下一道时先收起来，等题目的位置定下来再滚过去
  const [resultFor, setResultFor] = useState<number | null>(null);
  const [resultSlot, setResultSlot] = useState<HTMLElement | null>(null);
  const [wantsQuestion, setWantsQuestion] = useState(false);
  // 下一道没答的已经露出来（或者在上面）：底栏收起，滚回讲解再出现
  const [atQuiz, setAtQuiz] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const headingUntil = useRef(0);
  const goToQuestion = () => {
    // 正往那边滚：马上收起，路上不冒出来又缩回去
    headingUntil.current = performance.now() + SCROLL_MS;
    setAtQuiz(true);
    setResultFor(null);
    setWantsQuestion(true);
  };
  useEffect(() => {
    if (!wantsQuestion) return;
    setWantsQuestion(false);
    const next = nextQuestion();
    if (!next) return;
    // 第一道连同上面的「Quick check」小标题一起露出来
    (next.dataset.quizQuestion === '0' ? next.closest('section') ?? next : next).scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    next.focus({ preventScroll: true });
    // 这一题本来就在屏幕里时页面不会动：选项闪一下，看得出是在这里作答，不像按钮没反应
    if (!reducedMotion()) {
      next.querySelector('[data-quiz-options]')?.animate?.([{ opacity: 1 }, { opacity: 0.3 }, { opacity: 1 }], { duration: 450, delay: 150 });
    }
  }, [wantsQuestion]);
  useEffect(() => {
    const next = quizLeft && !loading ? nextQuestion() : undefined;
    const options = next?.querySelector('[data-quiz-options]');
    if (!next || !options) {
      setAtQuiz(false);
      return;
    }
    // 结果面板升起来的时候没有底栏
    if (resultFor !== null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(entries => {
      clearTimeout(timer);
      if (entries[entries.length - 1].intersectionRatio >= 0.5) {
        // 焦点正停在要收起的按钮上（用 Tab 移过去、再滚下来）：交给这道题，不然焦点就丢了
        if (barRef.current?.contains(document.activeElement)) next.focus({ preventScroll: true });
        setAtQuiz(true);
      } else {
        timer = setTimeout(() => setAtQuiz(false), Math.max(0, headingUntil.current - performance.now()));
      }
      // 上边放得很宽：滚过头、一下跳到页尾也算到了
    }, { root: document.querySelector('[data-screen-scroll]'), rootMargin: '100000px 0px 0px', threshold: 0.5 });
    observer.observe(options);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [quizLeft, answered, resultFor, currentPair, loading]);

  // 换了一对：刚点的按钮还在原处，焦点交给新的内容，读屏器从新的两个词读起
  const contentRef = useRef<HTMLElement>(null);
  const [turned, setTurned] = useState(0);
  useEffect(() => {
    if (turned) contentRef.current?.focus({ preventScroll: true });
  }, [turned]);

  const showComparison = () => {
    setJustExpanded(true);
    setShowAnswer(true);
    if (currentPair) trackEvent('contrast_expand', String(currentPair.id));
  };

  // 换一对不离开页面：只问，不记「已确认离开」（之后真离开时还要再问）
  const confirmSwitch = () => !quizUnsavedRef.current || window.confirm(LEAVE_UNSAVED_PROMPT);

  // 换一对从头看起：做完上一对的小测时页面停在底下，新的两个词在屏幕外面
  const scrollToTop = () => {
    document.querySelector('[data-screen-scroll]')?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  };
  const handleNext = () => {
    if (currentIndex < pairs.length - 1 && confirmSwitch()) {
      scrollToTop();
      setCurrentIndex(currentIndex + 1);
      setShowAnswer(false);
      setTurned(n => n + 1);
    }
  };

  const handlePrevious = () => {
    if (currentIndex > 0 && confirmSwitch()) {
      scrollToTop();
      setCurrentIndex(currentIndex - 1);
      setShowAnswer(false);
      setTurned(n => n + 1);
    }
  };

  const goBack = () => {
    // 直接打开这一页（书签、新标签页）时站内没有上一页：回首页，不退出本站
    // 站内后退走 beforePopState，由 useLeaveGuard 问；这里先问，确认过的不再问第二遍
    if (confirmLeave()) (canGoBackInApp() ? router.back() : router.push('/'));
  };
  // 混合复习回小结：平时退回上一页就是它，直接打开这个网址的去小结的地址。逐词复习中接着复习（同练习页的小结）
  const goOn = () => {
    if (!confirmLeave()) return;
    if (fromReview) (canGoBackInApp() ? router.back() : router.replace('/review?summary=1'));
    else router.push(session.reviewMode ? '/today-review?next=1' : '/learning-dashboard');
  };
  const goHome = () => {
    if (!confirmLeave()) return;
    // 从复习里走开就是结束这一轮复习：不清的话，之后学的新词学完会被带回复习列表
    if (session.reviewMode) updateSession({ reviewMode: null });
    router.push('/');
  };
  // 从练习、复习进来只看这一对，不显示上一对、下一对，免得把人带离主线（同 App）
  const browsing = !single && pairs.length > 1;
  const isLast = currentIndex === pairs.length - 1;

  // 电脑上回车等于点主按钮；一对对看的时候左右键换一对
  const primaryButton = useRef<HTMLButtonElement>(null);
  const noAudio = useRef<HTMLElement>(null);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: primaryButton, audio: noAudio });
  const turnPair = useRef<(step: 1 | -1) => void>(() => undefined);
  turnPair.current = step => {
    if (!browsing || leaving || loading || error) return;
    if (step > 0) handleNext();
    else handlePrevious();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      // 页面被提示层盖住（见 LearningContext）：键盘归提示层
      if (document.getElementById('__next')?.hasAttribute('inert')) return;
      event.preventDefault();
      turnPair.current(event.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const done = showAnswer && !quizLeft && !loading && !error;
  const nav = (
    <NavBar
      // 从练习进来的：练习已经做完、交上去了，左上角是离开这一轮（同练习页），不是退回练习页重做
      left={fromExercise
        ? <NavIconButton kind="close" label="Back to home" onClick={goHome} />
        : <NavIconButton kind="close" label={fromReview ? 'Back to your results' : 'Back'} onClick={fromReview ? goOn : goBack} />}
      // Skip 放在右上角：放在主按钮下面的话，做完以后它一消失，主按钮就往下跳一截。加载中、没取到时也要能跳过，不然走不下去
      right={fromExercise ? !done && (
        <NavButton onClick={goOn} aria-label={session.reviewMode ? 'Skip and continue reviewing' : 'Skip and see my progress'}>Skip</NavButton>
      ) : !loading && !error && currentPair && browsing && <NavNote label={`Pair ${currentIndex + 1} of ${pairs.length}`}>{currentIndex + 1} of {pairs.length}</NavNote>}
    />
  );

  // 还没有词对可讲的几种情况，看得见的只有提示：给读屏器一个标题
  const blankMain = (children: React.ReactNode) => (
    <main className="flex-1 flex flex-col">
      <h1 className="sr-only">Easily confused words</h1>
      {children}
    </main>
  );
  if (loading) {
    return <Screen nav={nav}>{blankMain(<Loading>Loading the word pairs…</Loading>)}</Screen>;
  }
  if (error) {
    return (
      <Screen nav={nav}>
        {blankMain(<LoadError title={error} onRetry={() => void loadConfusablePairs(keepPairRef.current)} buttonRef={primaryButton} />)}
      </Screen>
    );
  }
  if (!currentPair) {
    return (
      <Screen
        nav={nav}
        footer={
          <>
            <PrimaryButton ref={primaryButton} onClick={() => router.push('/')}>Back to home</PrimaryButton>
            <KeyHint><Key>Enter</Key> to go home</KeyHint>
          </>
        }
      >
        {blankMain(
          <MessageCard icon={<ArrowLeftRight size={34} strokeWidth={2.2} className="mb-1 text-ios-secondary" aria-hidden="true" />} title="No word pairs yet">
            They appear after you’ve studied both words.
          </MessageCard>
        )}
      </Screen>
    );
  }

  const pairWords = [currentPair.word1, currentPair.word2];
  const names = pairWords.map(word => word.hanzi ?? word.pinyin);
  // 正在学的是哪一个：从练习进来的看刚练的是哪一个，平时是这一对的目标词（第一个）
  const target = fromExercise && session.wordId === currentPair.word2.id ? 1 : 0;
  const { why, mistakes } = splitReason(currentPair.reason);
  const { points, phrases } = splitDifference(currentPair.difference);
  // 对的例句单独一组；错的和常见错误放在一起，都是上下对照
  const examples = parseExamples(currentPair.examples);
  const wrongExamples = examples.flatMap(({ example }) => (example && !example.right ? [example] : []));
  const rightExamples = examples.filter(({ example }) => !example || example.right);

  // 两边都有箭头时主按钮窄：小屏上，和横屏时结果面板右边那一格里，字小一号才不折行
  const compact = browsing ? 'narrow:px-1 narrow:text-note flat:px-1 flat:text-note' : '';
  // 主按钮和各页在同一处。没展开时看两个词的区别；展开后带去小测、一道道往下；做完了接着看下一对，看完最后一对回首页，
  // 从练习进来的接着学。一对对看的时候，两边的圆形箭头换一对；主按钮就是「下一对」时右边的箭头收起来。
  // key 带上词对编号：换了一对就是新按钮，连点「Next pair」的第二下不会落在上面
  const actions = (!showAnswer || single || browsing) && (
    <>
      <div className="flex items-center gap-3">
        {browsing && currentIndex > 0 && <PageButton direction="back" label="Previous pair" onClick={handlePrevious} disabled={leaving} />}
        {!showAnswer ? (
          <PrimaryButton key={`expand-${currentPair.id}`} ref={primaryButton} onClick={showComparison} className={compact}>See the difference</PrimaryButton>
        ) : quizLeft ? (
          <PrimaryButton key={`quiz-${currentPair.id}`} ref={primaryButton} {...settle(goToQuestion)} className={compact}>{answered === 0 ? 'Quick check' : 'Next question'}</PrimaryButton>
        ) : single ? (
          <PrimaryButton key="done" ref={primaryButton} {...finished(goOn)}>{fromReview ? 'Back to your results' : session.reviewMode ? 'Continue reviewing' : 'See my progress'}</PrimaryButton>
        ) : isLast ? (
          <PrimaryButton key="home" ref={primaryButton} {...finished(goHome)}>Back to home</PrimaryButton>
        ) : (
          <PrimaryButton key={`next-${currentPair.id}`} ref={primaryButton} {...finished(handleNext)} disabled={leaving}>Next pair</PrimaryButton>
        )}
        {browsing && !done && !isLast && <PageButton direction="forward" label="Next pair" onClick={handleNext} disabled={leaving} />}
      </div>
      <KeyHint>
        <Key>Enter</Key> {!showAnswer ? 'to compare' : quizLeft ? (answered === 0 ? 'for the quick check' : 'for the next question') : single ? 'to continue' : isLast ? 'to go home' : 'for the next pair'}
        {browsing && <>, <Key>←</Key> <Key>→</Key> to change pair</>}
      </KeyHint>
    </>
  );
  // 没有按钮可放的时候（只有这一对）结果不升起来，直接写在题目下面；换了一对、讲解收起来以后也不留着
  const sheetFor = showAnswer && actions ? resultFor : null;

  return (
    <PairWords.Provider value={{ words: names, target, readings: currentPair.readings }}>
      <Screen
        wide
        nav={nav}
        sheet={sheetFor !== null ? <div ref={setResultSlot} className="contents" /> : actions && <BottomBar ref={barRef} tucked={quizLeft && atQuiz}>{actions}</BottomBar>}
      >
        {/* 底栏收起时内容一直排到屏幕最下边：最后一题别压在底部的横条上 */}
        <main ref={contentRef} tabIndex={-1} className={`flex-1 flex flex-col outline-none ${quizLeft ? 'pb-[var(--safe-b)]' : ''}`}>
          <PageTitle sub={currentPair.tips && <span className="text-ios-label">{currentPair.readings ? <Rule text={currentPair.tips} /> : <Explained text={currentPair.tips} />}</span>}>
            {pairWords.map((word, i) => (
              <React.Fragment key={i}>{i > 0 && ' or '}{word.hanzi ? <Zh>{word.hanzi}</Zh> : word.pinyin}</React.Fragment>
            ))}?
          </PageTitle>

          <WordPanels key={currentPair.id} words={pairWords} target={target} />

          <Section title="Why they get mixed up" className="mt-7 short:mt-6">
            <Points lines={why.slice(0, 1)} />
            {why.slice(1).map((line, i) => <p key={i} className="text-note text-tidy text-ios-secondary"><Explained text={line} /></p>)}
            {currentPair.reason_source && <p className="text-note text-tidy text-ios-secondary">Source: {currentPair.reason_source}</p>}
          </Section>

          {showAnswer && (
            <>
              <div ref={differenceRef} tabIndex={-1} className="mt-9 outline-none">
                <Section title="The difference"><Points lines={points} /></Section>
              </div>
              {phrases.length > 0 && <Section title="Phrases" className="mt-9"><PhraseTable rows={phrases} /></Section>}
              {rightExamples.length > 0 && (
                <Section title="Example sentences" className="mt-9">
                  <Panel className="px-5 py-1">
                    {rightExamples.map(({ line, example }, i) => (
                      <div key={i} className="py-4 border-t border-ios-separator first:border-t-0">
                        <Sentence
                          ring
                          text={example?.chinese ?? line}
                          className="[--pinyin:15px] text-[22px]"
                          plain={<p className="text-[20px] leading-[1.75] text-balance"><Chinese ring text={example?.chinese ?? line} /></p>}
                        />
                        {example?.english && <p className="mt-0.5 text-note text-tidy text-ios-secondary">{example.english}</p>}
                        {example?.note && <p className="mt-1 text-note text-tidy"><Explained text={example.note} /></p>}
                      </div>
                    ))}
                  </Panel>
                </Section>
              )}
              {mistakes.length + wrongExamples.length > 0 && (
                <Section title="Common mistakes" className="mt-9">
                  <Panel className="px-5 py-5">
                    {mistakes.map((line, i) => {
                      const mistake = parseMistake(ellipsis(line));
                      return mistake ? <MistakeRow key={i} {...mistake} /> : (
                        <p key={i} className="py-4 first:pt-0 last:pb-0 border-t border-ios-separator first:border-t-0 text-body text-tidy"><Explained text={line.replace(/^·\s*/, '')} /></p>
                      );
                    })}
                    {wrongExamples.map((example, i) => (
                      <MistakeRow
                        key={`example-${i}`}
                        wrong={[example.fixed ? { chinese: example.chinese } : example]}
                        right={example.fixed ? [{ chinese: example.fixed, english: example.english }] : []}
                        note={example.note}
                      />
                    ))}
                  </Panel>
                </Section>
              )}
              <ContrastQuiz
                key={`${userId}-${currentPair.id}`}
                pair={currentPair}
                locked={leaving}
                sheetFor={sheetFor}
                sheetSlot={resultSlot}
                actions={actions}
                onResult={setResultFor}
                onReload={() => {
                  // 重新加载会收起这组题：别的题有没存上的先问一句
                  if (confirmSwitch()) void loadConfusablePairs(currentPair.id);
                }}
                onUnsavedChange={noteQuizUnsaved}
                onAnswered={setAnswered}
              />
            </>
          )}
        </main>
      </Screen>
    </PairWords.Provider>
  );
}
