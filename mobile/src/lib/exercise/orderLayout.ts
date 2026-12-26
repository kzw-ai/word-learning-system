// 连词成句的词块排在哪（网页由浏览器折行，再量位置做动画）。这里自己算：一块词块从头到尾是同一个，只换位置，
// 系统（reanimated 的 LinearTransition）就会让它滑过去；下面那几条横线也对得上
import { isTile, type Slot } from '@/lib/exercise/order';
import { latinWidth } from '@/lib/textWidth';

/** 句末、逗号的墨只在格子左边，右边空半个字：收回来这么多（按字号），词块里的字才居中 */
export const MARK_PULL = 0.42;
/** 词块里的词和它后面的标点 */
export const splitTile = (tile: string): [words: string, mark: string] => {
  const [, words, mark] = /^(.*?)([，。？！、；：]?)$/.exec(tile)!;
  return [words, mark];
};

export interface TileSizes {
  /** 汉字、拼音的字号（已经跟着系统字号变过） */
  font: number;
  small: number;
  /** 词块两边的留白、高 */
  pad: number;
  height: number;
  /** 上面一行里两块隔多宽、两行隔多高（横线照它画） */
  gap: number;
  rowGap: number;
  /** 下面那堆词块的 */
  bankGap: number;
  bankRowGap: number;
}

interface Screen {
  short: boolean;
  narrow: boolean;
  roomy: boolean;
}

const textWidth = (tile: string, pinyin: string, { font, small }: Pick<TileSizes, 'font' | 'small'>): number => {
  const [words, mark] = splitTile(tile);
  return Math.max((Array.from(words).length + (mark ? 1 - MARK_PULL : 0)) * font, latinWidth(pinyin) * small);
};

/** 一块多宽。拼音是按字宽估的，多留 1 */
export const tileWidth = (tile: string, pinyin: string, sizes: TileSizes): number => Math.ceil(textWidth(tile, pinyin, sizes) + sizes.pad * 2 + 1);

/**
 * 词块多大（同网页 OrderCard 的 --tile、--gap）。scale：系统字号的倍数。字、拼音、词块一起放大，
 * 最宽的一块比一行还宽时一起缩回来，不截断、不出界。pinyin：每块上面的拼音，不标的不给
 */
export const tileSizes = (tiles: string[], pinyin: string[] | undefined, room: number, { short, narrow, roomy }: Screen, scale: number): TileSizes => {
  const at = (by: number): TileSizes => ({
    font: (roomy ? 26 : narrow ? 21 : 23) * by,
    small: 15 * by,
    pad: narrow ? 10 : 11,
    height: Math.round((pinyin ? (roomy ? 66 : short ? 56 : 60) : roomy ? 56 : short ? 46 : 50) * by),
    gap: 8,
    rowGap: short ? 10 : 14,
    bankGap: 10,
    bankRowGap: short ? 10 : 14,
  });
  const sizes = at(scale);
  const widest = Math.max(...tiles.map((tile, i) => textWidth(tile, pinyin?.[i] ?? '', sizes)));
  const space = room - sizes.pad * 2 - 1;
  return widest > space ? at(scale * (space / widest)) : sizes;
};

export interface Spot {
  left: number;
  top: number;
}

/** 一块接一块往下排，放不下换行。center：每行居中 */
export const flow = (widths: number[], room: number, gap: number, lineHeight: number, center = false): { spots: Spot[]; rows: number } => {
  const rows: number[][] = [];
  let used = 0;
  widths.forEach((width, i) => {
    const row = rows[rows.length - 1];
    if (!row || used + gap + width > room) {
      rows.push([i]);
      used = width;
    } else {
      row.push(i);
      used += gap + width;
    }
  });
  const spots: Spot[] = [];
  rows.forEach((row, r) => {
    const whole = row.reduce((sum, i) => sum + widths[i], 0) + gap * (row.length - 1);
    let left = center ? Math.max(0, (room - whole) / 2) : 0;
    row.forEach(i => {
      spots[i] = { left, top: r * lineHeight };
      left += widths[i] + gap;
    });
  });
  return { spots, rows: rows.length };
};

export interface OrderPlan {
  widths: number[];
  /** 排好的那一行每一格在哪（和 placed 一一对应） */
  line: Spot[];
  /** 横线有几条：照整句排开要几行就先留几行，放词块时下面的不往下跳；排错的顺序偶尔多折一行，跟着多一条 */
  rows: number;
  /** 下面每一块自己的位置（和 tiles 一一对应），拿走了位置还留着 */
  bank: Spot[];
  bankRows: number;
}

/**
 * 整张卡片的排法。right：整句按对的顺序的词块和拼音（用来留几行）；pinyin 要把考的那块也算上：
 * 它的拼音答完才写，宽度先留好，揭晓时词块不挪
 */
export const orderPlan = ({ right, rightPinyin, tiles, pinyin, placed, lineRoom, bankRoom, sizes }: {
  right: string[];
  rightPinyin: string[] | undefined;
  tiles: string[];
  pinyin: string[] | undefined;
  placed: Slot[];
  lineRoom: number;
  bankRoom: number;
  sizes: TileSizes;
}): OrderPlan => {
  const widthsOf = (list: string[], above: string[] | undefined) => list.map((tile, i) => tileWidth(tile, above?.[i] ?? '', sizes));
  const widths = widthsOf(tiles, pinyin);
  const lineHeight = sizes.height + sizes.rowGap;
  const line = flow(placed.map(slot => widths[isTile(slot) ? slot : slot.gap]), lineRoom, sizes.gap, lineHeight);
  const whole = flow(widthsOf(right, rightPinyin), lineRoom, sizes.gap, lineHeight);
  const bank = flow(widths, bankRoom, sizes.bankGap, sizes.height + sizes.bankRowGap, true);
  return { widths, line: line.spots, rows: Math.max(1, line.rows, whole.rows), bank: bank.spots, bankRows: bank.rows };
};

/** 几行词块一共多高 */
export const rowsHeight = (rows: number, height: number, gap: number): number => rows * height + Math.max(0, rows - 1) * gap;
