import React from 'react';
import { useRouter } from 'next/router';
import { Button } from '@/components/ui/button';
import { useLearningSession } from '@/src/context/LearningSessionContext';

/**
 * 学习页、练习页没有要学的词时整页显示（不带上一步、下一步和步骤条：那几页也都没有词）：学习位置恢复完仍然是空的（书签、直接输入地址打开，登录失效退回访客）。
 * 以前拿 1 号词「发生」顶上：练习页会把作答记进这个身份的学习进度，「发生」就进了他的复习日程（同 App）
 */
export default function NoWordNotice() {
  const router = useRouter();
  const { session, updateSession } = useLearningSession();
  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-gray-50">
      <div className="w-full max-w-[430px] h-[100dvh] modern-gradient-bg flex flex-col items-center justify-center text-center gap-4 px-8">
        <p className="text-base text-slate-600 leading-relaxed text-balance">
          There’s no word to study here yet. Pick your next word from the home screen.
        </p>
        <Button
          onClick={() => {
            if (session.reviewMode) updateSession({ reviewMode: null });
            router.push('/');
          }}
          className="h-11 px-8 rounded-2xl border-none text-white font-bold text-base bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-md shadow-indigo-500/20"
        >
          Back to home
        </Button>
      </div>
    </div>
  );
}
