import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import LearningScreen from '@/components/LearningScreen';
import StrokeOrderAnimation from '@/components/StrokeOrderAnimation';
import AudioPlayer from '@/components/AudioPlayer';
import PrimaryButton from '@/components/PrimaryButton';
import SecondaryButton from '@/components/SecondaryButton';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession } from '@/context/LearningSessionContext';
import { isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { ios, pinyinColor, spacing, textStyle } from '@/theme';

export default function CharacterLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  const singleChar = isSingleCharacter(word);
  const { previous, next, goTo } = useLearningNavigation('character', { skipCharacter: singleChar });
  // 多字词的笔顺动画依次播放：播完第 1 个字再触发第 2 个字
  const [playUpTo, setPlayUpTo] = useState(0);

  useEffect(() => {
    setPlayUpTo(0);
  }, [word?.id]);

  const tracking = useComprehensiveTracking({
    userId,
    wordId: session.wordId ?? 1,
    moduleType: 'character',
    sessionType: session.reviewMode ? 'review' : 'learning',
    initialLevel: session.vksLevel ?? undefined,
    recommendationId: session.recommendationId ?? undefined,
    ready: hydrated && restored && Boolean(session.wordId),
  });

  useEffect(() => {
    if (singleChar || !hydrated || !session.wordId) return;
    updateSession({ module: 'character' });
  }, [singleChar, hydrated, session.wordId, updateSession]);

  // 单字词没有可拆的字，字页和词页内容一样：直接转到词页（同网页版）。自评入口已经这样分流，
  // 这里接住复习列表、看板推荐、恢复上次进度这些直接送进字页的入口；这一轮本来从字页开始的，改记为从词页开始
  useEffect(() => {
    if (!singleChar) return;
    updateSession({ module: 'word', ...(session.entryModule === 'character' ? { entryModule: 'word' } : {}) });
    router.replace('/word-learning');
  }, [singleChar, session.entryModule, updateSession]);

  const handleNavigate = (direction: 'previous' | 'next') => {
    const target = direction === 'previous' ? previous : next;
    if (!target) return;
    tracking.trackEvent('module_navigate', 'character', { direction, to: target.key });
    goTo(target.key);
  };

  const body =
    !hydrated || loading || singleChar ? (
      <Text style={styles.muted}>Loading characters…</Text>
    ) : error || !word ? (
      <View style={styles.errorBox}>
        <Text style={styles.error}>Couldn’t load the word. Please try again later.</Text>
        <SecondaryButton title="Try again" onPress={refresh} />
      </View>
    ) : (
      <>
        {/* 每个字一张卡：笔顺动画是主角，下面拼音、发音和释义。
            动画的字形来自楷体笔画数据，系统字体是黑体，所以动画下面不再印一遍这个字，免得两种字形挨着；
            读屏时由拼音这一行读出汉字 */}
        {word.characters.map((c, i) => (
          <View key={i} style={styles.card}>
            <StrokeOrderAnimation
              character={c.character}
              size={156}
              autoPlay={i <= playUpTo}
              onComplete={() => setPlayUpTo(prev => Math.max(prev, i + 1))}
            />
            <View style={styles.pinyinRow}>
              <Text style={styles.charPinyin} accessibilityLabel={`${c.character}, ${c.pinyin}`}>
                {c.pinyin}
              </Text>
              <AudioPlayer text={c.character} audioUrl={c.audio || undefined} language="zh-CN" />
            </View>
            <Text style={styles.charDef}>{c.definition}</Text>
          </View>
        ))}
      </>
    );

  const footer = <PrimaryButton title="Continue" onPress={() => handleNavigate('next')} disabled={!word} />;

  return (
    <LearningScreen
      title="Characters"
      module="character"
      entry={session.entryModule}
      skipCharacter={singleChar}
      reviewMode={Boolean(session.reviewMode)}
      word={word ? { hanzi: word.hanzi || session.word, pinyin: word.pinyin, audio: word.audio } : null}
      onPrevious={() => handleNavigate('previous')}
      onNext={() => handleNavigate('next')}
      onStepSelect={key => {
        tracking.trackEvent('step_progress', 'character', { key });
        goTo(key);
      }}
      footer={footer}
    >
      {body}
    </LearningScreen>
  );
}

const styles = StyleSheet.create({
  muted: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center', marginTop: spacing['2xl'] },
  error: { ...textStyle.subheadline, color: ios.red, textAlign: 'center' },
  errorBox: { marginTop: spacing['2xl'], gap: spacing.lg },
  card: {
    backgroundColor: ios.surface,
    borderRadius: 22,
    paddingTop: spacing.xl,
    paddingBottom: spacing.xl,
    paddingHorizontal: spacing.xl,
    alignItems: 'center',
    gap: spacing.sm,
  },
  pinyinRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  charPinyin: { fontSize: 22, fontWeight: '500', color: pinyinColor },
  charDef: { ...textStyle.callout, color: ios.secondaryLabel, textAlign: 'center' },
});
