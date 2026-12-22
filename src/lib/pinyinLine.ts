const PUNCTUATION: Record<string, string> = { '，': ',', '、': ',', '。': '.', '！': '!', '？': '?', '；': ';', '：': ':' };

/**
 * 例句拼音行的显示。素材是「汉字/拼音」一词一段，标点单独一段（「对/duì  ， 我/wǒ」「22/èrshí'èr 个/gè」）：
 * 汉字上一行已经有了，只留斜杠后面的拼音，词之间的空格保留分词。拼音按西文排版：中文标点换成西文标点，
 * 贴住前一个音节；引号、书名号贴住里面的词（同 App）
 */
export const pinyinLine = (raw: string): string =>
  raw
    .split(/\s+/)
    .map(token => (token.includes('/') ? token.slice(token.indexOf('/') + 1) : token))
    .join(' ')
    .replace(/\s*([，、。！？；：])\s*/g, (_, mark: string) => `${PUNCTUATION[mark]} `)
    .replace(/\s+([”’》）])/g, '$1')
    .replace(/([“‘《（])\s+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
