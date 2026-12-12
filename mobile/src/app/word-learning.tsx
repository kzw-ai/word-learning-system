import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import LearningScreen from '@/components/LearningScreen';
import AudioPlayer from '@/components/AudioPlayer';
import PrimaryButton from '@/components/PrimaryButton';
import SecondaryButton from '@/components/SecondaryButton';
import SectionHeader from '@/components/SectionHeader';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession } from '@/context/LearningSessionContext';
import { isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { hanzi, ios, pinyinColor, spacing, textStyle } from '@/theme';

export default function WordLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  const singleChar = isSingleCharacter(word);
  const { previous, next, goTo } = useLearningNavigation('word', { skipCharacter: singleChar });

  const tracking = useComprehensiveTracking({
    userId,
    wordId: session.wordId ?? 1,
    moduleType: 'word',
    sessionType: session.reviewMode ? 'review' : 'learning',
    initialLevel: session.vksLevel ?? undefined,
    recommendationId: session.recommendationId ?? undefined,
    ready: hydrated && restored && Boolean(session.wordId),
  });

  useEffect(() => {
    if (!hydrated || !session.wordId) return;
    updateSession({ module: 'word' });
  }, [hydrated, session.wordId, updateSession]);

  useEffect(() => {
    // 仅当返回的词仍与当前会话词一致时补写词形，防止切账号后旧请求污染新用户会话
    if (word && session.wordId === word.id) updateSession({ wordId: word.id, word: word.hanzi });
  }, [word, session.wordId, updateSession]);

  const handleNavigate = (direction: 'previous' | 'next') => {
    const target = direction === 'previous' ? previous : next;
    if (!target) return;
    tracking.trackEvent('module_navigate', 'word', { direction, to: target.key });
    goTo(target.key);
  };

  const body =
    !hydrated || loading ? (
      <Text style={styles.muted}>Loading the word…</Text>
    ) : error || !word ? (
      <View style={styles.errorBox}>
        <Text style={styles.error}>Couldn’t load the word. Please try again later.</Text>
        <SecondaryButton title="Try again" onPress={refresh} />
      </View>
    ) : (
      <>
        {/* 汉字是这一页的主角：黑色大字居中，拼音（深灰）和发音紧跟在下面 */}
        <View style={styles.hero}>
          <Text style={styles.heroHanzi} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
            {word.hanzi}
          </Text>
          <Text style={styles.heroPinyin}>{word.pinyin}</Text>
          <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" variant="circle" />
        </View>

        <View style={styles.section}>
          <SectionHeader title="Meaning" icon="meaning" />
          <View style={styles.group}>
            <Definition text={word.definition} />
          </View>
        </View>

        {!singleChar && word.characters.length > 0 && (
          <View style={styles.section}>
            <SectionHeader title="Characters" icon="characters" />
            <View style={styles.groupList}>
              {word.characters.map((c, i) => (
                <View key={i} style={[styles.charRow, i > 0 && styles.charRowDivider]}>
                  <View style={styles.charTile}>
                    <Text style={styles.charHanzi}>{c.character}</Text>
                  </View>
                  <View style={styles.charInfo}>
                    <Text style={styles.charPinyin}>{c.pinyin}</Text>
                    <Text style={styles.charDef}>{c.definition}</Text>
                  </View>
                  <AudioPlayer text={c.character} audioUrl={c.audio || undefined} language="zh-CN" />
                </View>
              ))}
            </View>
          </View>
        )}
      </>
    );

  const footer = <PrimaryButton title="Continue" onPress={() => handleNavigate('next')} disabled={!word} />;

  return (
    <LearningScreen
      title="Word"
      module="word"
      entry={session.entryModule}
      skipCharacter={singleChar}
      reviewMode={Boolean(session.reviewMode)}
      // 词语页下面就是大字词头，顶栏不再重复这个词
      word={null}
      onPrevious={() => handleNavigate('previous')}
      onNext={() => handleNavigate('next')}
      onStepSelect={key => {
        tracking.trackEvent('step_progress', 'word', { key });
        goTo(key);
      }}
      footer={footer}
    >
      {body}
    </LearningScreen>
  );
}

/**
 * 释义：素材里多个词性用「 | 」隔开（「n. science | adj. scientific」），拆成几段；
 * 每段开头的词性缩写（aux. / v. / n. …）做成小标签，后面是释义正文。
 */
function Definition({ text }: { text: string }) {
  const parts = text
    .split(/\s*\|\s*/)
    .map(p => p.trim())
    .filter(Boolean);
  return (
    <View style={styles.defList}>
      {parts.map((part, i) => {
        const m = /^([a-z]{1,6}\.)\s+([\s\S]+)$/.exec(part);
        return (
          <View key={i} style={styles.defRow}>
            {m ? (
              <View style={styles.posPill}>
                <Text style={styles.posText}>{m[1]}</Text>
              </View>
            ) : null}
            <Text style={styles.defText}>{m ? m[2] : part}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  muted: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center', marginTop: spacing['2xl'] },
  error: { ...textStyle.subheadline, color: ios.red, textAlign: 'center' },
  errorBox: { marginTop: spacing['2xl'], gap: spacing.lg },
  hero: {
    backgroundColor: ios.surface,
    borderRadius: 22,
    paddingVertical: 32,
    paddingHorizontal: spacing.xl,
    alignItems: 'center',
    gap: spacing.sm,
  },
  heroHanzi: { fontSize: 80, lineHeight: 96, color: ios.label, ...hanzi },
  heroPinyin: { fontSize: 24, fontWeight: '500', color: pinyinColor, marginBottom: spacing.sm },
  section: { gap: spacing.sm },
  group: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg },
  groupList: { backgroundColor: ios.surface, borderRadius: 16, paddingLeft: spacing.lg },
  defList: { gap: spacing.lg },
  defRow: { gap: spacing.sm, alignItems: 'flex-start' },
  // 词性标签不能点，用灰色（主色只留给能点的东西）
  posPill: { backgroundColor: ios.fill, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 },
  posText: { fontSize: 14, fontWeight: '600', color: ios.secondaryLabel },
  defText: { ...textStyle.body, color: ios.label },
  charRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    paddingRight: spacing.md,
  },
  // 分隔线从字块右边开始，不贯穿整行（iOS 列表的缩进分隔线）
  charRowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator },
  charTile: {
    width: 52,
    height: 52,
    borderRadius: 12,
    backgroundColor: ios.groupedBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  charHanzi: { fontSize: 30, color: ios.label, ...hanzi },
  charInfo: { flex: 1, gap: 2 },
  charPinyin: { fontSize: 17, fontWeight: '600', color: pinyinColor },
  charDef: { ...textStyle.subheadline, color: ios.secondaryLabel },
});
