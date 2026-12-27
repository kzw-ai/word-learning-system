import React, { useEffect, useRef, useState, type RefObject } from 'react';
import { ChevronDown, RotateCcw } from 'lucide-react';
import AudioPlayer from '@/components/AudioPlayer';
import { cleanCollocation } from '@/components/CollocationText';
import { Clause, CLAUSE_END, Phrases, Spoken, Unbroken, useClauses } from '@/components/ZhText';
import { Zh } from '@/components/app/PageTitle';
import { Gloss, useGlossFit } from '@/components/exercise/Gloss';
import { Panel } from '@/components/app/Section';
import CharacterParts from '@/components/learning/CharacterParts';
import StrokeOrderAnimation from '@/components/learning/StrokeOrderAnimation';
import { PhraseTiles, TARGET, TextWithTarget } from '@/components/learning/WordChip';
import WordTiles from '@/components/learning/WordTiles';
import type { WordData } from '@/hooks/useWordData';
import { hasCharacterNotes } from '@/src/hooks/useLearningNavigation';
import { autoPlayOn } from '@/src/lib/autoPlay';
import { curly, definitionSenses, loosen, splitLastAside, splitMeanings } from '@/src/lib/definition';
import { loadCharacterData } from '@/src/lib/handwriting';
import { pinyinLine, toneMarks } from '@/src/lib/pinyinLine';
import { keepParticles, markTarget, rubyPinyin, splitMarks, type RubyWord } from '@/src/lib/rubyPinyin';
import { isRealWordForm } from '@/src/lib/wordForm';

/**
 * 四个学习页的内容（同 App 对应的页面）。每页只放这一步的内容，前面学过的点步骤条回去看。
 * 主角放在画板里，高度跟着内容走。汉字：田字格里的用楷体，认读的（词块、句子、小块）用黑体，都不染色。
 * 横过来的手机上并排成两栏。audio 是电脑上按空格听的那个喇叭外面那层：每页的第一个
 */
type AudioRef = RefObject<HTMLSpanElement>;

const EmptyNote = ({ children }: { children: React.ReactNode }) => (
  <p className="text-body text-ios-secondary">{children}</p>
);

/**
 * 一个字的释义，放在一百多像素宽的窄栏里。stacked：词性单独占一行；默认写在它那几条意思前面，排成一段。
 * brief：和上一条词性一样时不再写一遍（字页下面还要放部件，省出一行）。spaced：换一个词性时空开一点
 */
const Senses = ({ definition, stacked = false, brief = false, spaced = false }: { definition: string; stacked?: boolean; brief?: boolean; spaced?: boolean }) => (
  <>
    {definitionSenses(definition).map((sense, i, senses) => (
      <React.Fragment key={i}>
        {i > 0 && !stacked && '; '}
        {/* 词性后面可以换行：不然词性加上粘住的一条意思放不下时，会从单词中间断开（appointmen / t） */}
        {sense.pos && !(brief && sense.pos === senses[i - 1]?.pos) && <><span className={`font-semibold whitespace-nowrap text-ios-secondary ${stacked ? 'block' : 'mr-1.5'} ${spaced && i > 0 ? 'mt-2' : ''}`}>{sense.pos}</span>{!stacked && <wbr />}</>}
        <span className={stacked ? 'block' : undefined}><Phrases text={loosen(sense.text)} /></span>
      </React.Fragment>
    ))}
  </>
);

/** 叠字词（妈妈、谢谢）两个字一样：只讲一次，不把同一块重复放两遍。只管一、二级的，返回留下的字和它是第几个 */
const onceEach = (characters: NonNullable<WordData['characters']>) => characters
  .map((item, index) => ({ item, index }))
  .filter(({ item, index }) => !hasCharacterNotes(item) || characters.findIndex(other => other.character === item.character && other.pinyin === item.pinyin) === index);

/** 叠字词的第二个字读轻声的（māma），字上标的却是它本来的声调：说一句。看整词的拼音，最后一个音节没有声调就是 */
const SecondIsLight = ({ word, className }: { word: WordData; className: string }) => {
  const characters = word.characters ?? [];
  if (characters.length !== 2 || onceEach(characters).length !== 1) return null;
  const light = toneMarks(characters[1].pinyin).normalize('NFD').replace(/[\u0300\u0301\u0304\u030c]/g, '').normalize('NFC');
  if (!word.pinyin.normalize('NFC').endsWith(light)) return null;
  return <p className={`text-tidy text-ios-label ${className}`}>The second <Zh className="font-medium">{characters[1].character}</Zh> is said lightly: <span className="font-semibold tracking-normal">{light}</span>.</p>;
};

/** 从头再写一遍 */
const WatchAgain = ({ onClick, className }: { onClick: () => void; className: string }) => (
  <button
    type="button"
    onClick={onClick}
    className={`h-11 px-4 inline-flex items-center gap-1.5 rounded-full text-note font-semibold text-ios-tint hover:text-ios-tint-pressed active:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint ${className}`}
  >
    <RotateCcw size={16} strokeWidth={2.4} aria-hidden="true" />Watch again
  </button>
);

/**
 * 字页：一个字一块画板，左边田字格写给你看，中间拼音、释义，右边发音（几块画板的喇叭在一条竖线上）。
 * 几个字依次写，写完一个再写下一个。换了词要从头播：用的地方给 key={word.id}。
 * 一、二级的字下面还有部件和一句讲解（CharacterParts）：田字格小一点，两个字的词在手机上不用滚；单字词一页就一个字，放大。
 * foldKnown：以前的词里学过的字（item.known）收成一行，点开才是整块。复习里答错了来看讲解的不收
 */
export function CharacterCards({ word, audio, foldKnown = false }: { word: WordData; audio?: AudioRef; foldKnown?: boolean }) {
  const characters = word.characters ?? [];
  const cards = onceEach(characters);
  const [playUpTo, setPlayUpTo] = useState(0);
  const [round, setRound] = useState(0);
  // 收起来的字里点开了哪几个。点开以后那一行没了：焦点交给换上来的整块，键盘和读屏接得上
  const [opened, setOpened] = useState<number[]>([]);
  const openedPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (opened.length > 0) openedPanel.current?.focus({ preventScroll: true });
  }, [opened]);
  const isKnown = (i: number) => foldKnown && Boolean(characters[i].known);
  // 没学过的几个字依次写；学过的不排进去，点开了马上写
  const turn = (i: number) => cards.filter(({ index }) => index < i && !isKnown(index)).length;
  if (characters.length === 0) return <EmptyNote>No character breakdown for this word.</EmptyNote>;
  // 田字格的边长：屏幕剩下的高度几行平分（--chrome 是顶栏、标题、按钮占掉的；横屏一行两个字），画板四边留白一样宽；
  // 再给右边的文字和喇叭留出宽度（--text 含间距，词库里最长的单词放得下，不从中间断开）
  const noted = characters.some(hasCharacterNotes);
  const single = cards.length === 1;
  const size = noted ? (single ? 'clamp(96px, calc(var(--column) - 2 * var(--pad) - var(--text)), 150px)' : '92px') : 'clamp(80px, min((var(--app-h) - var(--safe-t) - var(--safe-b) - var(--chrome)) / var(--rows) - 12px - 2 * var(--pad), var(--column) - 2 * var(--pad) - var(--text)), 168px)';
  const rows = { '--portrait': cards.length, '--landscape': Math.ceil(cards.length / 2) } as React.CSSProperties;
  return (
    <div className="flex-1 flex flex-col">
      <div className="[container-type:inline-size]">
        {/* --column 是画板的宽度；不认 cqw 的浏览器（iOS 15、2022 年以前的 Chrome）按最窄的手机算 */}
        <div
          className={`flex flex-col flat:grid ${noted && single ? '' : 'flat:grid-cols-2'} gap-3 [--text:178px] narrow:[--text:174px] [--chrome:292px] short:[--chrome:272px] mouse:[--chrome:324px] flat:[--chrome:204px] [--rows:var(--portrait)] flat:[--rows:var(--landscape)] [--column:288px] supports-[width:1cqw]:[--column:100cqw] flat:supports-[width:1cqw]:[--column:calc(50cqw-6px)] narrow:[--pad:12px] ${characters.length > 2 ? '[--pad:12px]' : '[--pad:16px]'}`}
          style={rows}
        >
          {cards.map(({ item, index: i }) => {
            const known = isKnown(i);
            if (known && !opened.includes(i)) return <KnownCharacter key={i} item={item} index={i} audio={audio} onOpen={() => setOpened(before => [...before, i])} />;
            const drawing = (
              <StrokeOrderAnimation
                character={item.character}
                size={size}
                bare
                autoPlay={known || turn(i) <= playUpTo}
                onComplete={known ? undefined : () => setPlayUpTo(prev => Math.max(prev, turn(i) + 1))}
                round={round}
              />
            );
            const pinyin = <p className="text-[26px] narrow:text-[22px] leading-tight font-bold tracking-normal text-ios-label"><span className="sr-only" lang="zh-CN">{item.character}, </span>{toneMarks(item.pinyin)}</p>;
            // 十四个字母以上的单词（accomplishment）只有两个字的释义里有，小一号才放得下
            const meaning = <p className={`mt-1 leading-snug text-tidy break-words text-ios-label ${/[a-z]{14}/i.test(item.definition) ? 'text-cap' : 'text-note'}`}><Senses definition={item.definition} stacked brief={noted} spaced={noted && single} /></p>;
            const character = noted && single ? (
              // 田字格大，右边只剩一栏：喇叭放在拼音那一行，意思占满整栏，几个词性的不挤成一长条
              <>
                <div className="shrink-0 self-start">{drawing}</div>
                <div className="flex-1 min-w-0 ml-4 narrow:ml-3">
                  <div className="flex items-center justify-between gap-2">{pinyin}<span className="inline-flex short:-my-1.5"><CharacterAudio item={item} index={i} audio={audio} /></span></div>
                  {meaning}
                </div>
              </>
            ) : (
              <>
                {drawing}
                <div className="flex-1 min-w-0 ml-3.5 mr-1.5 narrow:ml-3 narrow:mr-1">{pinyin}{meaning}</div>
                <CharacterAudio item={item} index={i} audio={audio} />
              </>
            );
            return noted ? (
              <Panel key={i} {...(known ? { ref: opened[opened.length - 1] === i ? openedPanel : undefined, tabIndex: -1 } : {})} className={`p-[var(--pad)] flex flex-col outline-none ${single ? 'gap-4 flat:flex-row flat:items-start flat:gap-6' : 'gap-2.5'}`}>
                {/* 横过来只有一个字时画板占满一行：左边字，右边讲解，不用滚 */}
                <div className={`flex items-center ${single ? 'flat:flex-1 flat:min-w-0' : ''}`}>{character}</div>
                {hasCharacterNotes(item) && (single ? <div className="flat:flex-1 flat:min-w-0"><CharacterParts item={item} large /></div> : <CharacterParts item={item} />)}
              </Panel>
            ) : <Panel key={i} className="p-[var(--pad)] flex items-center">{character}</Panel>;
          })}
        </div>
      </div>
      <SecondIsLight word={word} className="mt-3 text-body" />
      <WatchAgain className={`${noted ? '' : 'mt-3'} self-center`} onClick={() => { setPlayUpTo(0); setRound(n => n + 1); }} />
    </div>
  );
}

const CharacterAudio = ({ item, index, audio, variant = 'soft' }: { item: NonNullable<WordData['characters']>[number]; index: number; audio?: AudioRef; variant?: 'soft' | 'plain' }) => (
  <span ref={index === 0 ? audio : undefined} className="inline-flex">
    <AudioPlayer text={item.character} audioUrl={item.audio || undefined} language="zh-CN" variant={variant} label={`Play character ${index + 1}`} />
  </span>
);

/** 以前的词里学过的字：一行，字、这个词里的读音和意思、喇叭。点一下换成整块的讲解 */
const KnownCharacter = ({ item, index, audio, onOpen }: { item: NonNullable<WordData['characters']>[number]; index: number; audio?: AudioRef; onOpen: () => void }) => (
  <Panel className="flat:self-start pr-[var(--pad)] flex items-center" data-known-character={item.character}>
    <button
      type="button"
      aria-expanded={false}
      onClick={onOpen}
      className="flex-1 min-w-0 min-h-[64px] pl-[var(--pad)] pr-2 py-2.5 flex items-center gap-3 rounded-panel text-left hover:bg-ios-fill active:bg-ios-fill focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
    >
      <span lang="zh-CN" className="shrink-0 font-zh font-medium text-[34px] leading-none text-ios-label">{item.character}</span>
      <span className="flex-1 min-w-0">
        <span className="block text-body leading-snug font-semibold tracking-normal text-ios-label">{toneMarks(item.pinyin)}</span>
        <span className="block text-note leading-snug text-tidy text-ios-label"><Senses definition={item.definition} /></span>
      </span>
      <ChevronDown size={20} strokeWidth={2.2} className="shrink-0 text-ios-secondary" aria-hidden="true" />
    </button>
    <CharacterAudio item={item} index={index} audio={audio} />
  </Panel>
);

/** 露出这么多才算看得见 */
const ENOUGH = 0.7;

/**
 * 三、四级的单字词没有字页：在词页的释义下面写一遍给学习者看。露出来了才开始写（矮屏上要往下滚，提前写完就看不到了）；
 * 笔画取不到时整块不显示。用的地方给 key={word.id}
 */
export function HowToWrite({ character }: { character: string }) {
  const panel = useRef<HTMLDivElement>(null);
  const [strokes, setStrokes] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [seen, setSeen] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let cancelled = false;
    loadCharacterData(character).then(
      data => { if (!cancelled) setStrokes(data.strokes.length); },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => { cancelled = true; };
  }, [character]);
  useEffect(() => {
    if (!panel.current) return;
    const observer = new IntersectionObserver(entries => {
      // 不看 isIntersecting：Safari 上刚露出一条边就是 true
      if (!entries.some(entry => entry.intersectionRatio >= ENOUGH)) return;
      setSeen(true);
      observer.disconnect();
    }, { threshold: ENOUGH });
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, []);
  if (failed) return null;
  return (
    <div ref={panel}>
      <Panel className="p-4 flex items-center gap-4 [--write:150px] short:[--write:128px]">
        <StrokeOrderAnimation character={character} size="var(--write)" bare autoPlay={seen} round={round} />
        <div className="flex-1 min-w-0">
          <h3 className="text-lead leading-snug font-semibold text-balance text-ios-label">How to write it</h3>
          {strokes !== null && <p className="mt-0.5 text-note text-ios-secondary">{strokes === 1 ? '1 stroke' : `${strokes} strokes`}</p>}
          <WatchAgain className="mt-1.5 -ml-4" onClick={() => { setSeen(true); setRound(n => n + 1); }} />
        </div>
      </Panel>
    </div>
  );
}

/** 词页的主角：深蓝画板里一个字一格田字格，下面拼音和发音。矮屏、横屏和笔记本的窗口里拼音和喇叭排成一行，省出的高度给释义；拼音太长时喇叭才换到下一行 */
export function WordHero({ word, audio }: { word: WordData; audio?: AudioRef }) {
  return (
    <Panel tone="brand" className="px-5 py-7 short:pt-5 short:pb-4 flat:py-4 flat:sticky flat:top-3 flat:self-start flex flex-col items-center">
      <h2 className="w-full text-center">
        {/* 没有字表的词拿不到汉字，词形是占位的英文，不拆进田字格 */}
        {isRealWordForm(word.hanzi) ? <WordTiles word={word.hanzi} className={`${Array.from(word.hanzi).length === 1 ? 'short:max-w-[124px]' : 'short:max-w-[240px]'} mx-auto`} /> : <span className="text-display">{word.hanzi}</span>}
      </h2>
      <div className="mt-6 short:mt-3 flex flex-col short:flex-row short:flex-wrap justify-center items-center gap-6 short:gap-x-4 short:gap-y-3 [@media(min-width:600px)_and_(max-height:869px)]:flex-row [@media(min-width:600px)_and_(max-height:869px)]:flex-wrap [@media(min-width:600px)_and_(max-height:869px)]:gap-x-4 [@media(min-width:600px)_and_(max-height:869px)]:gap-y-3">
        <p className="text-[32px] short:text-[27px] leading-tight font-semibold tracking-normal text-center">{word.pinyin}</p>
        <span ref={audio} className="inline-flex">
          <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" variant="onBrand" label="Play the word" autoPlay={autoPlayOn()} />
        </span>
      </div>
    </Panel>
  );
}

// 释义的字号：短的 30px，长的降档，最长的（「被」一百六十多个字母）用正文，不排成一堵黑墙
const SENSE_SIZES = ['text-[30px] leading-[1.15] font-bold tracking-[-0.015em] short:text-[25px]', 'text-headline', 'text-lead font-semibold', 'text-body font-medium'];
/** narrow：旁边有照片。里面有断不开的长词（good‑looking）时小一号，不挤到照片上 */
const senseSize = (text: string, first: boolean, narrow = false) => {
  const long = narrow && /[^\s;]{12,}/.test(text);
  const step = long ? 1 : [40, 72, 110].findIndex(limit => text.length <= limit);
  return SENSE_SIZES[Math.min(SENSE_SIZES.length - 1, (step < 0 ? 3 : step) + (first ? 0 : 1))];
};

/** 词页的照片（一、二级能拍出来的词）：意思就在旁边写着，读屏器不念。取不到时整块不显示，意思占满一行 */
const WordPhoto = ({ src, onMissing }: { src: string; onMissing: () => void }) => (
  // eslint-disable-next-line @next/next/no-img-element
  <img src={src} alt="" width={128} height={128} onError={onMissing} className="shrink-0 w-[116px] h-[116px] roomy:w-32 roomy:h-32 [@media(max-width:374px)]:w-[100px] [@media(max-width:374px)]:h-[100px] rounded-tile bg-ios-bg object-cover outline outline-1 -outline-offset-1 outline-black/[0.06]" />
);

/** 旁边有照片、栏窄的时候：先在分号后面换行，一条意思自己放不下一行才在词间断开（不断成「to rest; to / take a break」） */
const Meanings = ({ text }: { text: string }) => (
  <>{splitMeanings(loosen(text)).map((meaning, i, all) => <React.Fragment key={i}><span className="inline-block"><Phrases text={i < all.length - 1 ? `${meaning};` : meaning} weight="" /></span>{' '}</React.Fragment>)}</>
);

/**
 * 释义：素材里多个词性用「 | 」隔开（「n. science | adj. scientific」），一个词性一段，第一段最大。
 * 一、二级的最后那句补充另起一行、小一号，和练习的题干一样
 */
export function DefinitionBlock({ word }: { word: WordData }) {
  const [missing, setMissing] = useState<string | null>(null);
  const photo = word.photo && word.photo !== missing ? word.photo : null;
  const beginner = word.characters?.some(hasCharacterNotes);
  const senses = definitionSenses(word.definition).map(({ pos, text }) => ({ pos, ...(beginner ? splitLastAside(text) : { main: text, aside: null }) }));
  return (
    <section aria-label="Meaning" className="flex items-start gap-4">
      <div className="flex-1 min-w-0 flex flex-col gap-3.5 short:gap-2.5">
      {senses.length === 0 && <EmptyNote>No definition yet.</EmptyNote>}
      {senses.map((sense, i) => (
        <div key={i}>
          {sense.pos && <p className="text-note font-semibold text-ios-secondary">{sense.pos}</p>}
          <p className={`mt-0.5 text-tidy break-words text-ios-label ${senseSize(sense.main, i === 0, Boolean(photo))}`}>{photo ? <Meanings text={sense.main} /> : <Phrases text={sense.main} weight="" />}</p>
          {sense.aside && <p className="mt-1 text-body text-tidy text-ios-secondary"><Phrases text={sense.aside} /></p>}
        </div>
      ))}
      </div>
      {photo && <WordPhoto src={photo} onMissing={() => setMissing(photo)} />}
    </section>
  );
}

// 一行一个字：汉字和喇叭在两边，中间拼音、意思；一行两个字：意思排在下面，占满整块。窄屏放不下两个，都是一行一个
const ONE_A_ROW = { grid: '', character: 'row-span-2', meaning: 'col-start-2', audio: 'row-span-2' };
const TWO_A_ROW = {
  grid: 'grid-cols-2 narrow:grid-cols-1',
  character: 'narrow:row-span-2',
  meaning: 'col-span-3 pr-1.5 pb-1 narrow:col-span-1 narrow:col-start-2 narrow:p-0',
  audio: 'narrow:row-span-2',
};
// 六个字母的拼音（窗 chuāng）在 360 宽的手机上也放不下，会压到喇叭上：375 以下就一行一个
const TWO_A_ROW_LONG = {
  grid: 'grid-cols-2 [@media(max-width:374px)]:grid-cols-1',
  character: '[@media(max-width:374px)]:row-span-2',
  meaning: 'col-span-3 pr-1.5 pb-1 [@media(max-width:374px)]:col-span-1 [@media(max-width:374px)]:col-start-2 [@media(max-width:374px)]:p-0',
  audio: '[@media(max-width:374px)]:row-span-2',
};
const LONG_PINYIN = /[^\s\d]{6}/;

/** 词页下面的逐字拆解：两个字、四个字一行两个，三个字一行一个。单字词拆不出字，不显示 */
export function CharacterBreakdown({ word }: { word: WordData }) {
  const characters = word.characters ?? [];
  if (characters.length === 0) return null;
  const tiles = onceEach(characters);
  const long = characters.some(item => LONG_PINYIN.test(toneMarks(item.pinyin)));
  const place = tiles.length % 2 === 1 ? ONE_A_ROW : long ? TWO_A_ROW_LONG : TWO_A_ROW;
  return (
    <section aria-label="Characters" className={`grid gap-2.5 ${place.grid}`}>
      {tiles.map(({ item, index: i }) => (
        <div key={i} className="min-w-0 rounded-tile bg-ios-bg pl-3.5 pr-2 py-2 grid grid-cols-[auto_1fr_auto] content-start items-center gap-x-2.5">
          <span className={`font-zh font-medium text-[30px] leading-none text-ios-label ${place.character}`} lang="zh-CN">{item.character}</span>
          <p className="min-w-0 text-body leading-snug font-semibold tracking-normal text-ios-label">{toneMarks(item.pinyin)}</p>
          <span className={`col-start-3 row-start-1 inline-flex ${place.audio}`}><CharacterAudio item={item} index={i} variant="plain" /></span>
          <p className={`min-w-0 text-note leading-snug text-tidy break-words text-ios-label ${place.meaning}`}><Senses definition={item.definition} stacked={hasCharacterNotes(item)} brief={hasCharacterNotes(item)} /></p>
        </div>
      ))}
      <SecondIsLight word={word} className="text-note" />
    </section>
  );
}

/** 单字词带出的词（一、二级）：学了「水」，「水果」就认得一半。没有的不显示 */
export function WordBuilds({ word }: { word: WordData }) {
  const builds = word.builds ?? [];
  if (builds.length === 0) return null;
  // 两个字、三个字的混在一起时，拼音那一列也对齐：第一列都按最长的词留宽（一个字宽 1em）
  const widest = Math.max(...builds.map(item => Array.from(item.hanzi).length));
  return (
    <section aria-label={`Words with ${word.hanzi}`}>
      <h2 className="text-lead font-bold text-ios-label">Words with <Zh>{word.hanzi}</Zh></h2>
      <Panel className="mt-2.5 px-4">
        {builds.map(item => (
          <div key={item.hanzi} className="py-3 flex items-center gap-4 border-t border-[#d9e0f0] first:border-t-0">
            <p className="shrink-0 min-w-[56px] text-[26px] leading-none font-medium text-ios-label" style={{ width: `${widest}em` }}><Zh className="text-[1em]">{item.hanzi}</Zh></p>
            <div className="min-w-0">
              <p className="text-body leading-snug font-semibold tracking-normal text-ios-label">{item.pinyin}</p>
              <p className="text-note leading-snug text-tidy break-words text-ios-label"><Phrases text={curly(item.definition)} /></p>
            </div>
          </div>
        ))}
      </Panel>
    </section>
  );
}

// 四分之三的词只有一两条搭配：每条一块画板，词块放大；更多条的排成一块画板里的列表
const FEW = 2;

/** 画板下面提一下这个词的意思：从搭配、例句回想词义时不用翻回词页。几个词性的不写：上面用的不一定是第一条（「去过中国」下面写 to spend (time)） */
const WordReminder = ({ word, className }: { word: WordData; className: string }) => {
  const [sense, ...others] = definitionSenses(word.definition);
  const line = useRef<HTMLParagraphElement>(null);
  // 放不下时整条意思去掉（见 Gloss），不从括号中间截断
  useGlossFit(line);
  return sense && others.length === 0 ? <div className={className}><p ref={line} className="text-body text-tidy text-ios-secondary"><Gloss className="[--lines:2] narrow:[--lines:3]" before={<Zh className="mr-1.5 font-semibold text-ios-label">{word.hanzi}</Zh>} text={sense.text} /></p></div> : null;
};

export function CollocationList({ word, audio }: { word: WordData; audio?: AudioRef }) {
  const collocations = word.collocations ?? [];
  if (collocations.length === 0) return <EmptyNote>No phrases for this word.</EmptyNote>;
  const few = collocations.length <= FEW;
  const items = collocations.map((item, i) => {
    const body = (
      <>
        <PhraseTiles text={item.collocation} target={word.hanzi || word.pinyin} beside={collocations.map(other => other.collocation)} size={few ? 'large' : 'small'} />
        <div className="flex items-end gap-3">
          <div className="flex-1 min-w-0">
            {item.pinyin && <p className={`font-medium tracking-normal text-tidy text-ios-pinyin ${few ? 'text-lead roomy:text-[21px]' : 'text-body'}`}>{pinyinLine(item.pinyin, true)}</p>}
            {item.translation && <p className={`mt-0.5 font-semibold text-tidy text-ios-label ${few ? 'text-lead roomy:text-[21px]' : 'text-body'}`}><Phrases text={curly(item.translation)} weight="" /></p>}
          </div>
          <span ref={i === 0 ? audio : undefined} className="inline-flex">
            <AudioPlayer text={cleanCollocation(item.collocation)} audioUrl={item.audio} language="zh-CN" variant="soft" label={`Play phrase ${i + 1}`} />
          </span>
        </div>
      </>
    );
    return few ? (
      // 高屏上词块再大一点（字数少的那些；四个字的已经和画板一样宽）
      <Panel key={i} className="p-5 short:p-4 roomy:p-6 flex flex-col gap-5 short:gap-3 roomy:gap-6 roomy:[&_span]:[--tile:62px]">{body}</Panel>
    ) : (
      <div key={i} className="py-4 short:py-3 flex flex-col gap-3 short:gap-2 border-t border-[#d9e0f0] first:border-t-0">{body}</div>
    );
  });
  if (!few) return <Panel className="px-5 short:px-4 py-1">{items}</Panel>;
  return (
    <>
      <div className={`flex flex-col gap-4 short:gap-3 ${items.length > 1 ? 'flat:grid flat:grid-cols-2' : ''}`}>{items}</div>
      <WordReminder word={word} className="hidden roomy:block mt-3" />
    </>
  );
}

/** 拼音大约多宽，是拼音字号的几倍：照 WordSans 500 字重量的，声调不影响宽度 */
const letterWidth = (letter: string) => (/[iljtfr' ]/.test(letter) ? (/[tfr]/.test(letter) ? 0.4 : 0.28) : /[mw]/i.test(letter) ? 0.9 : /[csz]/.test(letter) ? 0.51 : /[A-Z]/.test(letter) ? 0.7 : 0.61);
const pinyinWidth = (pinyin: string) => Array.from(pinyin.normalize('NFD').replace(/[\u0300-\u036f]/g, '')).reduce((sum, letter) => sum + letterWidth(letter), 0);

// 「的、了、吗」和前一个词连着不换行，最多连这么宽：最窄的手机上也放得下
const roomFor = (run: RubyWord[]) => run.reduce((sum, word) => sum + Math.max(Array.from(word.zh).length * 32, pinyinWidth(word.pinyin) * 18) + (word.target ? 16 : 0) + 6, 0) <= 246;

// 问号、叹号右边空着大半格，后面的引号往回收：「你见过雪吗？”」
const closeQuote = (marks: string) => {
  const [, end, quote] = /^(.*[？！])([”’])$/.exec(marks) ?? [];
  return quote ? <>{end}<span className="-ml-[0.45em]">{quote}</span></> : marks;
};

/**
 * 一句话，拼音标在每个词的正上方，正在学的词圈出来。词和词之间才折行，一行放得下的小句不拆开；标点跟在词后面，不算在词的宽度里，拼音才对得正。
 * target：练习题里正在考的词另外画（空位、填上的字），targetEms 是它比字宽出几个字。gap：每个词下面留的行距
 */
export const RubyText = ({ words, sentence, className, target, targetEms = 0, gap = 'mb-3.5' }: { words: RubyWord[]; sentence: React.ReactNode; className: string; target?: (word: string) => React.ReactNode; targetEms?: number; gap?: string }) => {
  const box = useRef<HTMLParagraphElement>(null);
  useClauses(box);
  const draw = (word: RubyWord, key: number) => {
    const [before, core, after] = splitMarks(word.zh);
    // 拼音比词宽时（「上 shang」）词的两边有空：标点往回收，挨着字，不挨着拼音
    const hug = word.target && !target ? undefined : `min(0px, calc((${(Array.from(core).reduce((n, char) => n + (/[!-~]/.test(char) ? 0.6 : 1), 0) + (word.target ? targetEms : 0)).toFixed(2)}em - ${pinyinWidth(word.pinyin || word.reserved || '').toFixed(2)} * var(--pinyin)) / 2))`;
    return (
      <span key={key} className={`inline-flex items-end mr-1.5 ${gap} leading-[1.25] align-bottom`}>
        {before && <span style={{ marginRight: hug }}>{before}</span>}
        <span className={`inline-flex flex-col items-center ${word.target && !target ? `px-2 -my-1 py-1 rounded-chip ${TARGET}` : ''}`}>
          <span className={`font-sans text-[length:var(--pinyin)] leading-tight tracking-normal whitespace-nowrap ${word.target && !target ? 'text-ios-tint-pressed' : 'text-ios-pinyin'}${!word.pinyin && word.reserved ? ' invisible' : ''}`}>{word.pinyin || word.reserved || '\u00a0'}</span>
          <span className="whitespace-nowrap">{word.target && target ? target(core) : core}</span>
        </span>
        {after && <span style={{ marginLeft: hug }}>{closeQuote(after)}</span>}
      </span>
    );
  };
  // 按小句分段：标点跟在词后面，看每一组最后那个词
  const clauses = keepParticles(words, roomFor).reduce<RubyWord[][][]>((all, run) => {
    const last = all[all.length - 1];
    if (last && !CLAUSE_END.test(last[last.length - 1].slice(-1)[0].zh)) last.push(run);
    else all.push([run]);
    return all;
  }, []);
  const drawRuns = (runs: RubyWord[][]) => runs.map((run, i) => (run.length === 1 ? draw(run[0], i) : <Unbroken key={i}>{run.map(draw)}</Unbroken>));
  return (
    <p ref={box} className={`text-balance font-medium text-ios-label ${className}`} lang="zh-CN">
      <Spoken text={sentence}>
        {clauses.length > 1 ? clauses.map((runs, i) => <Clause key={i}>{drawRuns(runs)}</Clause>) : drawRuns(clauses[0] ?? [])}
      </Spoken>
    </p>
  );
};

// 例句的字号：只有几个字的 44px（矮屏、窄屏 36px），两行排得下；短句 36px，中等 32px，长句和一页两条的 27px，小屏各降一档。
// --pinyin 是标在上面的拼音
const SHORT_SENTENCE = 14;
const sentenceSize = (sentence: string, only: boolean) => {
  const length = Array.from(sentence).length;
  if (only && length <= 9) return '[--pinyin:20px] text-[44px] short:text-[36px] narrow:text-[36px] short:[--pinyin:18px] narrow:[--pinyin:18px]';
  if (only && length <= SHORT_SENTENCE) return '[--pinyin:18px] text-[36px] short:text-[32px] narrow:text-[32px]';
  if (only && length <= 24) return '[--pinyin:18px] text-[32px] short:text-[27px] narrow:text-[27px] short:[--pinyin:17px] narrow:[--pinyin:17px]';
  // 一页两条、又是长句：矮屏上再小一点，少滚一些
  if (!only && length > 24) return '[--pinyin:17px] text-[27px] short:text-[23px] narrow:text-[23px] short:[--pinyin:16px] narrow:[--pinyin:16px]';
  return '[--pinyin:17px] text-[27px] short:text-[25px] narrow:text-[25px]';
};

/** 例句和拼音：对不齐时退回中文一段、拼音一行 */
const Sentence = ({ item, word, only }: { item: NonNullable<WordData['examples']>[number]; word: WordData; only: boolean }) => {
  const size = sentenceSize(item.sentence, only);
  const words = item.pinyin ? rubyPinyin(item.sentence, item.pinyin) : null;
  // 每个词下面都留了行距，最后一行的收回来
  if (words) return <div className="-mb-3.5"><RubyText words={markTarget(words, word.hanzi, word.pinyin)} sentence={item.sentence} className={size} /></div>;
  return (
    <div>
      <p className={`leading-[1.45] font-medium text-balance text-ios-label ${size}`} lang="zh-CN"><TextWithTarget text={item.sentence} target={word.hanzi} /></p>
      {item.pinyin && <p className="mt-3 text-[18px] leading-snug font-medium text-balance text-ios-pinyin">{pinyinLine(item.pinyin)}</p>}
    </div>
  );
};

const PEEK = 68;

/**
 * 第二条例句。第一条太长、把屏幕占满时，它贴着屏幕底边露出一截，看得出下面还有一句；往下滚到它自己的位置就照常走。
 * 横屏两条并排，不用
 */
const NextPanel = ({ children }: { children: React.ReactNode }) => {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} className="sticky flat:static pt-3 flat:pt-0 bg-ios-surface" style={height === null ? undefined : { bottom: Math.min(0, PEEK - height) }}>
      {children}
    </div>
  );
};

/** 一块画板：上面是例句，细线下面是译文和喇叭 */
export function ExampleList({ word, audio }: { word: WordData; audio?: AudioRef }) {
  const examples = word.examples ?? [];
  if (examples.length === 0) return <EmptyNote>No example sentences for this word.</EmptyNote>;
  const only = examples.length === 1;
  return (
    <div className={`flex-1 flex flex-col ${only ? 'gap-3' : 'flat:grid flat:grid-cols-2 flat:content-start flat:gap-3'}`}>
      {examples.map((item, i) => {
        const translation = curly(item.translation ?? '');
        const panel = (
          // 只有一条的画板可以长到 500px，中文在中间；只有几个字的句子到 340px，不空出一大片。里面的字多时跟着长（min-height 压过 max-height）
          // scroll-mb：用键盘移到第一条的喇叭时往上滚一点，不让露出来的第二条挡着
          <Panel key={i} className={`flex flex-col ${only ? `flex-1 min-h-min ${Array.from(item.sentence).length <= SHORT_SENTENCE ? 'max-h-[340px]' : 'max-h-[500px]'}` : 'flat:h-full [&_button]:scroll-mb-20'}`}>
            <div className={`flex-1 px-5 ${only ? 'py-6 short:py-5 flex flex-col justify-center' : 'py-5 short:py-4'}`}><Sentence item={item} word={word} only={only} /></div>
            <div className={`mx-5 border-t border-[#d9e0f0] flex items-center gap-4 ${only ? 'py-5 short:py-4' : 'py-3.5 short:py-3'}`}>
              <p className={`flex-1 min-w-0 font-medium text-balance text-ios-label ${only && translation.length <= 90 ? 'text-[20px] leading-[1.4] tracking-[-0.012em]' : 'text-body'}`}><Phrases text={translation} weight="" /></p>
              {/* 这一页主角的发音是蓝色实心的，一屏只有一个：第一条的 */}
              <span ref={i === 0 ? audio : undefined} className="inline-flex">
                <AudioPlayer text={item.sentence} audioUrl={item.audio} language="zh-CN" variant={i === 0 ? 'circle' : 'soft'} label={`Play sentence ${i + 1}`} autoPlay={i === 0 && autoPlayOn()} />
              </span>
            </div>
          </Panel>
        );
        return i === 0 ? panel : <NextPanel key={i}>{panel}</NextPanel>;
      })}
      {only && <WordReminder word={word} className="mt-1" />}
    </div>
  );
}
