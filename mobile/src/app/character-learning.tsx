import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import LearningScreen from '@/components/LearningScreen';
import Panel from '@/components/Panel';
import { StackedSenses } from '@/components/Senses';
import StrokeOrderAnimation from '@/components/StrokeOrderAnimation';
import Text from '@/components/Text';
import WatchAgain from '@/components/WatchAgain';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useFollowingAway, useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { GUTTER, ios, textStyle, useScale, useScreenClass } from '@/theme';
import { toneMarks } from '@/lib/pinyinLine';
import type { WordCharacter } from '@/lib/types';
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

  return (
    <LearningScreen
      title={word && isRealWordForm(word.hanzi) ? `Characters in ${word.hanzi}` : 'Characters'}
      sub={word?.characters.length ? 'Watch how each one is written.' : undefined}
      module="character"
      entry={session.entryModule}
      skipCharacter={singleChar}
      skipCollocation={noPhrases}
      reviewMode={Boolean(session.reviewMode)}
      word={word}
      status={!hydrated || loading || singleChar || (!session.wordId && !restored) ? 'loading' : !session.wordId ? 'empty' : error || !word ? 'error' : 'ready'}
      loadingText="Loading characters…"
      errorTitle="Couldn’t load the characters"
      onRetry={refresh}
      onPrevious={() => handleNavigate('previous')}
      onNext={() => handleNavigate('next')}
      onStepSelect={key => {
        tracking.trackEvent('step_progress', 'character', { key });
        goTo(key);
      }}
    >
      {word && <CharacterCards key={word.id} characters={word.characters} />}
    </LearningScreen>
  );
}

/**
 * 一个字一块画板，左边田字格写给你看，中间拼音、释义，右边发音（几块画板的喇叭在一条竖线上）。
 * 几个字依次写，写完一个再写下一个。换了词要从头播：用的地方给 key={word.id}（同网页 WordBlocks 的 CharacterCards）
 */
function CharacterCards({ characters }: { characters: WordCharacter[] }) {
  const { width, usable, short, narrow } = useScreenClass();
  const scale = useScale();
  const [playUpTo, setPlayUpTo] = useState(0);
  const [round, setRound] = useState(0);
  if (characters.length === 0) return <Text style={styles.empty}>No character breakdown for this word.</Text>;
  const pad = narrow || characters.length > 2 ? 12 : 16;
  // 田字格的边长：屏幕剩下的高度几块平分（292、272 是顶栏、标题、按钮占掉的），再给右边的文字和喇叭留出宽度
  // （词库里最长的单词放得下，不从中间断开；系统字号调大时跟着多留）
  const rowHeight = (usable - (short ? 272 : 292)) / characters.length - 12 - 2 * pad;
  const column = width - 2 * GUTTER - 2 * pad - ((narrow ? 60 : 64) + 114 * scale);
  const size = Math.round(Math.max(80, Math.min(rowHeight, column, 168)));
  return (
    <View>
      <View style={styles.cards}>
        {characters.map((item, i) => (
          <Panel key={i} style={[styles.card, { padding: pad }]}>
            <StrokeOrderAnimation
              character={item.character}
              size={size}
              bare
              autoPlay={i <= playUpTo}
              onComplete={() => setPlayUpTo(prev => Math.max(prev, i + 1))}
              round={round}
            />
            <View style={[styles.text, narrow && styles.textNarrow]}>
              {/* 读屏时由拼音这一行读出是哪个汉字 */}
              <Text style={[styles.pinyin, narrow && styles.pinyinNarrow]} accessibilityLabel={`${item.character}, ${toneMarks(item.pinyin)}`}>{toneMarks(item.pinyin)}</Text>
              {/* 十四个字母以上的单词（accomplishment）只有两个字的释义里有，小一号才放得下 */}
              <StackedSenses definition={item.definition} style={/[a-z]{14}/i.test(item.definition) ? styles.meaningSmall : styles.meaning} />
            </View>
            <AudioPlayer text={item.character} audioUrl={item.audio || undefined} language="zh-CN" variant="soft" label={`Play character ${i + 1}`} />
          </Panel>
        ))}
      </View>
      <WatchAgain style={styles.again} onPress={() => { setPlayUpTo(0); setRound(n => n + 1); }} />
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { ...textStyle.body, color: ios.secondary },
  cards: { gap: 12 },
  card: { flexDirection: 'row', alignItems: 'center' },
  text: { flex: 1, minWidth: 0, marginLeft: 14, marginRight: 6 },
  textNarrow: { marginLeft: 12, marginRight: 4 },
  pinyin: { fontSize: 26, lineHeight: 33, fontWeight: '700', marginBottom: 4 },
  pinyinNarrow: { fontSize: 22, lineHeight: 28 },
  meaning: textStyle.note,
  meaningSmall: { ...textStyle.cap, lineHeight: 18 },
  again: { alignSelf: 'center', marginTop: 12 },
});
