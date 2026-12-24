import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Text from '@/components/Text';
import LearningScreen from '@/components/LearningScreen';
import AudioPlayer from '@/components/AudioPlayer';
import { TextWithTarget } from '@/components/CollocationText';
import FocusCard, { useFocusSizes, WordReminder } from '@/components/FocusCard';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { FEW, ios, spacing, textStyle, tidyText } from '@/theme';
import { autoPlayOn } from '@/lib/autoPlay';
import { curly } from '@/lib/definition';
import { isRealWordForm } from '@/lib/wordForm';
import { pinyinLine } from '@/lib/pinyinLine';
import type { WordExample } from '@/lib/types';

export default function SentenceLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, serverStateLoaded, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  const singleChar = isSingleCharacter(word);
  // 词显示出来了、就是学习位置里的那个：登记「正在学」（服务器位置重试才到、又是另一个词时不打断）
  useStudyingMark(word && word.id === session.wordId ? word.id : null);
  // 没有搭配的词跳过搭配页（同网页）
  const noPhrases = hasNoPhrases(word);
  const sizes = useFocusSizes();
  const big = (word?.examples.length ?? 0) <= FEW;
  const { previous, next, goTo } = useLearningNavigation('sentence', { skipCharacter: singleChar, skipCollocation: noPhrases });

  const tracking = useComprehensiveTracking({
    userId,
    wordId: session.wordId ?? 1,
    moduleType: 'sentence',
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
    // 顺带补写词形（真的汉字词形才写）：服务器的学习位置只带词号时，首页「Last word」会退回示例词
    // 没有搭配的词从搭配页转过来的：这一轮本来从搭配页开始，改记为从例句页开始（同词页对单字词的做法，同网页）
    const fixEntry = noPhrases && session.entryModule === 'collocation';
    updateSession({
      module: 'sentence',
      ...(fixEntry ? { entryModule: 'sentence' } : {}),
      ...(word && isRealWordForm(word.hanzi) ? { word: word.hanzi } : {}),
    });
  }, [hydrated, restored, serverStateLoaded, session.wordId, word?.id, noPhrases, session.entryModule, updateSession, word?.hanzi]);

  const handleNavigate = (direction: 'previous' | 'next') => {
    const target = direction === 'previous' ? previous : next;
    // 词还没取到时不翻页（同网页）：这时还不知道有没有字页、搭配页，会翻到没有的那一页再弹回来
    if (!target || !word) return;
    tracking.trackEvent('module_navigate', 'sentence', { direction, to: target.key });
    goTo(target.key);
  };

  const audio = (e: WordExample, i: number) => (
    <AudioPlayer
      text={e.sentence}
      audioUrl={e.audio || undefined}
      language="zh-CN"
      variant={big ? 'circle' : 'plain'}
      label={`Play sentence ${i + 1}`}
      autoPlay={i === 0 && autoPlayOn()}
    />
  );

  return (
    <LearningScreen
      title={word?.hanzi ? `${word.hanzi} in a sentence` : undefined}
      module="sentence"
      entry={session.entryModule}
      skipCharacter={singleChar}
      skipCollocation={noPhrases}
      reviewMode={Boolean(session.reviewMode)}
      word={word}
      status={!hydrated || loading || (!session.wordId && !restored) ? 'loading' : !session.wordId ? 'empty' : error || !word ? 'error' : 'ready'}
      loadingText="Loading example sentences…"
      errorTitle="Couldn’t load the example sentences"
      continueLabel="Start practice"
      onRetry={refresh}
      onPrevious={() => handleNavigate('previous')}
      onNext={() => handleNavigate('next')}
      onStepSelect={key => {
        tracking.trackEvent('step_progress', 'sentence', { key });
        goTo(key);
      }}
    >
      {word?.examples.length === 0 && <Text style={styles.muted}>No example sentences for this word.</Text>}
      {word && word.examples.length > 0 && (big ? (
        // 只有一两条时每条一张大卡，大字居中（同网页）；进来先读第一句
        <>
          {word.examples.map((e, i) => {
            const only = word.examples.length === 1;
            const size = sizes.sentence(e.sentence, only);
            return (
              <FocusCard key={i} only={only}>
                <TextWithTarget
                  text={e.sentence}
                  target={word.hanzi || session.word}
                  segmentedPinyin={e.pinyin}
                  style={[styles.sentence, styles.centered, { fontSize: size, lineHeight: Math.round(size * 1.42) }]}
                />
                {/* 素材里的拼音是「对/duì 我/wǒ」，汉字上一行已经有了，只留拼音；词之间的空格保留分词（同网页版 WordBlocks） */}
                {e.pinyin ? <Text style={[styles.pinyin, styles.lineBig, styles.pinyinBig]} {...tidyText}>{pinyinLine(e.pinyin)}</Text> : null}
                {e.translation ? <Text style={[styles.translation, styles.lineBig]} {...tidyText}>{curly(e.translation)}</Text> : null}
                <View style={styles.audioBelow}>{audio(e, i)}</View>
              </FocusCard>
            );
          })}
          {word.examples.length === 1 && <WordReminder word={word} />}
        </>
      ) : (
        <View style={styles.group}>
          {word.examples.map((e, i) => (
            <View key={i} style={[styles.row, i > 0 && styles.rowDivider]}>
              <View style={styles.rowText}>
                <TextWithTarget text={e.sentence} target={word.hanzi || session.word} segmentedPinyin={e.pinyin} style={styles.sentence} />
                {e.pinyin ? <Text style={styles.pinyin} {...tidyText}>{pinyinLine(e.pinyin)}</Text> : null}
                {e.translation ? <Text style={styles.translation} {...tidyText}>{curly(e.translation)}</Text> : null}
              </View>
              {audio(e, i)}
            </View>
          ))}
        </View>
      ))}
    </LearningScreen>
  );
}

const styles = StyleSheet.create({
  muted: { ...textStyle.note, color: ios.secondary, textAlign: 'center', marginTop: spacing['2xl'] },
  group: { backgroundColor: ios.bg, borderRadius: 16, paddingLeft: spacing.lg },
  // 发音按钮和句子第一行对齐（句子可能折几行）
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingVertical: spacing.lg, paddingRight: spacing.md },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator },
  rowText: { flex: 1, gap: 6 },
  audioBelow: { marginTop: spacing.sm },
  sentence: { fontSize: 19, color: ios.label, lineHeight: 30 },
  centered: { textAlign: 'center' },
  pinyin: { ...textStyle.note, color: ios.pinyin },
  pinyinBig: { fontSize: 18, lineHeight: 26 },
  lineBig: { fontSize: 17, lineHeight: 24, textAlign: 'center' },
  translation: { ...textStyle.note, color: ios.secondary },
});
