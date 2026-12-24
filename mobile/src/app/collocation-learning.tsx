import { router } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import { cleanCollocation } from '@/components/CollocationText';
import LearningScreen from '@/components/LearningScreen';
import Panel from '@/components/Panel';
import PhraseTiles from '@/components/PhraseTiles';
import Text from '@/components/Text';
import WordReminder from '@/components/WordReminder';
import { useWordData, type WordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useFollowingAway, useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { curly } from '@/lib/definition';
import { pinyinLine } from '@/lib/pinyinLine';
import { FEW, GUTTER, ios, pinyinStyle, textStyle, tidyText, useScreenClass } from '@/theme';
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

  return (
    <LearningScreen
      title={word && isRealWordForm(word.hanzi) ? `Phrases with ${word.hanzi}` : 'Phrases'}
      module="collocation"
      entry={session.entryModule}
      skipCharacter={singleChar}
      skipCollocation={noPhrases}
      reviewMode={Boolean(session.reviewMode)}
      word={word}
      status={!hydrated || loading || noPhrases || (!session.wordId && !restored) ? 'loading' : !session.wordId ? 'empty' : error || !word ? 'error' : 'ready'}
      loadingText="Loading phrases…"
      errorTitle="Couldn’t load the phrases"
      onRetry={refresh}
      onPrevious={() => handleNavigate('previous')}
      onNext={() => handleNavigate('next')}
      onStepSelect={key => {
        tracking.trackEvent('step_progress', 'collocation', { key });
        goTo(key);
      }}
    >
      {word && <CollocationList word={word} />}
    </LearningScreen>
  );
}

/** 四分之三的词只有一两条搭配：每条一块画板，词块放大；更多条的排成一块画板里的列表（同网页 WordBlocks 的 CollocationList） */
function CollocationList({ word }: { word: WordData }) {
  const { short, roomy, width } = useScreenClass();
  const { collocations } = word;
  if (collocations.length === 0) return <Text style={styles.empty}>No phrases for this word.</Text>;
  const few = collocations.length <= FEW;
  const pad = short ? 16 : few && roomy ? 24 : 20;
  // 6.1 英寸的 iPhone（402 宽）上用小一号的：大的一号英文多折一行，把下面的词义挤到主按钮后面
  const line = few ? (roomy && width >= 410 ? styles.lineRoomy : styles.line) : textStyle.body;
  const items = collocations.map((item, i) => {
    const body = (
      <>
        <PhraseTiles
          text={item.collocation}
          target={word.hanzi || word.pinyin}
          beside={collocations.map(other => other.collocation)}
          size={few ? 'large' : 'small'}
          room={width - GUTTER * 2 - pad * 2}
        />
        <View style={styles.below}>
          <View style={styles.text}>
            {item.pinyin ? <Text style={[line, pinyinStyle]} {...tidyText}>{pinyinLine(item.pinyin, true)}</Text> : null}
            {item.translation ? <Text style={[line, styles.meaning]} {...tidyText}>{curly(item.translation)}</Text> : null}
          </View>
          <AudioPlayer text={cleanCollocation(item.collocation)} audioUrl={item.audio || undefined} language="zh-CN" variant="soft" label={`Play phrase ${i + 1}`} />
        </View>
      </>
    );
    return few
      ? <Panel key={i} style={{ padding: pad, gap: short ? 12 : roomy ? 24 : 20 }}>{body}</Panel>
      : <View key={i} style={[styles.row, short && styles.rowShort, i > 0 && styles.divider]}>{body}</View>;
  });
  if (!few) return <Panel style={[styles.list, { paddingHorizontal: pad }]}>{items}</Panel>;
  return (
    <>
      {items}
      {roomy && <WordReminder word={word} />}
    </>
  );
}

const styles = StyleSheet.create({
  empty: { ...textStyle.body, color: ios.secondary },
  list: { paddingVertical: 4 },
  row: { paddingVertical: 16, gap: 12 },
  rowShort: { paddingVertical: 12, gap: 8 },
  divider: { borderTopWidth: 1, borderTopColor: ios.line },
  // 喇叭在画板右边，和最后一行字对齐
  below: { flexDirection: 'row', alignItems: 'flex-end', gap: 12 },
  text: { flex: 1, minWidth: 0 },
  line: textStyle.lead,
  lineRoomy: { ...textStyle.lead, fontSize: 21, lineHeight: 29 },
  meaning: { fontWeight: '600', marginTop: 2 },
});
