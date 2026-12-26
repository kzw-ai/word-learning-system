import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NoticeLine } from '@/components/app/icons';
import { Panel } from '@/components/app/Section';
import { curly } from '@/src/lib/definition';
import { rightSoFar } from '@/src/lib/exercise/order';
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
const TILE = 'relative shrink-0 h-[var(--tile)] px-3.5 narrow:px-3 inline-flex items-center justify-center rounded-chip font-zh font-medium text-[23px] narrow:text-[21px] roomy:text-[26px] leading-none whitespace-nowrap text-ios-label';
/** 一行排好的词块：行距固定，底下的横线才对得上 */
const ROW = 'flex flex-wrap gap-x-2 gap-y-[var(--gap)]';

/** 句末、逗号的墨只在格子左边，右边空半个字：收回来，词块里的字才居中 */
const Text = ({ tile }: { tile: string }) => {
  const [, words, mark] = /^(.*?)([，。？！、；：]?)$/.exec(tile)!;
  return <span lang="zh-CN">{words}{mark && <span className="mr-[-0.42em]">{mark}</span>}</span>;
};

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 词块换地方时滑过去，不是一闪就没了：记住每一块上一次在哪，挪了的从原来的位置滑到新位置。
 * box 里带 data-tile 的都算，同一块在上面和下面用同一个编号
 */
const useSlide = (box: React.RefObject<HTMLElement>, key: string) => {
  const places = useRef<Map<string, DOMRect>>(new Map());
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    const still = reducedMotion();
    const now = new Map<string, DOMRect>();
    root.querySelectorAll<HTMLElement>('[data-tile]').forEach(tile => {
      const id = tile.dataset.tile!;
      const to = tile.getBoundingClientRect();
      now.set(id, to);
      const from = places.current.get(id);
      if (still || !from || (Math.abs(from.left - to.left) < 1 && Math.abs(from.top - to.top) < 1)) return;
      tile.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { duration: 190, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' });
    });
    places.current = now;
  }, [box, key]);
};

/**
 * 连词成句：上面是英文和排好的一行，下面是打乱的词块。点一块放上去，点上面的拿回来。
 * 词块没有拼音也没有喇叭：考的就是认不认得、知不知道先后。第一次排错，从错的那一块起标红，留在原处自己改；揭晓以后词块不能再动
 */
export default function OrderCard({ puzzle, tiles, placed, onPlace, wrongAnswer, revealed, correct, children }: {
  puzzle: OrderPuzzle;
  /** 打乱的词块 */
  tiles: string[];
  /** 排好的：tiles 里的第几块，按先后 */
  placed: number[];
  onPlace: (placed: number[]) => void;
  /** 第一次排错的那个顺序；没有错过为 null */
  wrongAnswer: string[] | null;
  revealed: boolean;
  correct: boolean;
  /** 词块下面说一声（换了一道题、少了几个词） */
  children?: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const line = placed.map(i => tiles[i]);
  useSlide(box, placed.join());
  // 揭晓以后、或者刚排错还没动过：从错的那一块起标红
  const untouched = wrongAnswer !== null && line.join(' ') === wrongAnswer.join(' ');
  const wrongFrom = revealed || untouched ? (correct && revealed ? tiles.length : rightSoFar(puzzle, line)) : null;
  const lookOf = (at: number) => (revealed && correct ? LOOK.right : wrongFrom !== null && at >= wrongFrom ? LOOK.wrong : revealed ? LOOK.still : LOOK.idle);

  // 底下的横线有几条：照整句排开要几行，一开始就留够地方，放词块时下面的不往下跳（排错的顺序偶尔会多折一行）
  const area = useRef<HTMLDivElement>(null);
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
  useEffect(() => {
    if (wrongAnswer && !revealed) {
      noticeRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      noticeRef.current?.focus({ preventScroll: true });
    }
  }, [wrongAnswer, revealed]);

  /** 用键盘点的（Tab 移过来按回车）：这一块换了地方，焦点交给下一块，不掉到页面开头 */
  const refocus = (event: React.MouseEvent, next: string) => {
    if (event.detail !== 0) return;
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(next)?.focus());
  };
  const right = wrongAnswer ? rightSoFar(puzzle, wrongAnswer) : 0;

  return (
    <main className="flex-1 flex flex-col [--tile:50px] [--gap:14px] roomy:[--tile:56px] short:[--tile:46px] short:[--gap:10px]">
      <h1 className="mb-3 flat:mb-2 text-lead short:text-body leading-snug font-semibold text-ios-secondary">Put the words in order</h1>
      <div ref={box} className="flex flex-col flat:grid flat:grid-cols-2 flat:gap-5">
        <Panel className="p-5 short:p-4">
          <p className="text-[22px] short:text-[20px] leading-snug font-semibold tracking-[-0.02em] text-tidy text-ios-label" data-stem="" lang="en">{curly(puzzle.translation)}</p>
          {/* 三层叠在一格里：横线（每行词块下面一条）；整句排开占的地方，看不见也念不出来；排好的词块 */}
          <div ref={area} className={`relative mt-5 short:mt-4 pb-2 grid [&>*]:[grid-area:1/1] ${wrongAnswer && untouched && !revealed ? 'shake' : ''}`}>
            <div aria-hidden="true" className="absolute inset-0">
              {Array.from({ length: rows }, (_, i) => (
                <span key={i} className="absolute inset-x-0 border-b-2 border-[#cdd5e8]" style={{ top: `calc(${i + 1} * var(--tile) + ${i} * var(--gap) + 5px)` }} />
              ))}
            </div>
            <div aria-hidden="true" className={`invisible content-start ${ROW}`}>
              {puzzle.tiles.map((tile, i) => <span key={i} className={TILE}><Text tile={tile} /></span>)}
            </div>
            <div role="group" aria-label="Your sentence" data-line="" className={`content-start ${ROW}`}>
              {placed.map((index, at) => (
                <button
                  key={index}
                  type="button"
                  data-tile={index}
                  data-look={revealed && correct ? 'right' : wrongFrom !== null && at >= wrongFrom ? 'wrong' : undefined}
                  disabled={revealed}
                  onClick={event => {
                    onPlace(placed.filter(i => i !== index));
                    refocus(event, `[data-bank] [data-tile="${index}"]`);
                  }}
                  className={`${TILE} ${lookOf(at)} transition-[background-color] focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint`}
                >
                  <Text tile={tiles[index]} /><span className="sr-only">, take it back</span>
                </button>
              ))}
            </div>
          </div>
        </Panel>
        <div>
          <div data-bank="" role="group" aria-label="Words" className="mt-6 short:mt-4 flat:mt-0 scroll-my-3 flex flex-wrap justify-center gap-x-2.5 gap-y-3.5 short:gap-y-2.5">
            {tiles.map((tile, index) => (placed.includes(index) ? (
              // 放上去了：原处留一个浅灰的印子，别的词块不挪地方
              <span key={index} aria-hidden="true" className={`${TILE} ${revealed ? 'invisible' : 'bg-ios-bg !text-transparent select-none'}`}><Text tile={tile} /></span>
            ) : (
              <button
                key={index}
                type="button"
                data-tile={index}
                disabled={revealed}
                onClick={event => {
                  onPlace([...placed, index]);
                  refocus(event, '[data-bank] [data-tile]');
                }}
                className={`${TILE} ${LOOK.idle} focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint`}
              >
                <span aria-hidden="true" className="hidden mouse:block absolute left-[5px] top-[3px] font-sans text-[11px] leading-none font-semibold text-ios-secondary">{index + 1}</span>
                <Text tile={tile} />
              </button>
            )))}
          </div>
          {wrongAnswer && !revealed && (
            <div ref={noticeRef} tabIndex={-1} className="mt-5 short:mt-3 outline-none scroll-mb-5">
              <NoticeLine role="status" className="px-1">
                Not quite. {untouched ? 'Move the red words.' : 'Try again.'}
                {right > 0 && <span className="block mt-0.5 font-normal text-ios-secondary">{right === 1 ? 'The first word is' : `The first ${right} are`} in the right place.</span>}
              </NoticeLine>
            </div>
          )}
          {children}
        </div>
      </div>
      <p aria-live="polite" className="sr-only"><span lang="zh-CN">{line.join('')}</span></p>
    </main>
  );
}
