// 汉字页的大标题和下面那句话（同网页 pages/character-learning.tsx）
import { hasCharacterNotes, isSingleCharacter } from '@/hooks/useLearningNavigation';
import type { WordCharacter } from '@/lib/types';
import { isRealWordForm } from '@/lib/wordForm';

interface Word { hanzi: string; characters: WordCharacter[] }

/** 大标题：单字词写 The character；叠字词（妈妈）只有一块画板，也写单数 */
export const characterTitle = (word: Word | null | undefined): string => {
  if (!word || !isRealWordForm(word.hanzi)) return 'Characters';
  if (isSingleCharacter(word)) return `The character ${word.hanzi}`;
  const [first] = word.characters;
  const oneRepeated = word.characters.some(hasCharacterNotes) && word.characters.every(item => item.character === first.character);
  return `${oneRepeated ? 'The character in' : 'Characters in'} ${word.hanzi}`;
};

/** 标题下面一句：学过的字收成一行（见 CharacterCards），说一句为什么，点开能看。第二句连着，一行放不下时整句换行 */
export const characterNote = (word: Word | null | undefined): string => {
  if (!word || word.characters.length === 0) return '';
  // 带讲解的（一、二级）不放这一句：页面上不只是看笔顺，两个字的词也正好一屏放得下
  if (!word.characters.some(hasCharacterNotes)) return 'Watch how each one is written.';
  const known = Array.from(new Set(word.characters.filter(item => item.known).map(item => item.character)));
  if (known.length === 0) return '';
  const names = known.map((name, i) => (i === 0 ? name : `${i === known.length - 1 ? ' and ' : ', '}${name}`)).join('');
  return `You already know ${names}. ${`Tap ${known.length > 1 ? 'one' : 'it'} to look again.`.replace(/ /g, '\u00a0')}`;
};
