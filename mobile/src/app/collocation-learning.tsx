import { router } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import LearningScreen from '@/components/LearningScreen';
import AudioPlayer from '@/components/AudioPlayer';
import PrimaryButton from '@/components/PrimaryButton';
import SecondaryButton from '@/components/SecondaryButton';
import NoWordNotice from '@/components/NoWordNotice';
import CollocationText, { cleanCollocation } from '@/components/CollocationText';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useFollowingAway, useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { ios, spacing, textStyle } from '@/theme';
import { isRealWordForm } from '@/lib/wordForm';

export default function CollocationLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, serverStateLoaded, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  const singleChar = isSingleCharacter(word);
  // 没有搭配的词跳过这一页。只看学习位置里的那个词（同字页对单字词的判断）
  const noPhrases = Boolean(word && word.id === session.wordId && hasNoPhrases(word));
  // 词显示出来了、就是学习位置里的那个（没有搭配的要转去例句页，不算在这里学）：登记「正在学」
  useStudyingMark(word && word.id === session.wordId && !noPhrases ? word.id : null);
  const { previous, next, goTo } = useLearningNavigation('collocation', { skipCharacter: singleChar, skipCollocation: noPhrases });

  const tracking = useComprehensiveTracking({
    userId,
    wordId: session.wordId ?? 1,
    moduleType: 'collocation',
    sessionType: session.reviewMode ? 'review' : 'learning',
    initialLevel: session.vksLevel ?? undefined,
    recommendationId: session.recommendationId ?? undefined,
    // 等词取到、而且就是学习位置里那个词才建计时会话：取词失败的页面不记一条什么都没学的会话（同网页）
    // 没有搭配的词马上转去例句页，也不在这里记一条极短的会话
    ready: hydrated && restored && Boolean(word) && word?.id === session.wordId && !noPhrases,
  });

  // 等服务器上的学习位置真正返回了再记模块（serverStateLoaded）：提前记会把本地旧位置的时间刷成现在，
  // 盖过另一台设备上的新进度。只等到 3 秒超时（restored）还不够：服务器的新进度晚到时会因为「比本地旧」被丢掉
  // 页面上的词也要就是学习位置里的那个：学习位置刚换了词、新词还在加载（或加载失败）时，用户并没有看到它的这一步
  useEffect(() => {
    // 没有搭配的词转去例句页，不记搭配页
    if (noPhrases || !hydrated || !restored || !serverStateLoaded || !session.wordId || word?.id !== session.wordId) return;
    // 顺带补写词形（真的汉字词形才写）：服务器的学习位置只带词号时，首页「Last word」会退回示例词
    updateSession({ module: 'collocation', ...(word && isRealWordForm(word.hanzi) ? { word: word.hanzi } : {}) });
  }, [noPhrases, hydrated, restored, serverStateLoaded, session.wordId, word?.id, updateSession, word?.hanzi]);

  // 没有搭配的词直接转到例句页（同网页）：接住自评选 C、复习列表、看板、恢复上次进度这些直接送进来的入口。
  // 只跳不记，例句页取到词的数据后自己记；正要跟服务器的位置去另一步时不跳（都同字页对单字词的做法）
  const followingAway = useFollowingAway(word?.id, 'collocation');
  useEffect(() => {
    if (!noPhrases || !restored || followingAway) return;
    router.replace('/sentence-learning');
  }, [noPhrases, restored, followingAway]);

  const handleNavigate = (direction: 'previous' | 'next') => {
    const target = direction === 'previous' ? previous : next;
    // 词还没取到时不翻页（同网页）：这时还不知道有没有字页、搭配页，会翻到没有的那一页再弹回来
    if (!target || !word) return;
    tracking.trackEvent('module_navigate', 'collocation', { direction, to: target.key });
    goTo(target.key);
  };

  const body =
    !hydrated || loading || noPhrases || (!session.wordId && !restored) ? (
      <Text style={styles.muted}>Loading phrases…</Text>
    ) : !session.wordId ? (
      // 学习位置恢复完还是空的：没有要学的词，回首页选词，而不是停在报错
      <NoWordNotice />
    ) : error || !word ? (
      <View style={styles.errorBox}>
        <Text style={styles.error}>Couldn’t load the word. Please try again later.</Text>
        <SecondaryButton title="Try again" onPress={refresh} />
      </View>
    ) : (
      <>
        {/* 一组白底列表（同 iOS 分组列表），一条搭配一行，行间是缩进的细分隔线 */}
        <View style={styles.group}>
          {word.collocations.map((c, i) => (
            <View key={i} style={[styles.row, i > 0 && styles.rowDivider]}>
              <View style={styles.rowText}>
                <CollocationText text={c.collocation} target={word.hanzi || word.pinyin} style={styles.collocation} />
                <Text style={styles.translation}>{c.translation}</Text>
              </View>
              <AudioPlayer text={cleanCollocation(c.collocation)} audioUrl={c.audio || undefined} language="zh-CN" />
            </View>
          ))}
        </View>
      </>
    );

  const footer = <PrimaryButton title="Continue" onPress={() => handleNavigate('next')} disabled={!word} />;

  return (
    <LearningScreen
      title="Phrases"
      module="collocation"
      entry={session.entryModule}
      skipCharacter={singleChar}
      skipCollocation={noPhrases}
      reviewMode={Boolean(session.reviewMode)}
      word={word ? { hanzi: word.hanzi || session.word, pinyin: word.pinyin, audio: word.audio } : null}
      onPrevious={() => handleNavigate('previous')}
      onNext={() => handleNavigate('next')}
      onStepSelect={key => {
        tracking.trackEvent('step_progress', 'collocation', { key });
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
  group: { backgroundColor: ios.surface, borderRadius: 16, paddingLeft: spacing.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md + 2, paddingRight: spacing.md },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator },
  rowText: { flex: 1, gap: 4 },
  collocation: { fontSize: 20, fontWeight: '500', color: ios.label, lineHeight: 28 },
  translation: { ...textStyle.subheadline, color: ios.secondaryLabel },
});
