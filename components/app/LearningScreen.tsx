import React, { useRef, type RefObject } from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import { Key, KeyHint } from '@/components/app/KeyHint';
import NavBar, { NavButton } from '@/components/app/NavBar';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { LoadError, Loading } from '@/components/app/LoadState';
import StepProgress from '@/components/learning/StepProgress';
import SwipeHint from '@/components/learning/SwipeHint';
import type { WordData } from '@/hooks/useWordData';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useSlideIn } from '@/src/hooks/useSwipeNavigation';

interface LearningScreenProps {
  /** 这一步的名字：给读屏用 */
  title: string;
  /** 正在学的词。没取到时是空 */
  word: WordData | null | undefined;
  /** 顶栏中间放这个词、右边放它的发音；词页下面就是大字词头，不放 */
  wordInNav?: boolean;
  /** 词页：大字词头的发音按钮外面那层，电脑上按空格听它；别的页听顶栏的 */
  audio?: RefObject<HTMLElement | null>;
  module: string;
  entry?: string | null;
  skipCharacter?: boolean;
  skipCollocation?: boolean;
  /** 复习中离开回复习列表，平时回首页（见 useLearningNavigation 的 exit） */
  exitLabel: string;
  onExit: () => void;
  onStepSelect: (key: string) => void;
  onContinue: () => void;
  status: 'loading' | 'error' | 'ready';
  loadingText: string;
  /** 没取到时说没取到什么，如「Couldn’t load the word」 */
  errorTitle: string;
  /** 数据还没到时顶栏先显示的词（学习位置里记着） */
  pendingWord?: string | null;
  onRetry: () => void;
  children?: React.ReactNode;
}

/** 字、词、搭配、例句四页共用的外壳（同 App 的 LearningScreen）：顶栏、步骤条、内容、底部的 Continue */
export default function LearningScreen({
  title, word, wordInNav = true, audio, module, entry, skipCharacter = false, skipCollocation = false, exitLabel, onExit, onStepSelect,
  onContinue, status, loadingText, errorTitle, pendingWord, onRetry, children,
}: LearningScreenProps) {
  const continueButton = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const navAudio = useRef<HTMLSpanElement>(null);
  const slideIn = useSlideIn();
  const ready = status === 'ready' && Boolean(word);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: status === 'error' ? retryButton : continueButton, audio: audio ?? navAudio });

  return (
    <Screen
      nav={
        <>
          <NavBar
            title={ready && word && wordInNav ? (
              <>
                <span className="sr-only">{title}: </span>
                <span className="text-[19px] desk:text-[22px]" lang="zh-CN">{word.hanzi}</span>
                <span className="sr-only">, {word.pinyin}</span>
              </>
            ) : status === 'loading' && wordInNav && pendingWord ? (
              <>
                <span className="sr-only">{title}: </span>
                <span className="text-[19px] desk:text-[22px]" lang="zh-CN">{pendingWord}</span>
              </>
            ) : <span className="sr-only">{title}</span>}
            left={
              <NavButton direction="back" onClick={onExit} aria-label={exitLabel === 'Review' ? 'Back to review list' : 'Back to home'}>
                {exitLabel}
              </NavButton>
            }
            right={ready && word && wordInNav && (
              <span ref={navAudio} className="inline-flex">
                <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" label="Play the word" />
              </span>
            )}
          />
          <div className="px-5 pt-1 desk:pt-3 laptop:pt-1">
            <StepProgress current={module} entry={entry} skipCharacter={skipCharacter} skipCollocation={skipCollocation} ready={ready} onSelect={onStepSelect} />
          </div>
        </>
      }
      footer={
        <>
          {/* 单词没到或没取到时不提示：这时翻不了页，提示又只出现一次 */}
          {ready && <SwipeHint />}
          <PrimaryButton ref={continueButton} disabled={!ready} onClick={onContinue}>Continue</PrimaryButton>
          <KeyHint off={!ready}><Key>Enter</Key> to continue, <Key>Space</Key> to listen, <Key>←</Key> <Key>→</Key> to change step</KeyHint>
        </>
      }
    >
      {status === 'loading' ? (
        <Loading>{loadingText}</Loading>
      ) : !ready ? (
        <LoadError title={errorTitle} onRetry={onRetry} buttonRef={retryButton} />
      ) : (
        <main className={`flex flex-col gap-4 desk:gap-6 laptop:gap-4 ${slideIn}`}>{children}</main>
      )}
    </Screen>
  );
}
