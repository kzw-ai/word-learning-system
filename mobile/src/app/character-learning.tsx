import { router } from 'expo-router';
import { useEffect } from 'react';
import LearningScreen from '@/components/LearningScreen';
import { CharacterCards } from '@/components/WordBlocks';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useFollowingAway, useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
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
