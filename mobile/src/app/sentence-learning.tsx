import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import { TextWithTarget } from '@/components/CollocationText';
import LearningScreen from '@/components/LearningScreen';
import Panel from '@/components/Panel';
import RubySentence from '@/components/RubySentence';
import Text from '@/components/Text';
import WordReminder from '@/components/WordReminder';
import { useWordData, type WordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { GUTTER, ios, pinyinStyle, textStyle, tidyText, useScreenClass } from '@/theme';
import { autoPlayOn } from '@/lib/autoPlay';
import { curly } from '@/lib/definition';
import { isRealWordForm } from '@/lib/wordForm';
import { pinyinLine } from '@/lib/pinyinLine';
import { markTarget, rubyPinyin } from '@/lib/rubyPinyin';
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

  const count = word?.examples.length ?? 0;

  return (
    <LearningScreen
      title={word && isRealWordForm(word.hanzi) ? `${word.hanzi} in ${count > 1 ? `${count} sentences` : 'a sentence'}` : 'Sentences'}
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
      {word && <ExampleList key={word.id} word={word} />}
    </LearningScreen>
  );
}

function ExampleList({ word }: { word: WordData }) {
  const { examples } = word;
  if (examples.length === 0) return <Text style={styles.empty}>No example sentences for this word.</Text>;
  const only = examples.length === 1;
  return (
    <View style={[styles.examples, only && styles.only]}>
      {examples.map((item, i) => <ExamplePanel key={i} item={item} word={word} index={i} only={only} />)}
      {only && <WordReminder word={word} />}
    </View>
  );
}

// 例句的字号和标在上面的拼音（同网页 WordBlocks）：只有几个字的 44，两行排得下；短句 36，中等 32，长句和一页两条的 27，小屏各降一档
const SHORT_SENTENCE = 14;
const sentenceSize = (length: number, only: boolean, small: boolean): [size: number, pinyin: number] => {
  if (only && length <= 9) return small ? [36, 18] : [44, 20];
  if (only && length <= SHORT_SENTENCE) return small ? [32, 18] : [36, 18];
  if (only && length <= 24) return small ? [27, 17] : [32, 18];
  // 一页两条、又是长句：矮屏上再小一点，少滚一些
  if (!only && length > 24) return small ? [23, 16] : [27, 17];
  return small ? [25, 17] : [27, 17];
};

/** 一块画板：上面是例句，细线下面是译文和喇叭 */
function ExamplePanel({ item, word, index, only }: { item: WordExample; word: WordData; index: number; only: boolean }) {
  const { short, narrow } = useScreenClass();
  // 例句、译文各占多高
  const [heights, setHeights] = useState({ sentence: 0, translation: 0 });
  const length = Array.from(item.sentence).length;
  const [size, pinyinSize] = sentenceSize(length, only, short || narrow);
  const words = item.pinyin ? rubyPinyin(item.sentence, item.pinyin) : null;
  const translation = curly(item.translation ?? '');
  const padding = only ? (short ? 20 : 24) : short ? 16 : 20;
  // 只有一条的画板撑满剩下的高度，中文在中间，最多到 500；只有几个字的句子到 340，不空出一大片。字多、系统字号调大时跟着内容长
  const maxHeight = only ? Math.max(length <= SHORT_SENTENCE ? 340 : 500, heights.sentence + heights.translation + padding * 2) : undefined;
  return (
    <Panel style={[only && styles.grow, { maxHeight }]}>
      <View style={[styles.sentence, only && styles.sentenceOnly, { paddingVertical: padding }]}>
        <View onLayout={({ nativeEvent: { layout } }) => setHeights(now => ({ ...now, sentence: layout.height }))}>
          {words ? (
            <RubySentence words={markTarget(words, word.hanzi, word.pinyin)} sentence={item.sentence} size={size} pinyinSize={pinyinSize} />
          ) : (
            // 汉字和拼音对不齐：退回中文一段、拼音一行
            <>
              <TextWithTarget text={item.sentence} target={word.hanzi} segmentedPinyin={item.pinyin} style={[styles.plain, { fontSize: size, lineHeight: Math.round(size * 1.45) }]} />
              {item.pinyin ? <Text style={styles.plainPinyin} {...tidyText}>{pinyinLine(item.pinyin)}</Text> : null}
            </>
          )}
        </View>
      </View>
      <View
        style={[styles.translation, { paddingVertical: only ? (short ? 16 : 20) : short ? 12 : 14 }]}
        onLayout={({ nativeEvent: { layout } }) => setHeights(now => ({ ...now, translation: layout.height }))}
      >
        <Text style={[styles.english, only && translation.length <= 90 && styles.englishBig]} {...tidyText}>{translation}</Text>
        {/* 这一页主角的发音是蓝色实心的，一屏只有一个：第一条的 */}
        <AudioPlayer
          text={item.sentence}
          audioUrl={item.audio || undefined}
          language="zh-CN"
          variant={index === 0 ? 'circle' : 'soft'}
          label={`Play sentence ${index + 1}`}
          autoPlay={index === 0 && autoPlayOn()}
        />
      </View>
    </Panel>
  );
}

const styles = StyleSheet.create({
  empty: { ...textStyle.body, color: ios.secondary },
  examples: { gap: 12 },
  only: { flexGrow: 1, gap: 16 },
  grow: { flexGrow: 1 },
  sentence: { paddingHorizontal: GUTTER },
  sentenceOnly: { flexGrow: 1, justifyContent: 'center' },
  plain: { fontWeight: '500' },
  plainPinyin: { fontSize: 18, lineHeight: 25, ...pinyinStyle, marginTop: 12 },
  translation: { marginHorizontal: GUTTER, borderTopWidth: 1, borderTopColor: ios.line, flexDirection: 'row', alignItems: 'center', gap: 16 },
  english: { ...textStyle.body, fontWeight: '500', flex: 1, minWidth: 0 },
  englishBig: { fontSize: 20, lineHeight: 28, letterSpacing: -0.24 },
});
