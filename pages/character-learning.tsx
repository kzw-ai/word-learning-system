import React, { useEffect, useRef } from "react";
import { useRouter } from "next/router";
import LearningScreen from '@/components/app/LearningScreen';
import { Zh } from '@/components/app/PageTitle';
import { CharacterCards } from '@/components/learning/WordBlocks';
import { useWordData } from "@/hooks/useWordData";
import { useFollowingAway, useLearningSession, useStudyingMark } from "@/src/context/LearningSessionContext";
import { hasCharacterNotes, hasNoPhrases, isSingleCharacter, skipsCharacterPage, useLearningNavigation } from "@/src/hooks/useLearningNavigation";
import { useSwipeNavigation } from "@/src/hooks/useSwipeNavigation";
import NoWordNotice from "@/components/learning/NoWordNotice";
import { useLearningContext } from "@/src/context/LearningContext";
import { useComprehensiveTracking } from "@/hooks/useTimeTracking";
import { isRealWordForm } from '@/src/lib/wordForm';

export default function Component() {
  const { session: learningSession, hydrated: sessionHydrated, restored: sessionRestored, serverStateLoaded, updateSession: updateLearningSession } =
    useLearningSession();
  const { word, loading, error, refresh: reloadWord } = useWordData({
    initialWordId: learningSession.wordId ?? undefined,
  });
  // 单字词跳过字页（字页和词页内容一样；一、二级的字有部件和讲解，不跳），字全学过的词也跳过。只看学习位置里的那个词：学习位置刚恢复成另一个词的那一帧，
  // 取回的还是上一个词，不能按它判断
  const noCharacterPage = Boolean(word && word.id === learningSession.wordId && skipsCharacterPage(word));
  // 没有搭配的词跳过搭配页
  const noPhrases = hasNoPhrases(word);
  // 词显示出来了、就是学习位置里的那个（单字词要转去词页，不算在这里学）：登记「正在学」
  useStudyingMark(word && word.id === learningSession.wordId && !noCharacterPage ? word.id : null);
  const { previous, next, exit, leave, goTo } = useLearningNavigation("character", { skipCharacter: noCharacterPage, skipCollocation: noPhrases });
  const { userId } = useLearningContext();
  const router = useRouter();

  const tracking = useComprehensiveTracking({
    userId,
    // 没有学习词时不建会话（ready 要等词取到），这个 0 不会发出去
    wordId: learningSession.wordId ?? 0,
    moduleType: 'character',
    // 从今日复习进来再学一遍记为复习（辨析页同此），和第一次学习分开
    sessionType: learningSession.reviewMode ? 'review' : 'learning',
    initialLevel: learningSession.vksLevel ?? undefined,
    recommendationId: learningSession.recommendationId ?? undefined,
    // 等服务器状态恢复完再建会话：档位与推荐可能来自另一台设备
    // 还要等词取到：取不到（出错）不建会话；单字词马上转去词页，不在字页多记一条极短的会话
    ready: sessionHydrated && sessionRestored && Boolean(word) && word?.id === learningSession.wordId && !noCharacterPage
  });
  const { pageTracking, interactionTracking, trackEvent } = tracking;

  useEffect(() => {
    pageTracking.trackPageEnter('character-learning');
    return () => {
      pageTracking.trackPageLeave('character-learning');
    };
  }, [pageTracking]);

  // 等服务器上的学习位置真的取到了再记（serverStateLoaded）：提前记会把本地旧位置的时间刷成现在，另一台设备上的
  // 新进度随后到了会因为「比本地旧」被丢掉。没有学习词（页面显示的是兜底的默认词）不记
  // 这个词的数据取到了才知道是不是单字词：单字词转去词页，不记字页
  useEffect(() => {
    if (!sessionHydrated || !serverStateLoaded || !learningSession.wordId || word?.id !== learningSession.wordId || noCharacterPage) return;
    updateLearningSession({ module: "character" });
  }, [sessionHydrated, serverStateLoaded, learningSession.wordId, word?.id, noCharacterPage, updateLearningSession]);

  // 只给学习位置里的那个词补写词形：换了身份或位置以后，旧请求取回的词、兜底的默认词都不能写进学习位置；
  // 没有汉字的占位词形（没有字表的词）也不写
  useEffect(() => {
    if (serverStateLoaded && word && learningSession.wordId === word.id && isRealWordForm(word.hanzi)) {
      updateLearningSession({ wordId: word.id, word: word.hanzi });
    }
  }, [serverStateLoaded, word, learningSession.wordId, updateLearningSession]);

  // 单字词没有可拆的字，字页和词页内容一样；字全在以前的词里学过的，不再讲一遍：直接转到词页（入口页已经这样分流，这里接住推荐、复习等其他入口）。
  // 只跳不记：词页取到词的数据后自己记上 word，并把这一轮的入口从字页改成词页（进度条不显示被跳过的字页）。
  // 在这里先记的话，词页没打开成功时学习位置也已经变了
  // 服务器位置刚并进来、正要把这一页带去另一步时不跳：两次跳转会互相抢，可能停在词页而不是服务器记的那一步
  const followingAway = useFollowingAway(word?.id, 'character');
  useEffect(() => {
    // 等服务器位置恢复完（取到、失败或超时）再判断：本地旧的是单字词时提前跳走，服务器随后恢复出另一台设备上
    // 正在学的多字词，字页就被跳过了（同 App 字页）
    if (!noCharacterPage || !sessionRestored || followingAway) return;
    router.replace('/word-learning');
  }, [noCharacterPage, sessionRestored, followingAway, router]);

  const handleNavigate = (direction: "previous" | "next") => {
    const target = direction === "previous" ? previous : next;
    if (!target) return;
    interactionTracking.trackButtonClick(`navigate-${direction}`, target.label);
    trackEvent('module_navigate', 'character', { direction, to: target.key });
    goTo(target.key);
  };

  // 顶栏左边离开学习步骤，见 useLearningNavigation 的 exit
  const handleExit = () => {
    interactionTracking.trackButtonClick('navigate-exit', exit.label);
    trackEvent('module_navigate', 'character', { direction: 'exit', to: exit.path });
    void leave();
  };

  // 点上方的步骤直接跳过去
  const handleStepSelect = (key: string) => {
    interactionTracking.trackButtonClick('step-progress', key);
    trackEvent('module_navigate', 'character', { direction: 'step', to: key });
    goTo(key);
  };

  // 左滑 / → 下一步，右滑 / ← 上一步；词加载出来以后才能翻。单字词正要转去词页时也不翻（会打断那次跳转，多留一条历史）
  useSwipeNavigation(handleNavigate, Boolean(word) && !noCharacterPage);

  // 电脑上按空格听第一个字
  const firstAudio = useRef<HTMLSpanElement>(null);

  // 学习位置恢复完还是空的：没有要学的词，回首页选，不拿 1 号词顶上（同 App）
  if (sessionHydrated && sessionRestored && !learningSession.wordId) return <NoWordNotice />;

  // 学过的字收成一行（见 CharacterCards）：说一句为什么，点开能看
  const characters = word?.characters ?? [];
  const known = characters.filter((item, i) => item.known && characters.findIndex(other => other.character === item.character) === i);
  // 叠字词（妈妈）只有一块画板
  const oneRepeated = characters.length > 1 && characters.some(hasCharacterNotes) && characters.every(item => item.character === characters[0].character);

  // 单字词马上会转到词页：先显示加载中，不闪一下字页的内容
  const status = !learningSession.wordId || loading || noCharacterPage ? 'loading' : error || !word ? 'error' : 'ready';

  return (
    <LearningScreen
      title={word && isRealWordForm(word.hanzi) ? <>{isSingleCharacter(word) ? 'The character' : oneRepeated ? 'The character in' : 'Characters in'} <Zh>{word.hanzi}</Zh></> : 'Characters'}
      // 带讲解的（一、二级）不放这一句：页面上不只是看笔顺，两个字的词也正好一屏放得下
      sub={word?.characters?.length && !word.characters.some(hasCharacterNotes) && known.length === 0 ? 'Watch how each one is written.'
        : known.length === 0 ? undefined : (
          <>
            <span className="inline-block">You already know {known.map((item, i) => <React.Fragment key={i}>{i > 0 && (i === known.length - 1 ? ' and ' : ', ')}<Zh className="font-medium">{item.character}</Zh></React.Fragment>)}.</span>{' '}
            <span className="inline-block">Tap {known.length > 1 ? 'one' : 'it'} to look again.</span>
          </>
        )}
      word={word}
      audio={firstAudio}
      module="character"
      entry={learningSession.entryModule}
      skipCharacter={noCharacterPage}
      skipCollocation={noPhrases}
      exitLabel={exit.label}
      onExit={handleExit}
      onStepSelect={handleStepSelect}
      onContinue={() => handleNavigate('next')}
      status={status}
      loadingText="Loading characters…"
      errorTitle="Couldn’t load the characters"
      onRetry={reloadWord}
    >
      {word && <CharacterCards key={word.id} word={word} audio={firstAudio} foldKnown />}
    </LearningScreen>
  );
}
