import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import { NoticeLine } from '@/components/app/icons';
import { Panel } from '@/components/app/Section';
import { autoPlayOn } from '@/src/lib/autoPlay';
import { curly } from '@/src/lib/definition';
import { isTile, pinyinOnTiles, placeTile, takeTile, wrongPlaces, type Slot } from '@/src/lib/exercise/order';
import { isQuiet } from '@/src/lib/exercise/quiet';
import type { OrderPuzzle } from '@/src/lib/types';

const EDGE = 'shadow-[inset_0_0_0_1.5px_theme(colors.ios.edge),0_3px_0_theme(colors.ios.edge)]';
const LOOK = {
  // 能点的：白底、描边、厚底边（同 OptionTile）
  idle: `bg-ios-surface ${EDGE} enabled:active:translate-y-[3px] enabled:active:shadow-[inset_0_0_0_1.5px_theme(colors.ios.edge)] enabled:hover:bg-ios-bg`,
  // 揭晓以后排对的那几块：不能再点，不要底边
  still: 'bg-ios-surface',
  right: 'bg-ios-green-bg ring-2 ring-inset ring-ios-green',
  wrong: 'bg-ios-red-bg ring-2 ring-inset ring-ios-red',
};
const TILE = 'relative shrink-0 h-[var(--tile)] px-[11px] narrow:px-2.5 inline-flex items-center justify-center rounded-chip font-zh font-medium text-[23px] narrow:text-[21px] roomy:text-[26px] leading-none whitespace-nowrap text-ios-label';
/** 一行排好的词块：行距固定，底下的横线才对得上 */
const ROW = 'flex flex-wrap gap-x-2 gap-y-[var(--gap)]';

/** 句末、逗号的墨只在格子左边，右边空半个字：收回来，词块里的字才居中 */
const Text = ({ tile, pinyin }: { tile: string; pinyin?: string }) => {
  const [, words, mark] = /^(.*?)([，。？！、；：]?)$/.exec(tile)!;
  const text = <span lang="zh-CN">{words}{mark && <span className="mr-[-0.42em]">{mark}</span>}</span>;
  // 拼音只对着词，不对着标点；先不给的（含要考的词的那块）空着占住位置，几块里的字才在一条线上
  return pinyin === undefined ? text : (
    <span className="flex flex-col items-center gap-[5px]">
      <span aria-hidden="true" className="font-sans text-note leading-none font-medium tracking-normal text-ios-pinyin">{pinyin || '\u00a0'}</span>
      {text}
    </span>
  );
};

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 词块换地方时滑过去，不是一闪就没了：记住每一块上一次在哪，挪了的从原来的位置滑到新位置。
 * box 里带 data-tile 的都算，同一块在上面和下面用同一个编号。位置按 box 里面算：中间页面可能滚过
 */
const useSlide = (box: React.RefObject<HTMLElement>, key: string) => {
  const places = useRef<Map<string, { left: number; top: number }>>(new Map());
  const sliding = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    const still = reducedMotion();
    const now = new Map<string, { left: number; top: number }>();
    const base = root.getBoundingClientRect();
    // 点得快时上一次还没滑完：先停下来，量到的才是它们该在的位置
    sliding.current.forEach(animation => animation.cancel());
    sliding.current = [];
    root.querySelectorAll<HTMLElement>('[data-tile]').forEach(tile => {
      const id = tile.dataset.tile!;
      const rect = tile.getBoundingClientRect();
      const to = { left: rect.left - base.left, top: rect.top - base.top };
      now.set(id, to);
      const from = places.current.get(id);
      if (still || !from || (Math.abs(from.left - to.left) < 1 && Math.abs(from.top - to.top) < 1)) return;
      sliding.current.push(tile.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { duration: 190, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' }));
    });
    places.current = now;
  }, [box, key]);
};

/**
 * 连词成句：上面是英文和排好的一行，下面是打乱的词块。点一块放上去，点上面的拿回来：从中间拿走的原处留一个空位，下一块先补它。
 * 词块上面标拼音：初学时句子里多半是没学过的词。要考的词不标，答完再标。一开始没有喇叭：考的是知不知道先后。
 * 第一次排错，只有位置不对的标红，留在原处自己改，挪开的就不红了；同时放一遍整句，词块多半没学过的人能听着排
 * （说了听不了的不放）。揭晓以后词块不能再动
 */
export default function OrderCard({ puzzle, tiles, placed, onPlace, wrongAnswer, revealed, correct, checkRef, lineRef, onPlay, children }: {
  puzzle: OrderPuzzle;
  /** 打乱的词块 */
  tiles: string[];
  /** 排好的一行：tiles 里的第几块，或者空位 */
  placed: Slot[];
  onPlace: (placed: Slot[]) => void;
  /** 第一次排错的那个顺序；没有错过为 null */
  wrongAnswer: string[] | null;
  revealed: boolean;
  correct: boolean;
  /** 底栏的 Check：只用键盘排完最后一块，焦点交给它 */
  checkRef?: React.RefObject<HTMLButtonElement>;
  /** 排好的那几行：揭晓以后滚到结果面板上面，看得见哪里排错了 */
  lineRef?: React.Ref<HTMLDivElement>;
  /** 听了一遍整句 */
  onPlay?: () => void;
  /** 词块下面说一声（换了一道题、少了几个词） */
  children?: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const pinyin = pinyinOnTiles(puzzle, tiles, revealed);
  const line = placed.map(slot => (isTile(slot) ? tiles[slot] : null));
  useSlide(box, placed.map(slot => (isTile(slot) ? slot : '-')).join());
  const untouched = wrongAnswer !== null && line.join(' ') === wrongAnswer.join(' ');
  // 第一次排错的那几个位置：同一块还在那里就是红的。揭晓以后按最后排的看
  const wrongBefore = wrongAnswer && !revealed ? wrongPlaces(puzzle, wrongAnswer) : [];
  const wrongNow = revealed ? (correct ? [] : wrongPlaces(puzzle, line as string[])) : wrongBefore.filter(at => line[at] === wrongAnswer![at]);
  const lookOf = (at: number) => (revealed && correct ? LOOK.right : wrongNow.includes(at) ? LOOK.wrong : revealed ? LOOK.still : LOOK.idle);
  const nextGap = placed.findIndex(slot => !isTile(slot));
  // 红的都挪走以后不再说「Not quite」：已经改对了、还没点 Check 的，看着像还是不对。从末尾拿走的不留空位，所以数放上去几块，不看有没有空位
  const down = placed.filter(isTile).length;
  const notice = wrongNow.length > 0 ? 'Not quite. Move the red words.' : down === tiles.length ? 'Now check it again.' : down > 0 ? 'Now fill in the rest.' : 'Not quite. Try again.';

  // 底下的横线有几条：照整句排开要几行，一开始就留够地方，放词块时下面的不往下跳（排错的顺序偶尔会多折一行）
  const area = useRef<HTMLDivElement>(null);
  useImperativeHandle(lineRef, () => area.current as HTMLDivElement);
  const [rows, setRows] = useState(1);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const [tile, gap] = ['--tile', '--gap'].map(name => parseFloat(style.getPropertyValue(name)));
      setRows(Math.max(1, Math.round((el.clientHeight - parseFloat(style.paddingBottom) + gap) / (tile + gap))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const noticeRef = useRef<HTMLDivElement>(null);
  // 按排错的那一串看，不按数组：外面每次渲染都给一个新数组，动一块词块焦点就又跳到这句上、页面跟着滚
  const wrongText = wrongAnswer?.join(' ');
  useEffect(() => {
    if (wrongText && !revealed) {
      noticeRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      noticeRef.current?.focus({ preventScroll: true });
    }
  }, [wrongText, revealed]);

  /** 用键盘点的（Tab 移过来按回车）：这一块换了地方，焦点交给下一块，不掉到页面开头。都放上去了交给 Check；
   * 又排成刚才错的那样时 Check 点不了，留在排好的最后一块上 */
  const refocus = (event: React.MouseEvent, next: string) => {
    if (event.detail !== 0) return;
    requestAnimationFrame(() => {
      const check = checkRef?.current?.disabled === false ? checkRef.current : null;
      (box.current?.querySelector<HTMLElement>(next) ?? check ?? box.current?.querySelector<HTMLElement>('[data-line] button:last-of-type'))?.focus();
    });
  };
  const right = wrongAnswer ? wrongAnswer.length - wrongBefore.length : 0;

  return (
    <main className={`flex-1 flex flex-col [--gap:14px] short:[--gap:10px] ${pinyin ? '[--tile:60px] roomy:[--tile:66px] short:[--tile:56px]' : '[--tile:50px] roomy:[--tile:56px] short:[--tile:46px]'}`}>
      <h1 className="mb-3 flat:mb-2 text-lead short:text-body leading-snug font-semibold text-ios-secondary">Put the words in order</h1>
      <div ref={box} className="flex flex-col flat:grid flat:grid-cols-2 flat:gap-5">
        <Panel className="p-5 short:p-4">
          <p className="text-[22px] short:text-[20px] leading-snug font-semibold tracking-[-0.02em] text-tidy text-ios-label" data-stem="" lang="en">{curly(puzzle.translation)}</p>
          {/* 三层叠在一格里：横线（每行词块下面一条）；整句排开占的地方，看不见也念不出来；排好的词块 */}
          <div ref={area} className={`relative scroll-my-3 mt-5 short:mt-4 pb-2 grid [&>*]:[grid-area:1/1] ${wrongAnswer && untouched && !revealed ? 'shake' : ''}`}>
            <div aria-hidden="true" className="absolute inset-0">
              {Array.from({ length: rows }, (_, i) => (
                <span key={i} className="absolute inset-x-0 border-b-2 border-[#cdd5e8]" style={{ top: `calc(${i + 1} * var(--tile) + ${i} * var(--gap) + 5px)` }} />
              ))}
            </div>
            <div aria-hidden="true" className={`invisible content-start ${ROW}`}>
              {puzzle.tiles.map((tile, i) => <span key={i} className={TILE}><Text tile={tile} pinyin={pinyin && puzzle.tilePinyin?.[i]} /></span>)}
            </div>
            <div role="group" aria-label="Your sentence" data-line="" className={`content-start ${ROW}`}>
              {placed.map((slot, at) => (isTile(slot) ? (
                <button
                  key={slot}
                  type="button"
                  data-tile={slot}
                  data-look={revealed && correct ? 'right' : wrongNow.includes(at) ? 'wrong' : undefined}
                  disabled={revealed}
                  onClick={event => {
                    onPlace(takeTile(placed, slot));
                    refocus(event, `[data-bank] [data-tile="${slot}"]`);
                  }}
                  className={`${TILE} ${lookOf(at)} transition-[background-color] focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint`}
                >
                  <Text tile={tiles[slot]} pinyin={pinyin?.[slot]} /><span className="sr-only">{wrongNow.includes(at) && ', in the wrong place'}{!revealed && ', take it back'}</span>
                </button>
              ) : (
                // 空位：同题干里的空格，虚线框。下一块补的是最前面那个，蓝的
                <span key={`gap-${at}`} data-gap="" className={TILE}>
                  <span aria-hidden="true" className={`absolute inset-0 rounded-chip border-2 border-dashed ${at === nextGap ? 'border-ios-tint bg-ios-tint-bg' : 'border-[#b3bac9]'}`} />
                  <span aria-hidden="true" className="invisible"><Text tile={tiles[slot.gap]} pinyin={pinyin?.[slot.gap]} /></span>
                  <span className="sr-only">empty place</span>
                </span>
              )))}
            </div>
          </div>
        </Panel>
        <div>
          <div data-bank="" role="group" aria-label="Words" className="mt-6 short:mt-4 flat:mt-0 scroll-my-3 flex flex-wrap justify-center gap-x-2.5 gap-y-3.5 short:gap-y-2.5">
            {tiles.map((tile, index) => (placed.includes(index) ? (
              // 放上去了：原处留一个浅灰的印子，别的词块不挪地方
              <span key={index} aria-hidden="true" className={`${TILE} ${revealed ? 'invisible' : 'bg-ios-bg !text-transparent [&_*]:!text-transparent select-none'}`}><Text tile={tile} pinyin={pinyin?.[index]} /></span>
            ) : (
              <button
                key={index}
                type="button"
                data-tile={index}
                disabled={revealed}
                onClick={event => {
                  onPlace(placeTile(placed, index));
                  refocus(event, '[data-bank] [data-tile]');
                }}
                className={`${TILE} ${LOOK.idle} focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint`}
              >
                <span aria-hidden="true" className="hidden mouse:block absolute left-[5px] top-[3px] font-sans text-[11px] leading-none font-semibold text-ios-secondary">{index + 1}</span>
                <Text tile={tile} pinyin={pinyin?.[index]} />
              </button>
            )))}
          </div>
          {wrongAnswer && !revealed && (
            <div ref={noticeRef} tabIndex={-1} className="mt-5 short:mt-3 outline-none scroll-mb-5 flex items-center gap-3">
              <NoticeLine role="status" className="flex-1 min-w-0 px-1">
                {notice}
                {right > 0 && wrongNow.length > 0 && <span className="block narrow:hidden mt-0.5 font-normal text-ios-secondary">The other {right === 1 ? 'word is' : 'words are'} in the right place.</span>}
              </NoticeLine>
              {!isQuiet() && <AudioPlayer text={puzzle.sentence} audioUrl={puzzle.audio} language="zh-CN" variant="soft" label="Play the sentence" onPlay={onPlay} autoPlay={autoPlayOn()} />}
            </div>
          )}
          {children}
        </div>
      </div>
      <p aria-live="polite" className="sr-only"><span lang="zh-CN">{line.map(tile => tile ?? '…').join('')}</span></p>
    </main>
  );
}
