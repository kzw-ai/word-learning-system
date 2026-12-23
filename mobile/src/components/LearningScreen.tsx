import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import AudioPlayer from './AudioPlayer';
import StepProgress from './StepProgress';
import NavBar, { NavButton } from './NavBar';
import NoWordNotice from './NoWordNotice';
import PrimaryButton from './PrimaryButton';
import ScrollArea from './ScrollArea';
import { LoadError, Loading } from './LoadState';
import { useSwipeNavigation } from '@/hooks/useSwipeNavigation';
import { ios, MAX_SCALE, spacing } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';
import type { WordData } from '@/hooks/useWordData';

interface LearningScreenProps {
  /** 这一步的名字：给读屏用 */
  title: string;
  /** 正在学的词。没取到时是空 */
  word: WordData | null | undefined;
  /** 顶栏中间放这个词、右边放它的发音；词页下面就是大字词头，不放 */
  wordInNav?: boolean;
  module: string;
  entry?: string | null;
  skipCharacter?: boolean;
  skipCollocation?: boolean;
  /** 复习模式下返回「‹ Review」回到待复习列表，普通学习返回「‹ Home」 */
  reviewMode?: boolean;
  /** empty：学习位置恢复完还是空的，没有要学的词 */
  status: 'loading' | 'empty' | 'error' | 'ready';
  loadingText: string;
  /** 没取到时说没取到什么，如「Couldn’t load the word」 */
  errorTitle: string;
  /** 数据还没到时顶栏先显示的词（学习位置里记着） */
  pendingWord?: string | null;
  onRetry: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onStepSelect: (key: string) => void;
  children?: React.ReactNode;
}

/** 学习链路（字/词/搭配/例句）的共用骨架：顶栏 + 步骤进度 + 滚动内容 + 底部的 Continue。 */
export default function LearningScreen({
  title,
  word,
  wordInNav = true,
  module,
  entry,
  skipCharacter = false,
  skipCollocation = false,
  reviewMode = false,
  status,
  loadingText,
  errorTitle,
  pendingWord,
  onRetry,
  onPrevious,
  onNext,
  onStepSelect,
  children,
}: LearningScreenProps) {
  const exitRoute = reviewMode ? '/today-review' : '/';
  const exitLabel = reviewMode ? 'Review' : 'Home';
  const ready = status === 'ready' && Boolean(word);
  const navWord = !wordInNav ? null : ready ? word?.hanzi : status === 'loading' ? pendingWord : null;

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

  return (
    <GestureDetector gesture={swipe}>
      <View style={styles.root}>
      <SafeAreaView style={styles.safe}>
      {/* 顶栏（B1 精简词头版）：左「‹ Home / ‹ Review」，中只放正在学的词（19pt，SE 上三四字词也不会挤截返回键），
          右放目标词小发音按钮（词语页中间与右侧留空，符合 iOS Large Title 风格）。
          换步交给步骤条、左右滑动和底部 Continue */}
      <NavBar
        title={title}
        left={
          <NavButton
            label={exitLabel}
            direction="back"
            onPress={() => router.replace(exitRoute)}
            accessibilityLabel={reviewMode ? 'Back to review list' : 'Back to home'}
          />
        }
        center={
          navWord ? (
            // 读屏器只念这个词（用中文念）：在哪一步由步骤条说
            <View style={styles.wordHead} accessible accessibilityRole="header" accessibilityLabel={navWord} accessibilityLanguage="zh-CN">
              <Text style={styles.wordHanzi} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} maxFontSizeMultiplier={MAX_SCALE.nav}>
                {navWord}
              </Text>
            </View>
          ) : (
            <View accessible accessibilityRole="header" accessibilityLabel={title} />
          )
        }
        right={
          ready && word && wordInNav ? (
            <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" label="Play the word" />
          ) : null
        }
      />

      <View style={styles.steps}>
        <StepProgress current={module} entry={entry} skipCharacter={skipCharacter} skipCollocation={skipCollocation} ready={ready} onSelect={onStepSelect} />
      </View>

      <ScrollArea contentContainerStyle={styles.contentInner}>
        {status === 'loading' ? (
          <Loading>{loadingText}</Loading>
        ) : status === 'empty' ? (
          <NoWordNotice />
        ) : !ready ? (
          <LoadError title={errorTitle} onRetry={onRetry} />
        ) : (
          children
        )}
      </ScrollArea>

      <View style={styles.footer}>
        <PrimaryButton title="Continue" onPress={onNext} disabled={!ready} />
      </View>
      </SafeAreaView>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: ios.groupedBg },
  wordHead: { maxWidth: '50%', alignItems: 'center', justifyContent: 'center' },
  wordHanzi: { fontSize: 19, lineHeight: 24, fontWeight: '600', color: ios.label },
  safe: { flex: 1 },
  steps: { paddingHorizontal: spacing.xl, marginTop: spacing.xs },
  contentInner: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg, paddingBottom: spacing.xl, gap: spacing.lg },
  footer: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
});
