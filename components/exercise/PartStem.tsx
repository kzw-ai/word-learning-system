import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { curly } from '@/src/lib/definition';
import { partCharacters } from '@/src/lib/exercise/kinds';
import { loadCharacterData, type CharacterData, type Point } from '@/src/lib/handwriting';
import type { GlyphBox, PartOption, PartPuzzle } from '@/src/lib/types';

/** 字的墨色、田字格虚线：同 WordTiles、笔顺动画 */
const INK = '#0e1433';
const GRID = '#d3daef';

/** 笔画坐标 1024 见方、纵轴朝上，画的时候翻过来 */
const UPRIGHT = 'translate(0 900) scale(1 -1)';
/** 田字格里的字四边留一点，和楷体字放在格子里差不多大 */
const INSET = 'translate(512 512) scale(0.9) translate(-512 -512)';
/** 一笔写多久、隔多久写下一笔（秒） */
const STROKE_S = 0.34;
const STEP_S = 0.3;

export type StrokeData = Record<string, CharacterData>;

/** 这几个字的笔画数据，都取到了才有；failed：有取不到的 */
const useCharacterData = (characters: string[]): { data: StrokeData | null; failed: boolean } => {
  const key = Array.from(new Set(characters)).join('');
  const [state, setState] = useState<{ key: string; data: StrokeData | null; failed: boolean }>({ key: '', data: null, failed: false });
  useEffect(() => {
    let cancelled = false;
    const all = Array.from(key);
    Promise.all(all.map(loadCharacterData)).then(
      list => { if (!cancelled) setState({ key, data: Object.fromEntries(all.map((char, i) => [char, list[i]])), failed: false }); },
      () => { if (!cancelled) setState({ key, data: null, failed: true }); });
    return () => { cancelled = true; };
  }, [key]);
  return state.key === key ? state : { data: null, failed: false };
};

/** 笔画最多等多久，从这道题出来算。loadCharacterData 自己要 20 秒才放弃，对着空格子等太久 */
const STROKES_WAIT_MS = 6000;
export type PartData = { data: StrokeData | null; failed: boolean };

/** 要画的几个字（空数组：不用画）的笔画。failed：取不到，或者等太久了 */
export const useStrokes = (characters: string[]): PartData => {
  const key = characters.join('');
  const { data, failed } = useCharacterData(Array.from(key));
  const waiting = key !== '' && !data && !failed;
  // 记是哪一题等太久了：换成另一道补部件时重新等
  const [late, setLate] = useState('');
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLate(key), STROKES_WAIT_MS);
    return () => {
      clearTimeout(timer);
      setLate('');
    };
  }, [waiting, key]);
  return { data: key ? data : null, failed: failed || (waiting && late === key) };
};
/** 补部件的题要画的几个字。没到之前看不见部件，不能让人选、让人交 */
export const usePartData = (puzzle: PartPuzzle | undefined): PartData => useStrokes(puzzle ? partCharacters(puzzle) : []);

const Strokes = ({ data, strokes, ...props }: { data: CharacterData; strokes: number[] } & React.SVGProps<SVGGElement>) => (
  <g {...props}>{strokes.map(i => <path key={i} d={data.strokes[i]} />)}</g>
);

let drawings = 0;

/** 一笔沿着中线写出来：粗线顺着中线走，只露出这一笔轮廓里面的部分；写完换成完整的轮廓，边角不缺 */
const Written = ({ data, strokes }: { data: CharacterData; strokes: number[] }) => {
  // 裁剪用的编号，全页不能重
  const [id] = useState(() => `written-${drawings += 1}`);
  const line = (points: Point[]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  return (
    <g>
      {strokes.map((index, i) => {
        const delay = 0.12 + i * STEP_S;
        return (
          <g key={index}>
            <clipPath id={`${id}-${i}`}><path d={data.strokes[index]} /></clipPath>
            <path
              d={line(data.medians[index])} clipPath={`url(#${id}-${i})`} pathLength={1} className="stroke-write"
              fill="none" stroke={INK} strokeWidth="140" strokeLinecap="round" strokeLinejoin="round" style={{ animationDuration: `${STROKE_S}s`, animationDelay: `${delay}s` }}
            />
            <path d={data.strokes[index]} fill={INK} className="stroke-done" style={{ animationDelay: `${delay + STROKE_S}s` }} />
          </g>
        );
      })}
    </g>
  );
};

/** 把一个部件放进缺口：等比缩放到放得下，居中。它照的那个字里位置、大小本来就挑得像，差得不多 */
const intoBox = (from: GlyphBox, to: GlyphBox): string => {
  const [width, height] = [from[2] - from[0], from[3] - from[1]];
  const scale = Math.min((to[2] - to[0]) / width, (to[3] - to[1]) / height, 1.15);
  const middle = (box: GlyphBox) => [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const [x, y] = middle(to);
  const [fromX, fromY] = middle(from);
  return `translate(${x} ${y}) scale(${scale}) translate(${-fromX} ${-fromY})`;
};

type SlotTone = 'empty' | 'picked' | 'right';

const SLOT: Record<SlotTone, React.SVGProps<SVGRectElement>> = {
  // 同填字题的空位：蓝的虚线框，浅蓝底
  empty: { className: 'fill-ios-tint-bg stroke-ios-tint', strokeWidth: 12, strokeDasharray: '34 26' },
  picked: { className: 'fill-ios-tint-bg stroke-ios-tint', strokeWidth: 14 },
  right: { className: 'fill-ios-green-bg stroke-ios-green', strokeWidth: 14 },
};

/** 缺口的框比那几笔大一圈，不出田字格 */
const slotRect = ([left, bottom, right, top]: GlyphBox) => {
  const pad = 26;
  const [x0, y0, x1, y1] = [Math.max(left - pad, -50), Math.max(bottom - pad, -150), Math.min(right + pad, 1074), Math.min(top + pad, 924)];
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0, rx: 64 };
};

/** 一格白色田字格，里面的东西由 children 画（笔画坐标） */
const Tile = ({ children }: { children?: React.ReactNode }) => (
  <svg viewBox="0 0 1024 1024" className="block w-full h-full bg-ios-surface forced-color-adjust-none" style={{ borderRadius: '14%' }}>
    <path d="M512 92V932M92 512H932" fill="none" stroke={GRID} strokeWidth="10" strokeDasharray="30 30" />
    <g transform={INSET}><g transform={UPRIGHT}>{children}</g></g>
  </svg>
);

/** 词里别的字：也用笔画画，和旁边那个一个样子；笔画没取到时用楷体字 */
const Whole = ({ character }: { character: string }) => {
  const { data } = useCharacterData([character]);
  return (
    <>
      <Tile>{data && <Strokes data={data[character]} strokes={data[character].strokes.map((_, i) => i)} fill={INK} />}</Tile>
      {!data && <span className="absolute inset-0 flex items-center justify-center font-hanzi leading-none text-ios-label" style={{ fontSize: 'calc(var(--cell) * 0.8)' }}>{character}</span>}
    </>
  );
};

// 一个字到四个字的词（不好意思）每格多大
const CELLS = [
  '',
  '[--cell:136px] short:[--cell:104px] narrow:short:[--cell:80px]',
  '[--cell:124px] short:[--cell:96px] narrow:[--cell:104px] narrow:short:[--cell:80px]',
  // 横过来的窄手机（568×320）：画板只有半个屏幕宽，两边留白、格子间隔去掉以后几个字平分
  '[--cell:88px] narrow:[--cell:74px] narrow:short:[--cell:64px] flat:[--cell:min(88px,calc((50vw-78px)/3))]',
  '[--cell:62px] narrow:[--cell:54px] flat:[--cell:min(62px,calc((50vw-86px)/4))]'
];

/**
 * 补部件的题干：整个词一字一格，缺的那一块留一个框。选中的部件先浅浅地放进去看看像不像；揭晓以后填的总是对的那块，
 * 答对时按笔顺写进去。下面是拼音和英文：考的是字形，读音和意思直接给。
 * 叠字词（爸爸）两个字缺同一块，一起补上：只缺一个的话，旁边那个就是答案
 */
export default function PartStem({ word, pinyin, meaning, puzzle, data, picked, revealed, animate, missed }: {
  word: string;
  pinyin: string;
  meaning: string;
  puzzle: PartPuzzle;
  /** 笔画数据（usePartData），没取到时格子里转圈 */
  data: StrokeData | null;
  picked?: PartOption;
  revealed: boolean;
  /** 刚答对：那几笔写出来，不是直接出现 */
  animate: boolean;
  /** 选错了几次：每错一次晃一下 */
  missed: number;
}) {
  const characters = Array.from(word);
  const target = data?.[puzzle.char];
  const rest = target?.strokes.map((_, i) => i).filter(i => !puzzle.strokes.includes(i)) ?? [];
  return (
    <div className="flex flex-col items-center text-center">
      <span role="status" className="sr-only">{!target && 'Loading the parts…'}</span>
      <span className="sr-only">One part of the character <span lang="zh-CN">{puzzle.char}</span> is missing{characters.length > 1 && <> in the word <span lang="zh-CN">{word}</span></>}.</span>
      <div key={missed} aria-hidden="true" lang="zh-CN" className={`flex justify-center gap-2 ${missed > 0 ? 'shake' : ''} ${CELLS[Math.min(characters.length, 4)]}`}>
        {characters.map((character, i) => (
          <span key={i} className="relative shrink-0 w-[var(--cell)] h-[var(--cell)]">
            {character === puzzle.char ? (
              <Tile>
                {target && <rect {...slotRect(puzzle.box)} {...SLOT[revealed ? 'right' : picked ? 'picked' : 'empty']} />}
                {target && <Strokes data={target} strokes={rest} fill={INK} />}
                {target && revealed && (animate ? <Written data={target} strokes={puzzle.strokes} /> : <Strokes data={target} strokes={puzzle.strokes} fill={INK} />)}
                {data && picked && !revealed && (
                  <g transform={intoBox(picked.box, puzzle.box)} opacity="0.45"><Strokes data={data[picked.char]} strokes={picked.strokes} fill={INK} /></g>
                )}
              </Tile>
            ) : <Whole character={character} />}
            {character === puzzle.char && !target && <Loader2 size={26} className="loading-late animate-spin absolute inset-0 m-auto text-ios-secondary" />}
          </span>
        ))}
      </div>
      <p className="mt-3 short:mt-2 text-headline leading-tight font-semibold tracking-normal text-ios-pinyin">{pinyin}</p>
      <p className="mt-0.5 text-body leading-snug text-tidy text-ios-label">{curly(meaning)}</p>
    </div>
  );
}

/**
 * 选项里的部件。side：四个部件里最长的一边，都照它定大小，笔画才一样粗，本来小的就小（口比讠矮）；
 * 不给就只有自己那么宽，夹在一行字里用
 */
export const PartGlyph = ({ option: { char, strokes, box: [left, bottom, right, top] }, data, side, className = '' }: { option: PartOption; data: StrokeData; side?: number; className?: string }) => (
  <svg
    viewBox={side ? `${(left + right) / 2 - side / 2} ${900 - (bottom + top) / 2 - side / 2} ${side} ${side}` : `${left} ${900 - top} ${right - left} ${top - bottom}`}
    className={`overflow-visible forced-color-adjust-none ${className}`} aria-hidden="true"
  >
    <g transform={UPRIGHT} fill="currentColor"><Strokes data={data[char]} strokes={strokes} /></g>
  </svg>
);
export const glyphSide = (options: PartOption[]): number => Math.max(...options.map(({ box: [left, bottom, right, top] }) => Math.max(right - left, top - bottom)));
