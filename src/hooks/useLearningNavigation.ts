import { useMemo, useCallback, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { useLearningSession } from '@/src/context/LearningSessionContext';
import { useLearningContext } from '@/src/context/LearningContext';
import { rememberSlideDirection } from '@/src/hooks/useSwipeNavigation';

export const moduleOrder = ['entrance', 'character', 'word', 'collocation', 'sentence', 'exercise', 'dashboard'] as const;

export const moduleRouteMap: Record<string, string> = {
  entrance: '/word-learning-entrance',
  character: '/character-learning',
  word: '/word-learning',
  collocation: '/collocation-learning',
  sentence: '/sentence-learning',
  exercise: '/exercise',
  dashboard: '/learning-dashboard'
};

/** 这几步的页面取到数据后自己记学习位置，导航时不替它们记 */
const SELF_RECORDING_MODULES = new Set(['character', 'word', 'collocation', 'sentence', 'exercise']);
const STEP_ROUTES = new Set(Array.from(SELF_RECORDING_MODULES, key => moduleRouteMap[key]));

export const moduleLabelMap: Record<string, string> = {
  entrance: 'Self-check',
  character: 'Characters',
  word: 'Word',
  collocation: 'Phrases',
  sentence: 'Sentences',
  exercise: 'Practice',
  dashboard: 'Progress'
};

const normaliseModule = (value: string) => {
  const lower = value.toLowerCase();
  if (lower.includes('character')) return 'character';
  if (lower.includes('word')) return 'word';
  if (lower.includes('collocation')) return 'collocation';
  if (lower.includes('sentence')) return 'sentence';
  if (lower.includes('exercise')) return 'exercise';
  if (lower.includes('dashboard')) return 'dashboard';
  if (lower.includes('entrance')) return 'entrance';
  return lower;
};

export const resolveModuleLabel = (module?: string | null) => {
  if (!module) return null;
  const key = normaliseModule(module);
  return moduleLabelMap[key] ?? module;
};

/** 单字词（如「得」）：拆不出字 */
export const isSingleCharacter = (word?: { characters?: unknown[] } | null) =>
  (word?.characters?.length ?? 0) === 1;

/** 这个字有部件或一句讲解可看（一、二级的字） */
export const hasCharacterNotes = (character: { parts?: unknown[]; note?: string }) =>
  Boolean(character.parts?.length || character.note);

/** 单字词的字页和词页内容一样，跳过，从词页开始；字上有部件或讲解的（一、二级）有东西可看，照样有字页 */
export const hasNoCharacterPage = (word?: { characters?: { parts?: unknown[]; note?: string }[] } | null) =>
  isSingleCharacter(word) && !word?.characters?.some(hasCharacterNotes);

/**
 * 学习时跳过字页的：上面那些，和每个字都在以前的词里学过的（一、二级，学了「你」「好」再学「你好」）。
 * 复习时答错了要看讲解的（ReviewMaterial）不按这个，照旧整页给他看
 */
export const skipsCharacterPage = (word?: { characters?: { parts?: unknown[]; note?: string; known?: boolean }[] } | null) =>
  hasNoCharacterPage(word) || Boolean(word?.characters?.length && word.characters.every(character => character.known));

/** 没有搭配的词（一百多个，多是连词、副词）：搭配页是空的，跳过，从词页直接到例句页。词还没取到时不算 */
export const hasNoPhrases = (word?: { collocations?: unknown[] } | null) =>
  Boolean(word) && (word?.collocations?.length ?? 0) === 0;

export interface NavigationOptions {
  /** 跳过字页（没有讲解的单字词、字全学过的词，见 skipsCharacterPage） */
  skipCharacter?: boolean;
  /** 跳过搭配页（没有搭配的词） */
  skipCollocation?: boolean;
}

export interface NavigationTarget {
  key: string;
  label: string;
  path: string;
}

export const useLearningNavigation = (currentModule: string, { skipCharacter = false, skipCollocation = false }: NavigationOptions = {}) => {
  const router = useRouter();
  const { session, serverStateLoaded, updateSession } = useLearningSession();
  const { userId } = useLearningContext();
  // 跳转完成时再核对一遍：跳转途中身份变了（例如登录失效退回访客），不能把目标模块记到新身份的学习位置里
  const latestRef = useRef({ userId, serverStateLoaded, wordId: session.wordId });
  latestRef.current = { userId, serverStateLoaded, wordId: session.wordId };

  const canonical = normaliseModule(currentModule);
  const order: readonly string[] = useMemo(
    () => moduleOrder.filter(key => !(skipCharacter && key === 'character') && !(skipCollocation && key === 'collocation')),
    [skipCharacter, skipCollocation]
  );

  const { previous, next } = useMemo(() => {
    // 在完整顺序里找前后最近的、没被跳过的一步（同 App）：当前这一步本身被跳过时（没有搭配的词停在搭配页，
    // 正要转去例句页）也有上一步、下一步
    const fullIndex = (moduleOrder as readonly string[]).indexOf(canonical);
    const before = fullIndex < 0 ? [] : moduleOrder.slice(0, fullIndex).filter(key => order.includes(key));
    const after = fullIndex < 0 ? [] : moduleOrder.slice(fullIndex + 1).filter(key => order.includes(key));
    // 字页（单字词是词页）不再退回自评页（同 App）：自评页不带参数时另要一条新词推荐，复习中的词会换成别的新词、
    // 复习被打断；新词也会多记一条推荐。这一步左上角改为离开（见下面的 exit）
    const rawPrevKey = before.length > 0 ? before[before.length - 1] : null;
    const prevKey = rawPrevKey === 'entrance' ? null : rawPrevKey;
    const nextKey = after.length > 0 ? after[0] : null;

    const toNavigationTarget = (key: string | null): NavigationTarget | null => {
      if (!key) return null;
      const path = moduleRouteMap[key];
      if (!path) return null;
      return {
        key,
        path,
        label: moduleLabelMap[key] ?? key
      };
    };

    return {
      previous: toNavigationTarget(prevKey),
      next: toNavigationTarget(nextKey)
    };
  }, [canonical, order]);

  const goTo = useCallback((targetKey: string) => {
    const path = moduleRouteMap[targetKey];
    // 交回跳转结果：练习页收尾要知道跳转有没有成功，没成功（被取消、页面代码加载失败）就解开按钮
    if (!path) return Promise.resolve(false);
    // 往后翻还是往回翻：下一页据此从右侧或左侧滑入（按钮和滑动都一样）
    rememberSlideDirection(moduleOrder.indexOf(targetKey as typeof moduleOrder[number]) >= moduleOrder.indexOf(canonical as typeof moduleOrder[number]) ? 'next' : 'previous');
    // 跳成了才记学习位置：没跳成时按钮解开、人还在本页，位置却已经是目标模块的话，刷新或换设备会到错的地方。
    // 服务器上的位置还没取到、或者没有学习词时不记（同各学习页）；跳转途中换了身份或换了词也不记
    const before = latestRef.current;
    return router.push(path).then(ok => {
      const now = latestRef.current;
      // 学习的五步不在这里记：目标页取到词的数据（练习页是题）、确认能学了以后自己记。在这里记的话，目标页的数据
      // 没取到（加载失败、单字词其实不学字页）时学习位置也已经变了。只有自评页、看板这种不自己记的才在这里记
      if (ok && !SELF_RECORDING_MODULES.has(targetKey) && now.userId === before.userId && now.serverStateLoaded && now.wordId && now.wordId === before.wordId) {
        updateSession({ module: targetKey });
      }
      return ok;
    }).catch(() => false);
  }, [canonical, router, updateSession]);

  // 没有上一步时（字页、单字词的词页）左上角的按钮：复习中回复习列表，平时回首页（同 App）
  const exit: NavigationTarget = session.reviewMode
    ? { key: 'exit', label: 'Review', path: '/today-review' }
    : { key: 'exit', label: 'Home', path: '/' };
  // 离开学习步骤。同 goTo 吞掉跳转被取消、页面代码加载失败的出错（人留在本页）
  const leave = useCallback(() => router.push(exit.path).catch(() => false), [router, exit.path]);

  return {
    current: canonical,
    previous,
    next,
    exit,
    leave,
    goTo
  };
};

/**
 * 服务器上更新的学习位置并了进来（另一台设备上学到了别处）：停在学习步骤页上的，跳到服务器记的那一步。
 * 不跳的话，这一页取到新词的数据后会按自己的步骤记位置并上传，把另一台设备上的进度退回去
 * （例如那边学到了例句，这边挂着的词页把它记回「词」）。自评页、首页、看板等不跟：它们不自己记步骤
 */
export const useFollowServerMove = () => {
  const router = useRouter();
  const { serverMove, settleServerMove } = useLearningSession();
  const handledRef = useRef(0);
  useEffect(() => {
    if (!serverMove || serverMove.seq === handledRef.current) return;
    handledRef.current = serverMove.seq;
    const { guardId } = serverMove;
    // 换到了另一个还没自评的词：去这个词的自评页（它认地址里的 wordId）。不跟的话这一页取到新词的数据，
    // 会按自己的步骤给新词记位置，跳过自评
    // 学习位置被清空了（注册并号后访客名下的空位置）：回首页重新选词。留在步骤页的话，这一页没了学习词，会按兜底的
    // 默认词取题、建会话、记作答（App 的步骤页这时显示「没有学习词」）
    const cleared = serverMove.wordId == null && !serverMove.module;
    // 服务器上明确记着自评这一步（旧版本的页面退回自评页时会记 entrance）也一样带上词：不带的话自评页另要一条新词推荐
    const target = serverMove.module ? normaliseModule(serverMove.module) : null;
    const path = cleared ? '/'
      : (serverMove.selfCheck || target === 'entrance') && serverMove.wordId != null
        ? `${moduleRouteMap.entrance}?wordId=${serverMove.wordId}`
        : target ? moduleRouteMap[target] : undefined;
    if (!STEP_ROUTES.has(router.pathname) || !path || path === router.pathname) {
      settleServerMove(guardId);
      return;
    }
    // 跳完再让各页照常记步骤；跳不成（练习页有作答没存上、用户选了留下，或页面代码加载失败）就留在本页
    router.replace(path).catch(() => undefined).finally(() => settleServerMove(guardId));
  }, [serverMove, router, settleServerMove]);
};

export const FollowServerMove = () => {
  useFollowServerMove();
  return null;
};
