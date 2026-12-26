import React from 'react';
import type { WordData } from '@/hooks/useWordData';
import { hasCharacterNotes } from '@/src/hooks/useLearningNavigation';

const Py = ({ children }: { children: string }) => <span className="font-semibold tracking-normal whitespace-nowrap text-ios-label">{children}</span>;

/**
 * 词页释义下面的一行小字：零基础的人只看释义会糊涂的地方，说一句。只给一、二级的词；要加别的词，在这里加一条。
 * 变调：「一」的词页上 yī、yíxià、yìxiē 三种声调挨在一起，不说的话像印错了，或者以为要背三个读音
 */
const NOTES: Record<string, React.ReactNode> = {
  一: <>On its own and in dates it’s <Py>yī</Py>. When the next word has a falling tone (<Py>à</Py>), it’s said <Py>yí</Py>: <Py>yí gè</Py>. With any other tone, <Py>yì</Py>: <Py>yì tiān</Py>. The meaning stays the same.</>,
  不: <>When the next word has a falling tone (<Py>à</Py>), it’s said <Py>bú</Py>: <Py>bú qù</Py>, not <Py>bù qù</Py>. The meaning stays the same.</>,
};

const MEASURE_WORD = <>A measure word goes between a number and a noun, like “cups” in “two cups of tea”. Chinese uses one for almost everything you count.</>;

export default function WordNote({ word }: { word: WordData }) {
  if (!word.characters?.some(hasCharacterNotes)) return null;
  const note = NOTES[word.hanzi] ?? (word.definition.includes('measure word') ? MEASURE_WORD : null);
  return note && <p data-word-note="" className="text-note text-tidy text-ios-secondary">{note}</p>;
}
