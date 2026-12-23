import React, { useEffect } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import AudioPlayer from './AudioPlayer';
import StepProgress from './StepProgress';
import NavBar, { NavButton } from './NavBar';
import { useSwipeNavigation } from '@/hooks/useSwipeNavigation';
import { ios, spacing } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

interface LearningScreenProps {
  /** 这一步的名字：给读屏用 */
  title: string;
  /** 正在学的词：放在顶栏中间（只放楷体汉字，简洁且 SE 上不挤掉返回按钮）；
   *  带 audio 或 hanzi 时顶栏右侧给一个轻量发音按钮，左右视觉平衡、随时能听本词读音。
   *  不传（词语页：大字词头和大喇叭就在下面）时中间与右侧留空 */
  word?: { hanzi?: string | null; pinyin?: string | null; audio?: string | null } | null;
  module: string;
  entry?: string | null;
  skipCharacter?: boolean;
  skipCollocation?: boolean;
  /** 复习模式下返回「‹ Review」回到待复习列表，普通学习返回「‹ Home」 */
  reviewMode?: boolean;
  onPrevious?: () => void;
  onNext?: () => void;
  onStepSelect?: (key: string) => void;
  children: React.ReactNode;
  footer: React.ReactNode;
}

/** 学习链路（字/词/搭配/例句）的共用骨架：顶栏 + 步骤进度 + 滚动内容 + 底部按钮。 */
export default function LearningScreen({
  title,
  word,
  module,
  entry,
  skipCharacter = false,
  skipCollocation = false,
  reviewMode = false,
  onPrevious,
  onNext,
  onStepSelect,
  children,
  footer,
}: LearningScreenProps) {
  const exitRoute = reviewMode ? '/today-review' : '/';
  const exitLabel = reviewMode ? 'Review' : 'Home';

  // 安卓返回键退出学习流（复习回待复习列表，普通学习回首页）
  useEffect(() => {
    const sub = addBackListener(() => {
      router.replace(exitRoute);
      return true;
    });
    return () => sub.remove();
  }, [exitRoute]);

  const swipe = useSwipeNavigation(direction => {
    if (direction === 'next') onNext?.();
    else onPrevious?.();
  });

  return (
    <GestureDetector gesture={swipe}>
      <View style={styles.root}>
      <SafeAreaView style={styles.safe}>
      {/* 顶栏（B1 精简词头版）：左「‹ Home / ‹ Review」，中只放楷体汉字（19pt，SE 上三四字词也不会挤截返回键），
          右放目标词小发音按钮（词语页不传 word，中间与右侧留空，符合 iOS Large Title 风格）。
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
          word?.hanzi ? (
            <View
              style={styles.wordHead}
              accessible
              accessibilityRole="header"
              accessibilityLabel={`${title}: ${word.hanzi}${word.pinyin ? `, ${word.pinyin}` : ''}`}
            >
              <Text style={styles.wordHanzi} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                {word.hanzi}
              </Text>
            </View>
          ) : (
            <View accessible accessibilityRole="header" accessibilityLabel={title} />
          )
        }
        right={
          word?.hanzi ? (
            <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" />
          ) : null
        }
      />

      <View style={styles.steps}>
        <StepProgress current={module} entry={entry} skipCharacter={skipCharacter} skipCollocation={skipCollocation} onSelect={onStepSelect} />
      </View>

      <ScrollView style={styles.content} contentContainerStyle={styles.contentInner}>
        {children}
      </ScrollView>

      <View style={styles.footer}>{footer}</View>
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
  content: { flex: 1 },
  contentInner: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg, paddingBottom: spacing['2xl'], gap: spacing.lg },
  footer: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
});
