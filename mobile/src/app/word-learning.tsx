import { useEffect } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import LearningScreen from '@/components/LearningScreen';
import AudioPlayer from '@/components/AudioPlayer';
import { Senses, SenseRows } from '@/components/Senses';
import SectionHeader from '@/components/SectionHeader';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { hanzi, ios, MAX_SCALE, pinyinColor, spacing, textStyle } from '@/theme';
import { autoPlayOn } from '@/lib/autoPlay';
import { toneMarks } from '@/lib/pinyinLine';
import { isRealWordForm } from '@/lib/wordForm';

export default function WordLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, serverStateLoaded, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  const singleChar = isSingleCharacter(word);
  // 词显示出来了、就是学习位置里的那个：登记「正在学」（服务器位置重试才到、又是另一个词时不打断）
  useStudyingMark(word && word.id === session.wordId ? word.id : null);
  // 没有搭配的词跳过搭配页（同网页）
  const noPhrases = hasNoPhrases(word);
  // 小屏（iPhone SE）：词头收紧一档，下面的「Characters」露得出来，看得出还能往下滚
  const compact = useWindowDimensions().height < 700;
  const { previous, next, goTo } = useLearningNavigation('word', { skipCharacter: singleChar, skipCollocation: noPhrases });

  const tracking = useComprehensiveTracking({
    userId,
    wordId: session.wordId ?? 1,
    moduleType: 'word',
    sessionType: session.reviewMode ? 'review' : 'learning',
    initialLevel: session.vksLevel ?? undefined,
    recommendationId: session.recommendationId ?? undefined,
    // 等词取到、而且就是学习位置里那个词才建计时会话：取词失败的页面不记一条什么都没学的会话（同网页）
    ready: hydrated && restored && Boolean(word) && word?.id === session.wordId,
  });

  // 等服务器上的学习位置真正返回了再记模块（serverStateLoaded）：提前记会把本地旧位置的时间刷成现在，
  // 盖过另一台设备上的新进度。只等到 3 秒超时（restored）还不够：服务器的新进度晚到时会因为「比本地旧」被丢掉
  // 页面上的词也要就是学习位置里的那个：学习位置刚换了词、新词还在加载（或加载失败）时，用户并没有看到它的这一步
  useEffect(() => {
    if (!hydrated || !restored || !serverStateLoaded || !session.wordId || word?.id !== session.wordId) return;
    // 单字词从字页转过来的：这一轮本来从字页开始，改记为从词页开始（同网页）
    const fixEntry = singleChar && session.entryModule === 'character';
    updateSession({ module: 'word', ...(fixEntry ? { entryModule: 'word' } : {}) });
  }, [hydrated, restored, serverStateLoaded, session.wordId, word?.id, singleChar, session.entryModule, updateSession]);

  useEffect(() => {
    // 仅当返回的词仍与当前会话词一致时补写词形，防止切账号后旧请求污染新用户会话
    // 同样要等服务器的学习位置返回：补写也会刷新本地位置的时间
    // 占位词形（没有字表的词显示的英文 Word）不写：首页「Last word」会显示成 Word
    if (restored && serverStateLoaded && word && session.wordId === word.id && isRealWordForm(word.hanzi)) {
      updateSession({ wordId: word.id, word: word.hanzi });
    }
  }, [restored, serverStateLoaded, word, session.wordId, updateSession]);

  const handleNavigate = (direction: 'previous' | 'next') => {
    const target = direction === 'previous' ? previous : next;
    // 词还没取到时不翻页（同网页）：这时还不知道有没有字页、搭配页，会翻到没有的那一页再弹回来
    if (!target || !word) return;
    tracking.trackEvent('module_navigate', 'word', { direction, to: target.key });
    goTo(target.key);
  };

  return (
    <LearningScreen
      title="Word"
      module="word"
      entry={session.entryModule}
      skipCharacter={singleChar}
      skipCollocation={noPhrases}
      reviewMode={Boolean(session.reviewMode)}
      word={word}
      // 词语页下面就是大字词头，顶栏不再重复这个词
      wordInNav={false}
      status={!hydrated || loading || (!session.wordId && !restored) ? 'loading' : !session.wordId ? 'empty' : error || !word ? 'error' : 'ready'}
      loadingText="Loading the word…"
      errorTitle="Couldn’t load the word"
      onRetry={refresh}
      onPrevious={() => handleNavigate('previous')}
      onNext={() => handleNavigate('next')}
      onStepSelect={key => {
        tracking.trackEvent('step_progress', 'word', { key });
        goTo(key);
      }}
    >
      {word && (
        <>
          {/* 汉字是这一页的主角：黑色大字居中，拼音（深灰）和发音紧跟在下面 */}
          <View style={[styles.hero, compact && styles.heroCompact]}>
            <Text
              style={[styles.heroHanzi, compact && styles.heroHanziCompact]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.5}
              maxFontSizeMultiplier={MAX_SCALE.hero}
              accessibilityRole="header"
              accessibilityLanguage="zh-CN"
            >
              {word.hanzi}
            </Text>
            <Text style={styles.heroPinyin}>{word.pinyin}</Text>
            <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" variant="circle" label="Play the word" autoPlay={autoPlayOn()} />
          </View>

          <View style={styles.section}>
            <SectionHeader title="Meaning" icon="meaning" />
            <View style={styles.group}>
              <SenseRows definition={word.definition} />
            </View>
          </View>

          {!singleChar && word.characters.length > 0 && (
            <View style={styles.section}>
              <SectionHeader title="Characters" icon="characters" />
              <View style={styles.groupList}>
                {word.characters.map((c, i) => (
                  <View key={i} style={styles.charRow}>
                    <View style={styles.charTile}>
                      <Text style={styles.charHanzi} maxFontSizeMultiplier={MAX_SCALE.hero} accessibilityLanguage="zh-CN">{c.character}</Text>
                    </View>
                    {/* 分隔线从字块右边开始 */}
                    <View style={[styles.charBody, i > 0 && styles.charRowDivider]}>
                      <View style={styles.charInfo}>
                        <Text style={styles.charPinyin}>{toneMarks(c.pinyin)}</Text>
                        <Senses definition={c.definition} style={styles.charDef} />
                      </View>
                      <AudioPlayer text={c.character} audioUrl={c.audio || undefined} language="zh-CN" label={`Play character ${i + 1}`} />
                    </View>
                  </View>
                ))}
              </View>
            </View>
          )}
        </>
      )}
    </LearningScreen>
  );
}

const styles = StyleSheet.create({
  hero: {
    backgroundColor: ios.surface,
    borderRadius: 22,
    paddingVertical: 32,
    paddingHorizontal: spacing.xl,
    alignItems: 'center',
    gap: spacing.sm,
  },
  heroCompact: { paddingVertical: spacing.xl, gap: spacing.xs },
  heroHanzi: { fontSize: 80, lineHeight: 96, color: ios.label, ...hanzi },
  heroHanziCompact: { fontSize: 68, lineHeight: 80 },
  heroPinyin: { fontSize: 24, fontWeight: '500', color: pinyinColor, marginBottom: spacing.sm, textAlign: 'center' },
  section: { gap: spacing.sm },
  group: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg },
  groupList: { backgroundColor: ios.surface, borderRadius: 16, paddingLeft: spacing.lg },
  charRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  charBody: {
    flex: 1,
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 76,
    paddingVertical: spacing.md,
    paddingRight: spacing.md,
  },
  charRowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator },
  charTile: {
    minWidth: 52,
    minHeight: 52,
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
