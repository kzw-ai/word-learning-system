import React from 'react';
import { useRouter } from 'next/router';
import { PageTitle } from '@/components/app/PageTitle';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { useLearningSession } from '@/src/context/LearningSessionContext';

/**
 * 学习页、练习页没有要学的词时整页显示（不带上一步、下一步和步骤条：那几页也都没有词）：学习位置恢复完仍然是空的（书签、直接输入地址打开，登录失效退回访客）。
 * 以前拿 1 号词「发生」顶上：练习页会把作答记进这个身份的学习进度，「发生」就进了他的复习日程（同 App）
 */
export default function NoWordNotice() {
  const router = useRouter();
  const { session, updateSession } = useLearningSession();
  return (
    <Screen
      center
      footer={(
        <PrimaryButton
          onClick={() => {
            if (session.reviewMode) updateSession({ reviewMode: null });
            router.push('/');
          }}
        >
          Back to home
        </PrimaryButton>
      )}
    >
      <PageTitle sub="Pick your next word from the home screen.">There’s no word to study here yet</PageTitle>
    </Screen>
  );
}
