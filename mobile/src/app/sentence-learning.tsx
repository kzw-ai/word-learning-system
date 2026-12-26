import { useEffect } from 'react';
import LearningScreen from '@/components/LearningScreen';
import { ExampleList } from '@/components/WordBlocks';
import { withZh } from '@/components/Zh';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, skipsCharacterPage, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { isRealWordForm } from '@/lib/wordForm';

export default function SentenceLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, serverStateLoaded, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  // 没有讲解的单字词、字全在以前的词里学过的词没有字页（同网页）
  const noCharacterPage = skipsCharacterPage(word);
  // 词显示出来了、就是学习位置里的那个：登记「正在学」（服务器位置重试才到、又是另一个词时不打断）
  useStudyingMark(word && word.id === session.wordId ? word.id : null);
  // 没有搭配的词跳过搭配页（同网页）
  const noPhrases = hasNoPhrases(word);
  const { previous, next, goTo } = useLearningNavigation('sentence', { skipCharacter: noCharacterPage, skipCollocation: noPhrases });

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
      title={word && isRealWordForm(word.hanzi) ? withZh(`${word.hanzi} in ${count > 1 ? `${count} sentences` : 'a sentence'}`) : 'Sentences'}
      module="sentence"
      entry={session.entryModule}
      skipCharacter={noCharacterPage}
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
