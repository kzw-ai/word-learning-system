import React from 'react';
import type { WordData } from '@/hooks/useWordData';
import { hasCharacterNotes } from '@/src/hooks/useLearningNavigation';

const Py = ({ children }: { children: string }) => <span className="font-semibold tracking-normal whitespace-nowrap text-ios-label">{children}</span>;

/**
 * 词页释义下面的一行小字：零基础的人只看释义会糊涂的地方，说一句。只给一、二级的词；要加别的词，在这里加一条。
 * 变调：「一」的词页上 yī、yíxià、yìxiē 三种声调挨在一起，不说的话像印错了，或者以为要背三个读音。
 * 两个三声连着：拼音照规矩不改（nǐ hǎo），录音里第一个字却是往上的，照着标的读就不对
 */
const NOTES: Record<string, React.ReactNode> = {
  一: <>On its own and in dates it’s <Py>yī</Py>. When the next word has a falling tone (<Py>à</Py>), it’s said <Py>yí</Py>: <Py>yí gè</Py>. With any other tone, <Py>yì</Py>: <Py>yì tiān</Py>. The meaning stays the same.</>,
  不: <>When the next word has a falling tone (<Py>à</Py>), it’s said <Py>bú</Py>: <Py>bú qù</Py>, not <Py>bù qù</Py>. The meaning stays the same.</>,
};

/** 两个三声连着的词：念起来是什么样 */
const TWO_DIPS: Record<string, string> = {
  你好: 'ní hǎo', 可以: 'kéyǐ', 有点儿: 'yóudiǎnr', 水果: 'shuíguǒ', 哪里: 'nálǐ', 所以: 'suóyǐ', 手表: 'shóubiǎo', 洗手间: 'xíshǒujiān',
};
const twoDips = (word: WordData) => TWO_DIPS[word.hanzi] && (
  <>When two dipping tones (<Py>ǎ</Py>) come together, the first one rises (<Py>á</Py>). It’s written <Py>{word.pinyin}</Py> but said <Py>{TWO_DIPS[word.hanzi]}</Py>.</>
);

const MEASURE_WORD = <>A measure word goes between a number and a noun, like “cups” in “two cups of tea”. Chinese uses one for almost everything you count.</>;

export default function WordNote({ word }: { word: WordData }) {
  if (!word.characters?.some(hasCharacterNotes)) return null;
  const note = (NOTES[word.hanzi] ?? twoDips(word)) || (word.definition.includes('measure word') ? MEASURE_WORD : null);
  return note && <p data-word-note="" className="text-note text-tidy text-ios-secondary">{note}</p>;
}
