import React, { useRef, type RefObject } from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import { Key, KeyHint } from '@/components/app/KeyHint';
import NavBar, { NavButton } from '@/components/app/NavBar';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { NoticeLine } from '@/components/app/icons';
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
  errorText: string;
  onRetry: () => void;
  children?: React.ReactNode;
}

/** 字、词、搭配、例句四页共用的外壳（同 App 的 LearningScreen）：顶栏、步骤条、内容、底部的 Continue */
export default function LearningScreen({
  title, word, wordInNav = true, audio, module, entry, skipCharacter = false, skipCollocation = false, exitLabel, onExit, onStepSelect,
  onContinue, status, loadingText, errorText, onRetry, children,
}: LearningScreenProps) {
  const continueButton = useRef<HTMLButtonElement>(null);
  const navAudio = useRef<HTMLSpanElement>(null);
  const slideIn = useSlideIn();
  const ready = status === 'ready' && Boolean(word);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: continueButton, audio: audio ?? navAudio });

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
            ) : <span className="sr-only">{title}</span>}
            left={
              <NavButton direction="back" onClick={onExit} aria-label={exitLabel === 'Review' ? 'Back to review list' : 'Back to home'}>
                {exitLabel}
              </NavButton>
            }
            right={ready && word && wordInNav && (
              <span ref={navAudio} className="inline-flex">
                <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" />
              </span>
            )}
          />
          <div className="px-5 pt-1 desk:pt-3 laptop:pt-1">
            <StepProgress current={module} entry={entry} skipCharacter={skipCharacter} skipCollocation={skipCollocation} ready={ready} onSelect={onStepSelect} />
          </div>
        </>
      }
      footer={
        // 内容没到时电脑上先不放按钮：按钮跟在内容后面，内容一到会往下跳
        <div className={ready ? undefined : 'desk:hidden'}>
          {/* 单词没到或没取到时不提示：这时翻不了页，提示又只出现一次 */}
          {ready && <SwipeHint />}
          <PrimaryButton ref={continueButton} disabled={!ready} onClick={onContinue}>Continue</PrimaryButton>
          <KeyHint><Key>Enter</Key> to continue, <Key>Space</Key> to listen, <Key>←</Key> <Key>→</Key> to change step</KeyHint>
        </div>
      }
    >
      {status === 'loading' ? (
        <p className="mt-6 text-center text-[15px] desk:text-[17px] text-ios-secondary" role="status">{loadingText}</p>
      ) : !ready ? (
        <div className="mt-6 flex flex-col items-center gap-4">
          <NoticeLine role="alert" className="w-full max-w-xs">{errorText}</NoticeLine>
          <SecondaryButton className="max-w-xs" onClick={onRetry}>Try again</SecondaryButton>
        </div>
      ) : (
        <main className={`flex flex-col gap-4 desk:gap-6 laptop:gap-4 ${slideIn}`}>{children}</main>
      )}
    </Screen>
  );
}
