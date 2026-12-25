import { router } from 'expo-router';
import { useLearningSession } from '@/context/LearningSessionContext';
import { moduleRouteMap } from '@/hooks/useLearningNavigation';
import { authenticatedFetch } from '@/lib/authClient';
import type { ReviewItem } from '@/lib/types';

/** 今天到期的词；取不到为 null */
export const fetchDueWords = async (userId: string): Promise<ReviewItem[] | null> => {
  try {
    const response = await authenticatedFetch(`/api/review/user/${userId}/due?limit=200`);
    const result = await response.json();
    return response.ok && result.success && Array.isArray(result.data) ? result.data : null;
  } catch {
    return null;
  }
};

/**
 * 逐词复习一个词：设好学习位置和复习模式，从该看的那一步开始。
 * still：从 /review 的加载页过来的，直接换成那一页，不再滑一次（见 _layout.tsx）
 */
export const useWordReview = () => {
  const { updateSession } = useLearningSession();
  return (review: ReviewItem, { still = false }: { still?: boolean } = {}) => {
    updateSession({
      wordId: review.word_id,
      word: review.word,
      module: review.recommended_module,
      entryModule: review.recommended_module,
      vksLevel: undefined,
      recommendationId: null,
      reviewMode: true,
      lastUpdated: new Date().toISOString(),
    });
    const pathname = (moduleRouteMap[review.recommended_module] ?? '/word-learning') as '/word-learning';
    router.replace(still ? { pathname, params: { still: '1' } } : pathname);
  };
};
