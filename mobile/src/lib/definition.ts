/** 素材里的英文用直引号、直撇号（one's own、"打"），界面上的都是弯的：显示时统一 */
export const curly = (text: string): string =>
  text
    .replace(/(^|[\s([\u2014/])'/g, '$1‘')
    .replace(/'/g, '’')
    .replace(/(^|[\s([\u2014/])"/g, '$1“')
    .replace(/"/g, '”')
    // 词尾（-ly、-est）前面的连字符换成不断行的，不然窄屏上会断成「-」和「ly」；短的词（yes-or-no）里的也一样
    .replace(/(^|[\s([\u2014/])-(?=[a-z])/gi, '$1\u2011')
    .replace(/[a-z]+(?:-[a-z]+)+/gi, word => (word.length <= 12 ? word.replace(/-/g, '\u2011') : word));

/** 字的讲解里「as in 昨 zuó」：字和它的拼音不拆到两行 */
export const keepReading = (text: string) => text.replace(/([\u3400-\u9fff]) (?=[a-z]*[\u00e0-\u01dc])/g, '$1\u00a0');

/**
 * 释义的显示。素材里有两种词典记号学习者看不懂：
 * - 量词：「sofa (CL:條|条,張|张)」「key (for a lock); CL: 把」，整个去掉；
 * - 繁简并列：「similar to 於|于[yu2]」，只留简体；
 * - 反义词：「first-rate(opp. 最坏 )」，去掉。
 * 括号统一成半角、里面不留空格、和前后的单词隔开（「toilet(room)」「（ of weather ） warm」）。
 * 去掉以后，剩下的「|」才是词性之间的分隔（「n. science | adj. scientific」）
 */
export const tidyDefinition = (raw: string | null | undefined): string =>
  curly(raw ?? '')
    .replace(/\s*（\s*/g, ' (')
    .replace(/\s*）(?=[\s;,.:]|$)/g, ')')
    .replace(/\s*）/g, ') ')
    // 先合并繁简：「; CL:條|条」先去量词的话，会剩下「|条」
    .replace(/[\u4e00-\u9fff]+\|([\u4e00-\u9fff]+)(\[[^\]]*\])?/g, '$1')
    .replace(/\s*\(CL:[^)]*\)|\s*[;,]\s*CL:[^|;)]*/g, '')
    .replace(/\s*\(opp\.[^)]*\)/g, '')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    // friend(s) 这类词尾不拆开
    .replace(/([a-z])\((?!e?s\))/gi, '$1 (')
    .replace(/\)([a-z])/gi, ') $1')
    .replace(/ {2,}/g, ' ')
    .trim();

/** 按词性拆开 */
export const definitionParts = (raw: string | null | undefined): string[] =>
  tidyDefinition(raw).split('|').map(part => part.trim()).filter(Boolean);

/**
 * 一条意思（分号之间）折行时不拆开：「…; to / need to」断在 to 后面，读起来像两条。18 个字母以内的整条连着，
 * 只在分号后面折行；长的照常折（再长的粘住，大字号、窄屏上一行放不下，会从单词中间断开）
 */
export const keepMeanings = (text: string): string =>
  text.split('; ').map(meaning => (meaning.length <= 18 ? meaning.replace(/ /g, '\u00a0') : meaning)).join('; ');

/**
 * 放在窄栏里（旁边有方格、照片）：只有十二个字母以内的意思整条不拆开（keepMeanings 粘的是十八个以内，汉字算两个字母宽），
 * 再长的一行放不下，会从单词或括号中间断开
 */
export const loosen = (text: string): string =>
  text.split('; ').map(meaning => (meaning.replace(/[\u3400-\u9fff]/g, 'xx').length > 12 ? meaning.replace(/\u00a0/g, ' ') : meaning)).join('; ');

/** 按「; 」拆成一条一条的意思，分号在括号里的不拆。接回去（「; 」连着）和原来一样 */
export const splitMeanings = (text: string): string[] => {
  const meanings: string[] = [];
  let open = '';
  text.split('; ').forEach(piece => {
    const whole = open ? `${open}; ${piece}` : piece;
    const closed = whole.split('(').length <= whole.split(')').length;
    if (closed) meanings.push(whole);
    open = closed ? '' : whole;
  });
  return open ? [...meanings, open] : meanings;
};

/**
 * 一条意思里括号里的补充拆出来：单数下标的是括号（连同前面的空格），去掉它们剩下的还是通顺的
 * （「classifier for things with mouths」「 (people, wells, etc.)」）。整条都在括号里的、括号套括号的不拆
 */
export const splitAsides = (meaning: string): string[] => {
  const parts = meaning.split(/(^\([^()]*\)\s*|\s*\([^()]*\))/);
  const rest = parts.filter((_, i) => i % 2 === 0).join('');
  return /[()]/.test(rest) || !rest.trim() ? [meaning] : parts;
};

/** 释义最后的一句补充（「please (to ask politely)」）。很短的不算：to wait (for) 是一口气读的 */
const LAST_ASIDE = /^([^()]*(?:\([^()]*\)[^()]*)*) (\([^()]{11,}\))$/;

/** 用大字写的释义（一、二级）：最后那句补充拆出来，另起一行、小一号，大字不断在括号中间。没有补充的 aside 是空 */
export const splitLastAside = (text: string): { main: string; aside: string | null } => {
  const [, main, aside] = LAST_ASIDE.exec(text.replace(/\u00a0/g, ' ')) ?? [];
  return main ? { main: keepMeanings(main), aside } : { main: text, aside: null };
};

/** 词性写全称：「aux.」「m.」「part.」这些缩写，英文不是母语的学习者多半不认识 */
const POS_NAMES: Record<string, string> = {
  n: 'noun', v: 'verb', adj: 'adjective', adv: 'adverb', m: 'measure word', conj: 'conjunction', prep: 'preposition',
  pron: 'pronoun', part: 'particle', num: 'number', aux: 'modal verb', det: 'determiner', postp: 'postposition', int: 'interjection', interj: 'interjection',
  pref: 'prefix', suf: 'suffix', suffix: 'suffix', onom: 'sound word'
};
const posName = (abbreviations: string): string =>
  abbreviations.split(/\s*[/;]\s*/).map(pos => POS_NAMES[pos.replace('.', '')] ?? pos).join(' / ');

const POS = /^([a-z]{1,6}\.(?:\s*[/;]\s*[a-z]{1,6}\.)*)\s+([\s\S]+)$/;

// 一、二级的释义里直接写全称的（「modal verb can」）。量词分两种：自己有意思的后面是冒号（「measure word: years old」），拆开；
// 「measure word for people」说的是数什么，是整句话，不拆
const POS_IN_FULL = /^(modal verb|phrase|suffix|prefix|measure word(?=:)):?\s+([\s\S]+)$/;

/** 每一段拆成词性（noun、modal verb，兼类的「verb / adjective」）和释义；没写词性的 pos 是空 */
export const definitionSenses = (raw: string | null | undefined): { pos: string | null; text: string }[] =>
  definitionParts(raw).map(part => {
    const match = POS.exec(part);
    if (match) return { pos: posName(match[1]), text: keepMeanings(match[2]) };
    const full = POS_IN_FULL.exec(part);
    return full ? { pos: full[1], text: keepMeanings(full[2]) } : { pos: null, text: keepMeanings(part) };
  });

/** 写成一行、不带词性：首页的词卡、小结这类只要认出是哪个词的地方 */
export const definitionPlain = (raw: string | null | undefined): string => definitionSenses(raw).map(sense => sense.text).join('; ');

/** 画板、列表里的释义只要认得出是哪个词：长的去掉括号里的说明，留开头几条完整的意思，不从半句话中间截断（全的在单词页） */
export const briefMeaning = (meaning: string): string => {
  if (meaning.length <= 60) return meaning;
  // 名词、动词两段里重复的意思（standard; …; standard）只留一次；「one(s)」这种连着写的括号不去掉
  const senses = Array.from(new Set(meaning.replace(/(^|\s+)\((?:[^()]|\([^()]*\))*\)/g, '').split('; ').map(sense => sense.trim()).filter(Boolean)));
  // 整条都写在括号里的：照原样
  if (senses.length === 0) return meaning;
  let brief = senses[0];
  for (const sense of senses.slice(1)) {
    // 第一条太短（up）时，下一条再长也带上，不然认不出
    if (brief.length > 12 && brief.length + sense.length > 58) break;
    brief += `; ${sense}`;
  }
  return brief;
};
