import { useRouter } from 'expo-router';
import PageTitle from './PageTitle';
import PrimaryButton from './PrimaryButton';
import Screen from './Screen';
import { useLearningSession } from '@/context/LearningSessionContext';

/**
 * 学习页、练习页没有要学的词时整页显示（同网页，不带上一步、下一步和步骤条：那几页也都没有词）：学习位置恢复完仍然是空的
 * （新访客、登录失效退回访客）。以前练习页会拿 1 号词顶上并写进这个身份的学习进度，四个学习页则停在报错、点「Try again」也没用
 */
export default function NoWordNotice() {
  const router = useRouter();
  const { session, updateSession } = useLearningSession();
  return (
    <Screen
      center
      footer={
        <PrimaryButton
          title="Back to home"
          onPress={() => {
            if (session.reviewMode) updateSession({ reviewMode: null });
            router.replace('/');
          }}
        />
      }
    >
      {/* 居中的两行差不多长 */}
      <PageTitle center sub={'Pick your next word from\u00a0the\u00a0home\u00a0screen.'}>{'There’s no word to\u00a0study\u00a0here\u00a0yet'}</PageTitle>
    </Screen>
  );
}
