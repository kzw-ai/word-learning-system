import type { StyleProp, ViewStyle } from 'react-native';
import { InfoLine } from '@/components/NoticeLine';
import type { RoundNote } from '@/lib/reviewRound';

/** 这一轮刚去掉了几个词，说清楚为什么：不然正在做的题忽然换掉、题数忽然变少，会以为出了错 */
export const noteText = ({ kind, words }: RoundNote): string => {
  const count = `${words} ${words === 1 ? 'word' : 'words'}`;
  return kind === 'elsewhere' ? `You already finished ${count} on another device, so you can skip ${words === 1 ? 'it' : 'them'} here.`
    : `It’s a new day, so ${count} will start over.`;
};

export default function RoundNoteLine({ note, style }: { note: RoundNote; style?: StyleProp<ViewStyle> }) {
  return <InfoLine style={style}>{noteText(note)}</InfoLine>;
}
