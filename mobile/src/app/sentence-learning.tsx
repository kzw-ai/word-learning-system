import { Fragment, useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import LearningScreen from '@/components/LearningScreen';
import AudioPlayer from '@/components/AudioPlayer';
import PrimaryButton from '@/components/PrimaryButton';
import SecondaryButton from '@/components/SecondaryButton';
import NoWordNotice from '@/components/NoWordNotice';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { ios, pinyinColor, spacing, textStyle } from '@/theme';
import { isRealWordForm } from '@/lib/wordForm';

/**
 * 例句拼音：素材是「汉字/拼音」一词一段、中文标点前后带空格（「对/duì  ， 我/wǒ」）。
 * 去掉汉字前缀；拼音按西文排版，中文标点换成西文标点、贴住前一个音节：「duì, wǒ …」
 */
const PINYIN_PUNCT: Record<string, string> = { '，': ',', '、': ',', '。': '.', '！': '!', '？': '?', '；': ';', '：': ':' };
const cleanPinyin = (raw: string) =>
  raw
    .replace(/[\u4e00-\u9fff]+\//g, '')
    // 只换中文全角标点：半角的「.」「:」可能在数字里（20.5、8:30）
    .replace(/\s*([，、。！？；：])\s*/g, (_, p: string) => `${PINYIN_PUNCT[p]} `)
    .replace(/\s+/g, ' ')
    .trim();

/** 在例句里用淡灰底标出目标词（和搭配页 CollocationText 的样式一致） */
function HighlightedSentence({ sentence, target }: { sentence: string; target?: string | null }) {
  if (!target || !sentence.includes(target)) {
    return <Text style={styles.sentence}>{sentence}</Text>;
  }
  const chunks = sentence.split(target);
  return (
    <Text style={styles.sentence}>
      {chunks.map((chunk, i) => (
        <Fragment key={i}>
          {i > 0 && <Text style={styles.target}>{target}</Text>}
          {chunk}
        </Fragment>
      ))}
    </Text>
  );
}

export default function SentenceLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, serverStateLoaded, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  const singleChar = isSingleCharacter(word);
  // 词显示出来了、就是学习位置里的那个：登记「正在学」（服务器位置重试才到、又是另一个词时不打断）
  useStudyingMark(word && word.id === session.wordId ? word.id : null);
  const { previous, next, goTo } = useLearningNavigation('sentence', { skipCharacter: singleChar });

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
    updateSession({ module: 'sentence', ...(word && isRealWordForm(word.hanzi) ? { word: word.hanzi } : {}) });
  }, [hydrated, restored, serverStateLoaded, session.wordId, word?.id, updateSession, word?.hanzi]);

  const handleNavigate = (direction: 'previous' | 'next') => {
    const target = direction === 'previous' ? previous : next;
    if (!target) return;
    tracking.trackEvent('module_navigate', 'sentence', { direction, to: target.key });
    goTo(target.key);
  };

  const body =
    !hydrated || loading || (!session.wordId && !restored) ? (
      <Text style={styles.muted}>Loading sentences…</Text>
    ) : !session.wordId ? (
      // 学习位置恢复完还是空的：没有要学的词，回首页选词，而不是停在报错
      <NoWordNotice />
    ) : error || !word ? (
      <View style={styles.errorBox}>
        <Text style={styles.error}>Couldn’t load the word. Please try again later.</Text>
        <SecondaryButton title="Try again" onPress={refresh} />
      </View>
    ) : word.examples.length === 0 ? (
      <Text style={styles.muted}>No example sentences for this word.</Text>
    ) : (
      <>
        <View style={styles.group}>
          {word.examples.map((e, i) => (
            <View key={i} style={[styles.row, i > 0 && styles.rowDivider]}>
              <View style={styles.rowText}>
                <HighlightedSentence sentence={e.sentence} target={word.hanzi || session.word} />
                {/* 素材里的拼音是「对/duì 我/wǒ」，汉字上一行已经有了，只留拼音；词之间的空格保留分词（同网页版 WordBlocks） */}
                {e.pinyin ? <Text style={styles.pinyin}>{cleanPinyin(e.pinyin)}</Text> : null}
                {e.translation ? <Text style={styles.translation}>{e.translation}</Text> : null}
              </View>
              <AudioPlayer text={e.sentence} audioUrl={e.audio || undefined} language="zh-CN" />
            </View>
          ))}
        </View>
      </>
    );

  const footer = <PrimaryButton title="Continue" onPress={() => handleNavigate('next')} disabled={!word} />;

  return (
    <LearningScreen
      title="Sentences"
      module="sentence"
      entry={session.entryModule}
      skipCharacter={singleChar}
      reviewMode={Boolean(session.reviewMode)}
      word={word ? { hanzi: word.hanzi || session.word, pinyin: word.pinyin, audio: word.audio } : null}
      onPrevious={() => handleNavigate('previous')}
      onNext={() => handleNavigate('next')}
      onStepSelect={key => {
        tracking.trackEvent('step_progress', 'sentence', { key });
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
  // 发音按钮和句子第一行对齐（句子可能折几行）
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingVertical: spacing.lg, paddingRight: spacing.md },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator },
  rowText: { flex: 1, gap: 6 },
  sentence: { fontSize: 19, color: ios.label, lineHeight: 30 },
  target: { color: ios.label, backgroundColor: ios.fill },
  pinyin: { ...textStyle.subheadline, color: pinyinColor },
  translation: { ...textStyle.subheadline, color: ios.secondaryLabel },
});
