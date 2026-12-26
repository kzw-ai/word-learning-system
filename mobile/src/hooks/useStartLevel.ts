import { useEffect, useSyncExternalStore } from 'react';
import type { useHskLevel } from '@/hooks/useHskLevel';
import { chosenLevel, chosenLevelLoaded, subscribeChosenLevel } from '@/lib/chosenLevel';
import { onboardingLoaded, onboardingSeen, subscribeOnboarding } from '@/lib/onboarding';
import { asksLevel, levelToSave, levelToSettle, startLevel, type StartFacts, type StartInput } from '@/lib/startLevel';

/**
 * 新访客从几级学起（首页用）：规则和说明见 lib/startLevel.ts 的 startLevel。
 * settle 在关掉开头说明、点开始时调；unsure 时点了开始要等一等（facts.looked 为真以后再走）；
 * asks：要自动弹出开头说明、先问会多少中文（见 useIntro）
 */
export const useStartLevel = (userId: string, hsk: ReturnType<typeof useHskLevel>, facts: StartFacts) => {
  const chosen = useSyncExternalStore(subscribeChosenLevel, chosenLevel, chosenLevel);
  const loaded = useSyncExternalStore(subscribeChosenLevel, chosenLevelLoaded, chosenLevelLoaded);
  const seenLoaded = useSyncExternalStore(subscribeOnboarding, onboardingLoaded, onboardingLoaded);
  const seen = useSyncExternalStore(subscribeOnboarding, onboardingSeen, onboardingSeen);
  const { level: saved, levelKnown, levelUnsaved, pickLevel, overview } = hsk;
  const input: StartInput = { ...facts, userId, saved, levelKnown, stats: overview?.overallProgress ?? null, chosen, seen, loaded: loaded && seenLoaded };
  const start = startLevel(input);

  const { isNewLearner } = facts;
  const ready = input.loaded;
  useEffect(() => {
    const next = levelToSave(input, start);
    if (next !== null) pickLevel(next);
    // 只在认出是新来的、统计取回来的那一刻
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNewLearner, overview, ready]);

  /** 关掉开头说明、点开始时：还没定的按一级（或访客时答的）存，没存上的再存一次 */
  const settle = () => {
    const next = levelToSettle(input, start, levelUnsaved);
    if (next !== null) pickLevel(next);
  };

  // loaded 为假时（刚打开的头几毫秒）还不知道他选过几级，level 不可信：标题和大画板先空着，不闪一下四级
  return { level: start.level, loaded: input.loaded, undecided: start.undecided, unsure: start.unsure, pending: start.pending, asks: asksLevel(input), settle };
};
