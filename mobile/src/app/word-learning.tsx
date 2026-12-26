import { useEffect, useRef, type ComponentRef } from 'react';
import { View } from 'react-native';
import HowToWrite from '@/components/HowToWrite';
import LearningScreen from '@/components/LearningScreen';
import { CharacterBreakdown, DefinitionBlock, WordBuilds, WordHero } from '@/components/WordBlocks';
import WordNote from '@/components/WordNote';
import { useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, skipsCharacterPage, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { useScreenClass } from '@/theme';
import { isRealWordForm } from '@/lib/wordForm';

export default function WordLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, serverStateLoaded, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  // 没有讲解的单字词、字全在以前的词里学过的词没有字页（同网页）
  const noCharacterPage = skipsCharacterPage(word);
  // 词显示出来了、就是学习位置里的那个：登记「正在学」（服务器位置重试才到、又是另一个词时不打断）
  useStudyingMark(word && word.id === session.wordId ? word.id : null);
  // 没有搭配的词跳过搭配页（同网页）
  const noPhrases = hasNoPhrases(word);
  const { previous, next, goTo } = useLearningNavigation('word', { skipCharacter: noCharacterPage, skipCollocation: noPhrases });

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
    // 单字词、字全学过的词从字页转过来的：这一轮本来从字页开始，改记为从词页开始（同网页）
    const fixEntry = noCharacterPage && session.entryModule === 'character';
    updateSession({ module: 'word', ...(fixEntry ? { entryModule: 'word' } : {}) });
  }, [hydrated, restored, serverStateLoaded, session.wordId, word?.id, noCharacterPage, session.entryModule, updateSession]);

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

  const { short } = useScreenClass();
  const hero = useRef<ComponentRef<typeof View>>(null);

  return (
    <LearningScreen
      module="word"
      start={hero}
      entry={session.entryModule}
      skipCharacter={noCharacterPage}
      skipCollocation={noPhrases}
      reviewMode={Boolean(session.reviewMode)}
      word={word}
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
        <View style={{ gap: short ? 16 : 20 }}>
          <WordHero ref={hero} word={word} />
          <DefinitionBlock definition={word.definition} characters={word.characters} photo={word.photo} />
          <WordNote word={word} />
          {/* 单字词拆不出字，又跳过了字页：在这里看怎么写。有字页的（一、二级）已经在那里看过 */}
          {isSingleCharacter(word) && noCharacterPage && <HowToWrite key={word.id} character={word.hanzi} />}
          {isSingleCharacter(word) ? <WordBuilds word={word} /> : <CharacterBreakdown characters={word.characters} pinyin={word.pinyin} />}
        </View>
      )}
    </LearningScreen>
  );
}
