import React from 'react';
import { InfoLine } from '@/components/app/icons';
import type { RoundNote } from '@/src/lib/reviewRound';

/** 这一轮刚去掉了几个词，说清楚为什么：不然正在做的题忽然换掉、题数忽然变少，会以为出了错。作答没存上、要重做的也说一声 */
export const noteText = ({ kind, words }: RoundNote): string => {
  const count = `${words} ${words === 1 ? 'word' : 'words'}`;
  if (kind === 'updated') return `We updated ${count}, so some answers weren’t saved. ${words === 1 ? 'It’ll' : 'They’ll'} come up again.`;
  return kind === 'elsewhere' ? `You already finished ${count} on another device, so you can skip ${words === 1 ? 'it' : 'them'} here.`
    : `It’s a new day, so ${count} will start over.`;
};

export default function RoundNoteLine({ note, className = '' }: { note: RoundNote; className?: string }) {
  return <InfoLine role="status" className={className}>{noteText(note)}</InfoLine>;
}
