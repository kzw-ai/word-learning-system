// 源文件：src/hooks/useLearningNavigation.ts（网页版）。RN 版：next/router → expo-router。
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { usePathname, useRouter } from 'expo-router';
import { useLearningSession } from '@/context/LearningSessionContext';

export const moduleOrder = ['entrance', 'character', 'word', 'collocation', 'sentence', 'exercise', 'dashboard'] as const;

export const moduleRouteMap: Record<string, string> = {
  entrance: '/word-learning-entrance',
  character: '/character-learning',
  word: '/word-learning',
  collocation: '/collocation-learning',
  sentence: '/sentence-learning',
  exercise: '/exercise',
  dashboard: '/learning-dashboard',
};

/** 这几步的页面取到数据后自己记学习位置，导航时不替它们记 */
const SELF_RECORDING_MODULES = new Set(['character', 'word', 'collocation', 'sentence', 'exercise']);
const STEP_ROUTES = new Set(Array.from(SELF_RECORDING_MODULES, key => moduleRouteMap[key]));

export const moduleLabelMap: Record<string, string> = {
  entrance: 'Self-check',
  character: 'Characters',
  word: 'Word',
  collocation: 'Collocations',
  sentence: 'Sentences',
  exercise: 'Practice',
  dashboard: 'Dashboard',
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

/** 单字词（如「得」）拆不出字：字页和词页内容一样，跳过字页 */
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

/** 没有搭配的词（一百多个，多是连词、副词）：搭配页是空的，跳过，从词页直接到例句页。词还没取到时不算（同网页） */
export const hasNoPhrases = (word?: { collocations?: unknown[] } | null) =>
  Boolean(word) && (word?.collocations?.length ?? 0) === 0;

export interface NavigationOptions {
  /** 跳过字页（单字词） */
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
  const { session, serverStateLoaded, updateSession, noteUserActivity } = useLearningSession();

  const canonical = normaliseModule(currentModule);
  const order: readonly string[] = useMemo(
    () => moduleOrder.filter(key => !(skipCharacter && key === 'character') && !(skipCollocation && key === 'collocation')),
    [skipCharacter, skipCollocation]
  );

  const { previous, next } = useMemo(() => {
    // 在完整顺序里找前后最近的、没被跳过的一步。当前这一步本身被跳过时（单字词停在字页）也有上一步、下一步，
    // 以前用 order.indexOf 得到 -1，上一步、下一步都是空的，底部 Continue 点了没反应
    const fullIndex = (moduleOrder as readonly string[]).indexOf(canonical);
    const before = fullIndex < 0 ? [] : moduleOrder.slice(0, fullIndex).filter(key => order.includes(key));
    const after = fullIndex < 0 ? [] : moduleOrder.slice(fullIndex + 1).filter(key => order.includes(key));
    // 不允许从字页或单字词的词页右滑退回无参自评页，否则会丢掉当前词并破坏复习模式
    const rawPrevKey = before.length > 0 ? before[before.length - 1] : null;
    const prevKey = rawPrevKey === 'entrance' ? null : rawPrevKey;
    const nextKey = after.length > 0 ? after[0] : null;

    const toNavigationTarget = (key: string | null): NavigationTarget | null => {
      if (!key) return null;
      const path = moduleRouteMap[key];
      if (!path) return null;
      return { key, path, label: moduleLabelMap[key] ?? key };
    };

    return { previous: toNavigationTarget(prevKey), next: toNavigationTarget(nextKey) };
  }, [canonical, order]);

  const goTo = useCallback((targetKey: string) => {
    // 用户自己翻页（点步骤条、滑动、读屏器的点击都走这里）：回前台以后在接着学，回来的窗口结束
    noteUserActivity();
    // 没有要学的词（页面显示「回首页选词」）：步骤条、滑动都不该把人带进别的学习步骤，也不写学习位置
    if (!session.wordId) return;
    // 服务器上的学习位置还没取到时不写（恢复超时、失败都算没取到）：写了会把本地旧位置的时间刷成现在，
    // 随后到的另一台设备上的新进度就被当成旧的丢掉。目标页取到后会自己记上模块
    // 学习的五步不在这里记：目标页取到词的数据（练习页是题）、确认能学了以后自己记。在这里记的话，目标页的数据
    // 没取到（加载失败、单字词其实不学字页）时学习位置也已经变了。只有自评页、看板这种不自己记的才在这里记（同网页）
    if (serverStateLoaded && !SELF_RECORDING_MODULES.has(targetKey)) updateSession({ module: targetKey });
    const path = moduleRouteMap[targetKey];
    if (path) {
      // 学习步骤之间用 replace，栈里只保留「首页 → 当前步骤」，
      // 避免来回切把旧页面一层层压在栈里（旧页面的计时/事件 hook 还会跑）。
      router.replace(path as any);
    }
  }, [router, updateSession, session.wordId, serverStateLoaded, noteUserActivity]);

  return { current: canonical, previous, next, goTo };
};

/**
 * 服务器上更新的学习位置并了进来（另一台设备上学到了别处）：停在学习步骤页上的，跳到服务器记的那一步。
 * 不跳的话，这一页取到新词的数据后会按自己的步骤记位置并上传，把另一台设备上的进度退回去
 * （例如那边学到了例句，这边挂着的词页把它记回「词」）。自评页、首页、看板等不跟：它们不自己记步骤
 */
export const useFollowServerMove = () => {
  const router = useRouter();
  const pathname = usePathname();
  const { serverMove, settleServerMove } = useLearningSession();
  const handledRef = useRef(0);
  // 这一次跳转从哪一页出发、解除的是哪一次的守卫。路径离开出发页（到了目标页，或被别的导航带去了别处）就解除，
  // 不然用户在别处记的同词步骤会被挡到 10 秒
  const awaitingRef = useRef<{ from: string; guardId: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const finish = useCallback(() => {
    const awaiting = awaitingRef.current;
    if (!awaiting) return;
    awaitingRef.current = null;
    clearTimeout(awaiting.timer);
    settleServerMove(awaiting.guardId);
  }, [settleServerMove]);
  useEffect(() => {
    if (awaitingRef.current && pathname !== awaitingRef.current.from) finish();
  }, [pathname, finish]);
  useEffect(() => () => {
    if (awaitingRef.current) clearTimeout(awaitingRef.current.timer);
  }, []);
  useEffect(() => {
    if (!serverMove || serverMove.seq === handledRef.current) return;
    handledRef.current = serverMove.seq;
    finish();
    const { guardId } = serverMove;
    // 换到了另一个还没自评的词：去这个词的自评页（它认参数里的 wordId）。不跟的话这一页取到新词的数据，
    // 会按自己的步骤给新词记位置，跳过自评（同网页）
    const selfCheck = serverMove.selfCheck && serverMove.wordId != null;
    const path = selfCheck
      ? moduleRouteMap.entrance
      : serverMove.module ? moduleRouteMap[normaliseModule(serverMove.module)] : undefined;
    if (!STEP_ROUTES.has(pathname) || !path || path === pathname) {
      settleServerMove(guardId);
      return;
    }
    // 一直没离开（跳转没成）：守卫到点也解除，各页照常记步骤、建计时会话
    awaitingRef.current = { from: pathname, guardId, timer: setTimeout(finish, 10_000) };
    if (selfCheck) router.replace({ pathname: path, params: { wordId: String(serverMove.wordId) } } as any);
    else router.replace(path as any);
  }, [serverMove, pathname, router, settleServerMove, finish]);
};

export const FollowServerMove = () => {
  useFollowServerMove();
  return null;
};
