// 辨析页一、二级的排版里 App 自己算的几样：规则怎么分句、空位多宽、哪几个词和空位排一行、答完滚到哪里。句子是测试里编的
import { stemRuby } from '../contrastLayout';
import { answeredScroll, blankEms, joinStem, optionSize, ruleSentences, runWidth, type StemSize } from '../contrastView';
import { keepParticles, type RubyWord } from '../rubyPinyin';
import { textLimit } from '@/theme';

test('规则按句子分：不断在等号后面，问句和答案算一句，引号跟着前一句', () => {
  expect(ruleSentences('着 = still going on. 了 = done, or changed.')).toEqual(['着 = still going on.', '了 = done, or changed.']);
  expect(ruleSentences('Yes or no? Use 吗. “How about …?” Use 呢.')).toEqual(['Yes or no? Use 吗.', '“How about …?” Use 呢.']);
  expect(ruleSentences('哪 asks “which?”. 那 means “that.” Use 那.')).toEqual(['哪 asks “which?”.', '那 means “that.”', 'Use 那.']);
  expect(ruleSentences('还 = still, or one more thing')).toEqual(['还 = still, or one more thing']);
});

test('空位按两个词里宽的那个定：字宽的、拼音宽的都算，最少 2.4 个字', () => {
  const [ge, jian, zhuo] = [{ hanzi: '个', pinyin: 'gè' }, { hanzi: '有时候', pinyin: 'yǒu shíhou' }, { hanzi: '装', pinyin: 'zhuāng' }];
  expect(blankEms([ge, ge], 0.64)).toBeCloseTo(2.64);
  expect(blankEms([ge, jian], 0.64)).toBe(blankEms([jian, ge], 0.64));
  expect(blankEms([ge, jian], 0.64)).toBeGreaterThan(3.8);
  // 系统字号调大时拼音比汉字放大得多：空位跟着拼音走
  expect(blankEms([ge, zhuo], 1)).toBeGreaterThan(blankEms([ge, zhuo], 0.64));
});

const TEA = ['我没喝 ( ) 这个茶，好喝吗？', '过', '我/wǒ 没/méi 喝/hē 过/guo 这个/zhège 茶/chá ， 好喝/hǎohē 吗/ma ？'] as const;
const LIBRARY = ['出租车 ( ) 图书馆门口。', '在', '出租车/chūzūchē 在/zài 图书馆/túshūguǎn 门口/ménkǒu 。'] as const;
const sized = (scale: number, room: number): StemSize => {
  const [font, small] = [25 * scale, 16 * scale];
  return { font, small, room, blank: 2.64 };
};
/** 一行放得下的几个词连成一段（同 RubySentence） */
const runsOf = (words: RubyWord[], answer: string, size: StemSize) =>
  keepParticles(words, run => runWidth(run, answer, size) <= size.room).map(run => run.map(({ zh }) => zh).join('+'));
const joined = ([stem, answer, line]: readonly [string, string, string], size: StemSize) => {
  const words = joinStem(stemRuby(stem, answer, line, true)!.words, answer, size);
  const asked = words.map(word => (word.target ? { ...word, pinyin: '' } : word));
  return { shown: runsOf(words, answer, size), asked: runsOf(asked, answer, size), widest: Math.max(...keepParticles(words, () => false).map(run => runWidth(run, answer, size))) };
};

test('平常的字号：空位和前后的词排一行，和网页一样', () => {
  expect(joined(TEA, sized(1, 310)).shown).toEqual(['我', '没', '喝+过+这个', '茶，', '好喝+吗？']);
  expect(joined(LIBRARY, sized(1, 310)).shown).toEqual(['出租车+在+图书馆', '门口。']);
});

test('系统字号调大，一行放不下时先松开后面的，再松开前面的，不超出画板', () => {
  expect(joined(LIBRARY, sized(1.4, 310)).shown).toEqual(['出租车+在', '图书馆', '门口。']);
  expect(joined(LIBRARY, sized(1.7, 240)).shown).toEqual(['出租车', '在', '图书馆', '门口。']);
  for (const scale of [1, 1.2, 1.4, 1.7]) for (const room of [240, 280, 310]) for (const stem of [TEA, LIBRARY]) {
    expect(joined(stem, sized(scale, room)).widest).toBeLessThanOrEqual(room);
  }
});

test('「过 guo」填上以后本来就跟着前一个词：没填时分得一样，答完句子不动', () => {
  for (const scale of [1, 1.2, 1.4, 1.7]) for (const room of [240, 280, 310]) {
    const { shown, asked } = joined(TEA, sized(scale, room));
    expect(asked).toEqual(shown);
  }
  // 刚好放得下的时候（留的那一点余量不够）也一样：和 RubySentence 判断得一样
  const words = stemRuby(...TEA, true)!.words.map(word => ({ ...word, joined: false }));
  const tight = sized(1, 0);
  const room = runWidth(words.slice(2, 4), '过', tight) + 1;
  const list = joinStem(words, '过', { ...tight, room });
  expect(runsOf(list.map(word => (word.target ? { ...word, pinyin: '' } : word)), '过', { ...tight, room })).toEqual(runsOf(list, '过', { ...tight, room }));
  // stemRuby 没让它连着（前面的词宽）的时候也一样
  const size = sized(1, 310);
  const office = joinStem([{ zh: '办公室', pinyin: 'bàngōngshì' }, { zh: '过', pinyin: 'guo', target: true, joined: false }], '过', size);
  expect(office[1].joined).toBe(true);
});

test('系统字号调大：选项里的词放大到不碰勾叉为止；平常的字号不变', () => {
  for (const [width, plain, tight] of [[320, 26, 20], [360, 26, 23], [375, 26, 23], [390, 30, 26], [402, 30, 26]]) {
    const tile = (width - 52) / 2;
    expect([optionSize(plain, 1, tile, 1), optionSize(plain, 2, tile, 1), optionSize(tight, 3, tile, 1)]).toEqual([plain, plain, tight]);
    // 三、四级有四个字的选项
    expect(optionSize(tight, 4, tile, 1)).toBe(tight);
    for (const fontScale of [1.35, 2, 3.5]) for (const [base, chars, tick] of [[plain, 2, 24 * 1.3 + 10], [tight, 3, 20 * 1.3 + 6]]) {
      const size = optionSize(base, chars, tile, fontScale);
      const shown = size * Math.min(fontScale, textLimit(size));
      expect((tile - shown * chars) / 2).toBeGreaterThanOrEqual(tick);
      // 最窄的手机上两个字的放大不了，和平常差不多大
      expect(shown).toBeGreaterThanOrEqual(base - 1);
    }
  }
});

test('答完滚到哪里：都看得见的不动，被面板挡住的滚上来', () => {
  const question = { top: 500, bottom: 700 };
  const options = { top: 620, bottom: 692 };
  expect(answeredScroll({ question, options, y: 480, height: 300, margin: 16 })).toBeNull();
  expect(answeredScroll({ question, options, y: 380, height: 300, margin: 16 })).toBe(416);
  // 题目连同选项放不下：让出题干，露出选项
  expect(answeredScroll({ question, options, y: 480, height: 150, margin: 16 })).toBe(558);
  // 选项自己也放不下（横屏）：露出上半截，勾叉在上面
  expect(answeredScroll({ question, options, y: 480, height: 60, margin: 16 })).toBe(608);
  // 选项滚到上面去了一半：滚回来
  expect(answeredScroll({ question, options, y: 640, height: 300, margin: 16 })).toBe(416);
  expect(answeredScroll({ question, options, y: 640, height: 150, margin: 16 })).toBe(558);
  expect(answeredScroll({ question: { top: 0, bottom: 200 }, options: { top: 4, bottom: 76 }, y: 40, height: 100, margin: 16 })).toBe(0);
});
