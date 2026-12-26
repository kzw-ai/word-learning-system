import React, { useEffect, type ComponentRef, type RefObject } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { router } from 'expo-router';
import { LoadError, Loading } from './LoadState';
import NavBar, { NavIconButton } from './NavBar';
import NoWordNotice from './NoWordNotice';
import PageTitle from './PageTitle';
import PrimaryButton from './PrimaryButton';
import Screen from './Screen';
import StepProgress, { SkippedStepsNote } from './StepProgress';
import { useReaderFocus } from '@/hooks/useReaderFocus';
import { useSwipeNavigation } from '@/hooks/useSwipeNavigation';
import { useScreenClass } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';
import type { WordData } from '@/hooks/useWordData';

interface LearningScreenProps {
  /** 内容开头的大标题，里面带着正在学的词（「Phrases with 顺利」）。词页的主角就是大字，不写 */
  title?: React.ReactNode;
  /** 标题下面一句灰字 */
  sub?: React.ReactNode;
  /** 正在学的词。没取到时是空 */
  word: WordData | null | undefined;
  module: string;
  entry?: string | null;
  skipCharacter?: boolean;
  skipCollocation?: boolean;
  /** 复习模式下退出回到待复习列表，普通学习回首页 */
  reviewMode?: boolean;
  /** empty：学习位置恢复完还是空的，没有要学的词 */
  status: 'loading' | 'empty' | 'error' | 'ready';
  loadingText: string;
  /** 没取到时说没取到什么，如「Couldn’t load the word」 */
  errorTitle: string;
  onRetry: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onStepSelect: (key: string) => void;
  /** 主按钮上的字：例句页的下一步是练习，写 Start practice */
  continueLabel?: string;
  /** 没有大标题的（词页）：读屏焦点放在哪，换到这一步时从它念起 */
  start?: RefObject<ComponentRef<typeof View> | null>;
  children?: React.ReactNode;
}

/**
 * 字、词、搭配、例句四页共用的外壳（同网页的 LearningScreen）：顶栏一行是退出和步骤条，下面大标题、内容，底部 Continue。
 * 全屏任务，不显示标签栏。左右滑动换步
 */
export default function LearningScreen({
  title, sub, word, module, entry, skipCharacter = false, skipCollocation = false, reviewMode = false, status, loadingText, errorTitle,
  onRetry, onPrevious, onNext, onStepSelect, continueLabel = 'Continue', start, children,
}: LearningScreenProps) {
  const { short } = useScreenClass();
  const exitRoute = reviewMode ? '/today-review' : '/';
  const ready = status === 'ready' && Boolean(word);
  const heading = useReaderFocus(ready && word ? `${module}:${word.id}` : null, start);
  const steps = { current: module, entry, skipCharacter, skipCollocation, ready, onSelect: onStepSelect };

  // 安卓返回键退出学习流（复习回待复习列表，普通学习回首页）
  useEffect(() => {
    const sub = addBackListener(() => {
      router.replace(exitRoute);
      return true;
    });
    return () => sub.remove();
  }, [exitRoute]);

  const swipe = useSwipeNavigation(direction => {
    if (direction === 'next') onNext();
    else onPrevious();
  });

  if (status === 'empty') return <NoWordNotice />;
  return (
    <GestureDetector gesture={swipe}>
      <View style={styles.flex} collapsable={false}>
        <Screen
          nav={
            <NavBar
              left={<NavIconButton kind="close" label={reviewMode ? 'Back to review list' : 'Back to home'} onPress={() => router.replace(exitRoute)} />}
              center={<StepProgress {...steps} />}
              // 右边留出和左边按钮差不多的空，步骤条不顶到屏幕边
              right={<View style={styles.end} />}
            />
          }
          footer={<PrimaryButton title={continueLabel} onPress={onNext} disabled={!ready} />}
        >
          {status === 'loading' ? (
            <Loading>{loadingText}</Loading>
          ) : !ready ? (
            <LoadError title={errorTitle} onRetry={onRetry} />
          ) : (
            <>
              <SkippedStepsNote {...steps} />
              {title ? <PageTitle ref={heading} sub={sub} style={short ? styles.titleShort : styles.title}>{title}</PageTitle> : null}
              <View style={[styles.body, short && styles.bodyShort]}>{children}</View>
            </>
          )}
        </Screen>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // 要撑满剩下高度的（例句的画板）在里面写 flex: 1
  body: { flexGrow: 1, gap: 16 },
  bodyShort: { gap: 12 },
  end: { width: 8 },
  title: { marginBottom: 20 },
  titleShort: { marginBottom: 12 },
});
