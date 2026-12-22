/**
 * 释义的显示。素材里有两种词典记号学习者看不懂：
 * - 量词：「sofa (CL:條|条,張|张)」「key (for a lock); CL: 把」，整个去掉；
 * - 繁简并列：「similar to 於|于[yu2]」，只留简体；
 * - 反义词：「first-rate(opp. 最坏 )」，去掉。
 * 括号统一成半角、里面不留空格、和前后的单词隔开（「toilet(room)」「（ of weather ） warm」）。
 * 去掉以后，剩下的「|」才是词性之间的分隔（「n. science | adj. scientific」）
 */
export const tidyDefinition = (raw: string | null | undefined): string =>
  (raw ?? '')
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

/** 写成一行：词性之间用分号 */
export const definitionLine = (raw: string | null | undefined): string => definitionParts(raw).join('; ');
