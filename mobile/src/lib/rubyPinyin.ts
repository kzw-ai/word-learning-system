// 源文件：src/lib/rubyPinyin.ts（网页版）的移植，改动两边要一起改
/** 例句的一个词和它的拼音。标点跟着词走：前引号、书名号归后一个词，其余归前一个词 */
export interface RubyWord {
  zh: string;
  pinyin: string;
  /** 和前一个词排在同一行（辨析小测的空位和它前后的词）；中间隔着标点时不算 */
  joined?: boolean;
  /** 正在学的词（markTarget 标上的） */
  target?: boolean;
  /** 先不显示、只占住宽度的拼音（写字题答题前）：揭晓时句子不会变宽、换行 */
  reserved?: string;
}

const HAN = /[㐀-鿿]/;
/** 数字、字母：「71%」「8:30」「T恤」里不是汉字、但要读出来的字符 */
const SPOKEN = /[㐀-鿿0-9A-Za-z０-９]/;
const RUN = /^[0-9A-Za-z０-９]+(?:[.:][0-9]+)*[%％℃]?/;
const OPENING = /[“‘《〈「『（([【]/;
const FULL_STOPS = /[。！？.!?][”’]?$/;
/** 拼音行里单独成段的标点。半角的「.」「:」不算：可能在数字里（20.5、8:30） */
const LINE_MARKS = /[，、。！？；：“”‘’《》〈〉「」『』（）()【】…—,!?;"]/g;

/** 去掉声调、换成小写，长度不变（ü 留着两点） */
const plain = (text: string): string =>
  Array.from(text.toLowerCase(), letter => letter.normalize('NFD').replace(/[\u0300\u0301\u0304\u030c]/g, '').normalize('NFC')).join('');

/**
 * 一个词的拼音里有几个音节，哪几个后面带着儿化的 r（yíhuìr 是 [false, true]）。拼不成音节的返回 null。
 * 元音后面的 n、ng 后面又跟着元音时归下一个音节（gāngà 是 gān-gà），同正词法隔音符号的规则
 */
const syllables = (word: string): boolean[] | null => {
  const flags: boolean[] = [];
  for (const piece of plain(word).split(/['’\-·]/).filter(Boolean)) {
    const pattern = /((?:[zcs]h|[bpmfdtnlgkhjqxrzcsyw])?)([aeiouüê]+)((?:ng|n)(?![aeiouüê]))?(r(?![aeiouüê]))?/y;
    let at = 0;
    while (at < piece.length) {
      pattern.lastIndex = at;
      const match = pattern.exec(piece);
      if (!match) return null;
      // 「二」「儿」「而」自己就读 er，不是儿化
      flags.push(Boolean(match[4]) && !(match[1] === '' && match[2] === 'e'));
      at = pattern.lastIndex;
    }
  }
  return flags.length > 0 ? flags : null;
};

/** 「汉字/拼音」一词一段的写法。单独一段、没有斜杠的字母数字照样是一个词，没有拼音 */
const taggedWords = (line: string): RubyWord[] =>
  line.replace(LINE_MARKS, ' ').split(/\s+/).filter(token => SPOKEN.test(token)).map(token => {
    const slash = token.indexOf('/');
    return slash < 0 ? { zh: token, pinyin: '' } : { zh: token.slice(0, slash), pinyin: token.slice(slash + 1) };
  });

/** 整行只有拼音、按词空格分开的写法：按音节数从句子里数出每个词的汉字，一串数字或字母对一个词 */
const countedWords = (text: string, line: string): RubyWord[] | null => {
  const words: RubyWord[] = [];
  let at = 0;
  const skipMarks = () => { while (at < text.length && !SPOKEN.test(text[at])) at += 1; };
  for (const pinyin of line.replace(LINE_MARKS, ' ').replace(/[.:](?=\s|$)/g, ' ').split(/\s+/).filter(Boolean)) {
    skipMarks();
    const from = at;
    const run = RUN.exec(text.slice(at));
    if (run) {
      at += run[0].length;
    } else {
      const parts = syllables(pinyin);
      if (!parts) return null;
      for (const rolled of parts) {
        if (!HAN.test(text[at] ?? '')) return null;
        at += 1;
        if (rolled && text[at] === '儿') at += 1;
      }
    }
    words.push({ zh: text.slice(from, at), pinyin });
  }
  return words;
};

/**
 * 例句原文和它的拼音行对齐成一个词一格，拼音好标在词的正上方。拼音行两种写法都认：
 * 「汉字/拼音」一词一段（见 pinyinLine.ts），或者整行只有拼音、按词空格分开。「一」「不」的变调、轻声、儿化照素材写的显示。
 * 有一处对不上就返回 null，页面改成「中文一段、拼音一行」：标错位置比不标更糟
 */
export const rubyPinyin = (sentence: string, line: string): RubyWord[] | null => {
  const text = sentence.replace(/\s+/g, '');
  const parsed = line.includes('/') ? taggedWords(line) : countedWords(text, line);
  if (!parsed || parsed.length === 0) return null;
  const words: RubyWord[] = [];
  let at = 0;
  let opening = '';
  let sentenceStart = true;
  /** 走过两个词之间的标点 */
  const takeMarks = () => {
    while (at < text.length && !SPOKEN.test(text[at])) {
      if (OPENING.test(text[at]) || words.length === 0) opening += text[at];
      else words[words.length - 1].zh += text[at];
      at += 1;
    }
  };
  for (const { zh, pinyin } of parsed) {
    takeMarks();
    if (!zh || !text.startsWith(zh, at)) return null;
    if (words.length > 0) sentenceStart = FULL_STOPS.test(words[words.length - 1].zh);
    // 每句开头大写，同 pinyinLine
    words.push({ zh: opening + zh, pinyin: sentenceStart ? pinyin.charAt(0).toUpperCase() + pinyin.slice(1) : pinyin });
    opening = '';
    at += zh.length;
  }
  takeMarks();
  return at === text.length && !opening ? words : null;
};

/** 把词和前后的标点拆开：拼音只对着词居中，蓝圈也只圈词 */
export const splitMarks = (zh: string): [before: string, core: string, after: string] => {
  const chars = Array.from(zh);
  const from = chars.findIndex(char => SPOKEN.test(char));
  if (from < 0) return ['', zh, ''];
  let to = chars.length;
  while (!SPOKEN.test(chars[to - 1]) && !/[%％℃]/.test(chars[to - 1])) to -= 1;
  return [chars.slice(0, from).join(''), chars.slice(from, to).join(''), chars.slice(to).join('')];
};

/** 读轻声、不能放在一行开头的字。「过 guò」「得 děi」「着 zháo」「上 shàng」是动词，照常可以换行。上、里：「在桌子上」「在房间里」 */
const PARTICLES: Record<string, string> = { 的: 'de', 地: 'de', 得: 'de', 了: 'le', 着: 'zhe', 过: 'guo', 吗: 'ma', 呢: 'ne', 吧: 'ba', 啊: 'a', 呀: 'ya', 嘛: 'ma', 上: 'shang', 里: 'li' };

/**
 * 哪几个词要排在同一行：「的、了、吗」跟着前一个词，不单独掉到下一行开头。
 * 中间隔着标点的不算；room 说这几个词连着放不放得下，放不下就照常换行。写明 joined 的也跟着前一个词，放不放得下由写的人算好
 */
export const keepParticles = (words: RubyWord[], room: (run: RubyWord[]) => boolean = () => true): RubyWord[][] => {
  const runs: RubyWord[][] = [];
  for (const word of words) {
    const [before, core] = splitMarks(word.zh);
    const last = runs[runs.length - 1];
    const follows = word.joined || (PARTICLES[core] === word.pinyin.toLowerCase() && last && room([...last, word]));
    if (follows && last && !before && !splitMarks(last[last.length - 1].zh)[2]) last.push(word);
    else runs.push([word]);
  }
  return runs;
};

/**
 * 标出正在学的词。先找正好是一个词或几个词的（「更 好」并成一格，「看看爷爷奶奶」里的「爷爷」不算）；
 * 都没有时，它在别的词里（学「篇」，句子里是「一篇 yìpiān」）：按它自己的拼音拆成两格，只圈它
 */
export const markTarget = (words: RubyWord[], target: string, targetPinyin: string): RubyWord[] => {
  const parts = words.map(word => splitMarks(word.zh));
  const marked: RubyWord[] = [];
  let found = false;
  for (let i = 0; i < words.length; i += 1) {
    let end = i;
    let run = parts[i][1];
    // 只并中间没有标点的
    while (run.length < target.length && end + 1 < words.length && !parts[end][2] && !parts[end + 1][0]) {
      end += 1;
      run += parts[end][1];
    }
    if (target && run === target) {
      found = true;
      marked.push({ zh: parts[i][0] + run + parts[end][2], pinyin: words.slice(i, end + 1).map(word => word.pinyin).join(' '), target: true });
      i = end;
    } else {
      marked.push(words[i]);
    }
  }
  if (found || !target) return marked;
  return words.flatMap((word, i) => {
    const [before, core, after] = parts[i];
    if (!core.includes(target)) return [word];
    const whole = plain(word.pinyin);
    const own = plain(targetPinyin);
    if (own && core.startsWith(target) && whole.startsWith(own)) {
      return [
        { zh: before + target, pinyin: word.pinyin.slice(0, own.length), target: true },
        { zh: core.slice(target.length) + after, pinyin: word.pinyin.slice(own.length).replace(/^['’]/, '') },
      ];
    }
    if (own && core.endsWith(target) && whole.endsWith(own)) {
      return [
        { zh: before + core.slice(0, -target.length), pinyin: word.pinyin.slice(0, -own.length).replace(/['’]$/, '') },
        { zh: target + after, pinyin: word.pinyin.slice(-own.length), target: true },
      ];
    }
    // 夹在中间，或者读音和词条写的不一样：整格圈出来
    return [{ ...word, target: true }];
  });
};
