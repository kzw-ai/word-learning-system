import React, { useRef, type RefObject } from 'react';
import { Key, KeyHint } from '@/components/app/KeyHint';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle } from '@/components/app/PageTitle';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { LoadError, Loading } from '@/components/app/LoadState';
import StepProgress, { SkippedStepsNote, stepName } from '@/components/learning/StepProgress';
import SwipeHint from '@/components/learning/SwipeHint';
import type { WordData } from '@/hooks/useWordData';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useSlideIn } from '@/src/hooks/useSwipeNavigation';

interface LearningScreenProps {
  /** 内容开头的大标题，里面带着正在学的词（「Phrases with 顺利」）。词页的主角就是大字，不写可见的标题 */
  title?: React.ReactNode;
  /** 标题下面一句灰字，可以没有 */
  sub?: React.ReactNode;
  /** 正在学的词。没取到时是空 */
  word: WordData | null | undefined;
  /** 电脑上按空格听的那个发音按钮外面那层：每页的主发音 */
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
  /** 主按钮上的字：例句页的下一步是练习，写 Start practice */
  continueLabel?: string;
  status: 'loading' | 'error' | 'ready';
  loadingText: string;
  /** 没取到时说没取到什么，如「Couldn’t load the word」 */
  errorTitle: string;
  onRetry: () => void;
  children?: React.ReactNode;
}

/** 字、词、搭配、例句四页共用的外壳（同 App 的 LearningScreen）：顶栏一行是退出和步骤条，下面大标题、内容，底部 Continue */
export default function LearningScreen({
  title, sub, word, audio, module, entry, skipCharacter = false, skipCollocation = false, exitLabel, onExit, onStepSelect,
  onContinue, continueLabel = 'Continue', status, loadingText, errorTitle, onRetry, children,
}: LearningScreenProps) {
  const continueButton = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const noAudio = useRef<HTMLElement>(null);
  const slideIn = useSlideIn();
  const ready = status === 'ready' && Boolean(word);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: status === 'error' ? retryButton : continueButton, audio: audio ?? noAudio });
  const steps = { current: module, entry, skipCharacter, skipCollocation, ready, onSelect: onStepSelect };

  return (
    <Screen
      wide
      nav={
        <NavBar
          left={<NavIconButton kind="close" label={exitLabel === 'Review' ? 'Back to review list' : 'Back to home'} onClick={onExit} />}
          center={<StepProgress {...steps} />}
          // 右边留出和左边按钮差不多的空，步骤条不顶到屏幕边
          right={<span className="w-2" aria-hidden="true" />}
        />
      }
      footer={
        <>
          {/* 单词没到或没取到时不提示：这时翻不了页，提示又只出现一次 */}
          {ready && <SwipeHint />}
          <PrimaryButton ref={continueButton} disabled={!ready} onClick={onContinue}>{continueLabel}</PrimaryButton>
          <KeyHint off={!ready}><Key>Enter</Key> continue, <Key>Space</Key> listen, <Key>←</Key> <Key>→</Key> change step</KeyHint>
        </>
      }
    >
      {!ready ? (
        // 词还没到、没取到时没有可见的标题：读屏器照样听得到这是哪一步。上一个词可能还留在 word 里，不用 title
        <main className="flex-1 flex flex-col" aria-busy={status === 'loading' || undefined}>
          <h1 className="sr-only">{stepName(module)}</h1>
          {status === 'loading' ? <Loading>{loadingText}</Loading> : <LoadError title={errorTitle} onRetry={onRetry} buttonRef={retryButton} />}
        </main>
      ) : (
        <main className={`flex-1 flex flex-col ${slideIn}`}>
          <SkippedStepsNote {...steps} />
          {title ? <PageTitle sub={sub} className="mb-5 short:mb-3">{title}</PageTitle> : <h1 className="sr-only">{stepName(module)}</h1>}
          {children}
        </main>
      )}
    </Screen>
  );
}
