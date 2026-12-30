import React, { useRef } from 'react';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError, Loading } from '@/components/app/LoadState';
import NavBar, { NavIconButton, NavNote } from '@/components/app/NavBar';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import PracticeBar from '@/components/learning/PracticeBar';
import { CharacterBreakdown, CharacterCards, CollocationList, DefinitionBlock, ExampleList, WordHero } from '@/components/learning/WordBlocks';
import WordNotes from '@/components/learning/WordNotes';
import RoundNoteLine from '@/components/review/RoundNoteLine';
import type { UseWordDataValue, WordData } from '@/hooks/useWordData';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { hasNoCharacterPage, hasNoPhrases, isSingleCharacter } from '@/src/hooks/useLearningNavigation';
import type { MaterialModule, RoundView } from '@/src/lib/reviewRound';
import { notesFrom } from '@/src/lib/wordNotes';

/** 这个词没有那一页的（没有讲解的单字词没有字页，有的词没有搭配、例句），看别的页，同学习页的跳法 */
const pageOf = (word: WordData, module: MaterialModule): MaterialModule => {
  if (module === 'character' && hasNoCharacterPage(word)) return 'word';
  const next = module === 'collocation' && hasNoPhrases(word) ? 'sentence' : module;
  return next === 'sentence' && !word.examples?.length ? 'word' : next;
};

/** 上次答错的词，答题前先看对应的那一步学习材料：内容就是学习页那一块，没有步骤条 */
export default function ReviewMaterial({ view, data, exitLabel, onExit, onContinue }: {
  view: Extract<RoundView, { phase: 'material' }>;
  data: UseWordDataValue;
  exitLabel: string;
  onExit: () => void;
  onContinue: () => void;
}) {
  const audio = useRef<HTMLSpanElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary, audio });
  const { word } = data;
  const page = word && pageOf(word, view.module);
  const notes = notesFrom(word?.notes, view.word.notes);
  return (
    <Screen
      wide
      nav={(
        <NavBar
          left={<NavIconButton kind="close" label={exitLabel} onClick={onExit} />}
          center={<PracticeBar states={view.progress.states} label={`${view.progress.total} questions to go`} data-round-progress="" />}
          right={view.look.total > 1 ? <NavNote label={`Look again: ${view.look.at} of ${view.look.total}`}>Look again · {view.look.at}/{view.look.total}</NavNote> : <NavNote>Look again</NavNote>}
        />
      )}
      footer={(
        <>
          {/* 没取到也能往下：看不了材料不耽误答题。key：连着几个词都有材料时，连点的第二下不落到下一个上 */}
          <PrimaryButton key={view.key} ref={primary} disabled={data.loading && !word} onClick={onContinue}>Continue</PrimaryButton>
          <KeyHint off={!word}><Key>Enter</Key> continue, <Key>Space</Key> listen</KeyHint>
        </>
      )}
    >
      {!word ? (data.loading ? <Loading>Loading the word…</Loading> : <LoadError title="Couldn’t load the word" onRetry={data.refresh} />) : (
        // 词页横过来时这句放在右栏最上面，左栏的画板一屏放得下
        <main key={view.key} className={`flex-1 flex flex-col ${page === 'word' ? 'flat:grid flat:grid-cols-2 flat:grid-rows-[auto_1fr] flat:gap-x-4' : ''}`} data-review-material={page ?? ''}>
          <h1 className={`mb-3 flat:mb-2 text-lead short:text-body leading-snug font-semibold text-ios-secondary ${page === 'word' ? 'flat:col-start-2' : ''}`}>You missed this last time</h1>
          {view.note && <RoundNoteLine note={view.note} className={`mb-3 px-1 ${page === 'word' ? 'flat:col-start-2' : ''}`} />}
          {page === 'character' && <CharacterCards word={word} audio={audio} />}
          {page === 'word' && (
            <div className="flex-1 flex flex-col gap-5 short:gap-4 flat:contents">
              <div className="flat:col-start-1 flat:row-start-1 flat:row-span-2"><WordHero word={word} audio={audio} /></div>
              <div className="flex flex-col gap-5 short:gap-4 flat:col-start-2">
                <DefinitionBlock word={word} />
                <WordNotes notes={notes} />
                {!isSingleCharacter(word) && <CharacterBreakdown word={word} />}
              </div>
            </div>
          )}
          {page === 'collocation' && <CollocationList word={word} audio={audio} />}
          {page === 'sentence' && <ExampleList word={word} audio={audio} />}
          {(page === 'collocation' || page === 'sentence') && <WordNotes notes={notes} className="mt-5 short:mt-4" />}
        </main>
      )}
    </Screen>
  );
}
