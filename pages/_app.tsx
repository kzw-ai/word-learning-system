import React, { useEffect } from 'react';
import '../styles/globals.css';
import '../styles/mobile.css';
import '../styles/ui-font.css';
import '../styles/hanzi-font.css';
import { AppProps } from 'next/app';
import Head from 'next/head';
import UserSwitcher from '@/components/UserSwitcher';
import NetworkStatus from '@/components/NetworkStatus';
import StorageWarning from '@/components/StorageWarning';
import { LearningProvider, useLearningContext } from '@/src/context/LearningContext';
import { LearningSessionProvider, useLearningSession } from '@/src/context/LearningSessionContext';
import { FollowServerMove } from '@/src/hooks/useLearningNavigation';
import { registerServiceWorker } from '@/src/lib/serviceWorker';
import { useViewportHeight } from '@/src/hooks/useMobileOptimization';
import { useStageScroll } from '@/src/hooks/useStageScroll';
import { startInAppHistory } from '@/src/lib/inAppHistory';
import { APP_SHELL_ID } from '@/src/lib/appShell';
import { unlockAutoPlayOnFirstTap } from '@/src/lib/autoPlay';
import { deliverReviewAnswers } from '@/src/lib/reviewRound';

// 浏览器标签页、收藏、历史记录里显示的名字；换页时读屏器也念它。不写的话标签页上只有网址
const PAGE_TITLES: Record<string, string> = {
  '/word-learning-entrance': 'Self-check',
  '/character-learning': 'Characters',
  '/word-learning': 'Word',
  '/collocation-learning': 'Phrases',
  '/sentence-learning': 'Sentences',
  '/exercise': 'Practice',
  '/learning-dashboard': 'Progress',
  '/today-review': 'Review',
  '/review': 'Review',
  '/settings': 'Settings',
  '/confusable-words': 'Easily confused words',
  '/login': 'Sign in',
  '/register': 'Sign up',
  '/privacy': 'Privacy policy',
  '/licenses': 'Third-party licenses',
  '/delete-account': 'Delete your account and data',
  '/delete-data': 'Delete your learning data',
  '/404': 'Page not found',
};
const APP_TITLE = 'Zici';
/** 这几页的标题前面带上正在学的词：几个标签页、历史记录里分得清是哪个词。
 * 练习页不带：听音选词、看英文选词、选搭配的答案就是它 */
const STUDY_PAGES = ['/character-learning', '/word-learning', '/collocation-learning', '/sentence-learning'];

const PageTitle = ({ pathname }: { pathname: string }) => {
  const { session } = useLearningSession();
  const word = STUDY_PAGES.includes(pathname) ? session.word : null;
  const parts = [word, PAGE_TITLES[pathname], APP_TITLE].filter(Boolean);
  return <Head><title>{parts.length > 1 ? parts.join(' · ') : `${APP_TITLE}: Learn Chinese Words`}</title></Head>;
};

/** 混合复习里没交上的作答（断网时答的、答完马上关了页面的）：知道是谁了就补交，不用等再进复习页 */
const DeliverReviewAnswers = () => {
  const { userId } = useLearningContext();
  useEffect(() => {
    if (userId) deliverReviewAnswers(userId);
  }, [userId]);
  return null;
};

function MyApp({ Component, pageProps, router }: AppProps) {
  // 修复移动端视口高度问题
  useViewportHeight();
  useStageScroll();

  useEffect(() => {
    // 记下站内跳转新建的历史记录：之后的「返回」据此判断站内有没有上一页
    startInAppHistory();
    // 注册 Service Worker
    registerServiceWorker({
      onSuccess: () => {
        console.log('✅ PWA 已就绪，支持离线访问');
      },
      onUpdate: () => {
        console.log('🔄 检测到新版本');
      },
      onError: (error) => {
        console.error('❌ Service Worker 注册失败:', error);
      }
    });
  }, []);

  useEffect(unlockAutoPlayOnFirstTap, []);

  return (
    <LearningProvider>
      <LearningSessionProvider>
        <PageTitle pathname={router.pathname} />
        <div className="app-stage">
          <div id={APP_SHELL_ID} className="app-shell">
            <Component {...pageProps} />
            <NetworkStatus />
            <StorageWarning />
          </div>
        </div>
        <FollowServerMove />
        <DeliverReviewAnswers />
        {/* 切换测试用户的调试工具：生产环境不显示，它会悬浮遮住各页的主按钮 */}
        {process.env.NODE_ENV !== 'production' && <UserSwitcher />}
      </LearningSessionProvider>
    </LearningProvider>
  );
}

export default MyApp;
