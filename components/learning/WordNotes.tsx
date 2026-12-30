import React from 'react';
import { Zh } from '@/components/app/PageTitle';
import { Phrases } from '@/components/ZhText';
import { curly } from '@/src/lib/definition';
import { TONES, type WordNotes as Notes } from '@/src/lib/wordNotes';

/** 句子里夹着的小标签：和旁边的字一行，不拆开 */
const Tag = ({ onSheet, children }: { onSheet: boolean; children: React.ReactNode }) => (
  <span className={`inline-block px-2 rounded-lg font-semibold whitespace-nowrap text-ios-label ${onSheet ? 'bg-ios-surface' : 'bg-ios-bg'}`}>{children}</span>
);

/**
 * 五级的词释义下面几句：多半用在书面还是口语、怎么用、和哪个学过的词差在哪（「vs 用」）。有哪样写哪样，一样都没有就不占地方。
 * onSheet：放在答完的结果面板里，字小一号，标签用白底
 */
export default function WordNotes({ notes, onSheet = false, className = '' }: { notes: Notes | null; onSheet?: boolean; className?: string }) {
  if (!notes) return null;
  const { tone, use, unlike } = notes;
  const tag = tone && <Tag onSheet={onSheet}><span className="sr-only">Mostly </span>{TONES[tone]}</Tag>;
  return (
    <div data-word-notes="" className={`flex flex-col text-tidy text-ios-label ${onSheet ? 'gap-1.5 text-note leading-snug' : 'gap-2.5 text-body'} ${className}`}>
      {tag && !(onSheet && use) && <p>{tag}</p>}
      {use && <p data-note="use">{onSheet && tag && <>{tag}{' '}</>}<Phrases text={curly(use)} /></p>}
      {unlike && <p data-note="unlike"><Tag onSheet={onSheet}>vs <Zh>{unlike.word}</Zh></Tag>{' '}<Phrases text={curly(unlike.text)} /></p>}
    </div>
  );
}
