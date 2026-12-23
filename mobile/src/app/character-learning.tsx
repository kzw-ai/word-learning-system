import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import LearningScreen from '@/components/LearningScreen';
import StrokeOrderAnimation from '@/components/StrokeOrderAnimation';
import AudioPlayer from '@/components/AudioPlayer';
import PrimaryButton from '@/components/PrimaryButton';
import SecondaryButton from '@/components/SecondaryButton';
import NoWordNotice from '@/components/NoWordNotice';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useFollowingAway, useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { ios, pinyinColor, spacing, textStyle } from '@/theme';
import { definitionLine } from '@/lib/definition';
import { toneMarks } from '@/lib/pinyinLine';
import { isRealWordForm } from '@/lib/wordForm';

export default function CharacterLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, serverStateLoaded, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  // 只看当前学习词的数据：服务器恢复出另一个词的那一帧，word 还是上一个词，不能拿它判断要不要跳过字页
  const singleChar = Boolean(word && word.id === session.wordId && isSingleCharacter(word));
  // 词显示出来了、就是学习位置里的那个（单字词要转去词页，不算在这里学）：登记「正在学」
  useStudyingMark(word && word.id === session.wordId && !singleChar ? word.id : null);
  // 没有搭配的词跳过搭配页（同网页）
  const noPhrases = hasNoPhrases(word);
  const { previous, next, goTo } = useLearningNavigation('character', { skipCharacter: singleChar, skipCollocation: noPhrases });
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
    // 等词取到、而且就是学习位置里那个词才建计时会话：取词失败的页面不记一条什么都没学的会话（同网页）
    // 单字词马上转去词页，也不在这里记一条极短的会话
    ready: hydrated && restored && Boolean(word) && word?.id === session.wordId && !singleChar,
  });

  // 等服务器上的学习位置真正返回了再记模块（serverStateLoaded）：提前记会把本地旧位置的时间刷成现在，
  // 盖过另一台设备上的新进度。只等到 3 秒超时（restored）还不够：服务器的新进度晚到时会因为「比本地旧」被丢掉
  useEffect(() => {
    // 这个词的数据取到了才知道是不是单字词（单字词转去词页，不记字页）
    if (singleChar || !hydrated || !restored || !serverStateLoaded || !session.wordId || word?.id !== session.wordId) return;
    // 顺带补写词形（真的汉字词形才写）：服务器的学习位置只带词号时，首页「Last word」会退回示例词
    updateSession({ module: 'character', ...(word && isRealWordForm(word.hanzi) ? { word: word.hanzi } : {}) });
  }, [singleChar, hydrated, restored, serverStateLoaded, session.wordId, word?.id, updateSession, word?.hanzi]);

  // 单字词没有可拆的字，字页和词页内容一样：直接转到词页（同网页版）。自评入口已经这样分流，
  // 这里接住复习列表、看板推荐、恢复上次进度这些直接送进字页的入口。只跳不记：词页取到词的数据后自己记上 word，
  // 并把这一轮的入口从字页改成词页；在这里先记的话，词页没打开成功时学习位置也已经变了
  // 服务器位置刚并进来、正要把这一页带去另一步时不跳：两次跳转会互相抢，可能停在词页而不是服务器记的那一步（同网页）
  const followingAway = useFollowingAway(word?.id, 'character');
  useEffect(() => {
    if (!singleChar || !restored || followingAway) return;
    router.replace('/word-learning');
  }, [singleChar, restored, followingAway]);

  const handleNavigate = (direction: 'previous' | 'next') => {
    const target = direction === 'previous' ? previous : next;
    // 词还没取到时不翻页（同网页）：这时还不知道有没有字页、搭配页，会翻到没有的那一页再弹回来
    if (!target || !word) return;
    tracking.trackEvent('module_navigate', 'character', { direction, to: target.key });
    goTo(target.key);
  };

  const body =
    !hydrated || loading || singleChar || (!session.wordId && !restored) ? (
      <Text style={styles.muted}>Loading characters…</Text>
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
              <Text style={styles.charPinyin} accessibilityLabel={`${c.character}, ${toneMarks(c.pinyin)}`}>
                {toneMarks(c.pinyin)}
              </Text>
              <AudioPlayer text={c.character} audioUrl={c.audio || undefined} language="zh-CN" />
            </View>
            <Text style={styles.charDef}>{definitionLine(c.definition)}</Text>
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
      skipCollocation={noPhrases}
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
