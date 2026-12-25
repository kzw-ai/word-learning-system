// 补传上次没存上的作答（见 lib/answerOutbox）：身份确定以后补一次，App 回到前台再补一次。
// 和练习页自己的重传重叠也没关系：服务器按会话里的 attemptId 去重，两边都按记下的顺序发。
// 混合复习的作答另有一条队列（lib/reviewRound/outbox），也在这里叫它补，之后隔多久再试由它自己定
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useLearningContext } from '@/context/LearningContext';
import { flushOutbox, onOutboxAdded, pruneOtherOutboxes, resumeOutboxMoves } from '@/lib/answerOutbox';
import { createOutboxRetryLoop } from '@/lib/outboxRetry';
import { deliverReviewAnswers } from '@/lib/reviewRound';

export default function AnswerOutboxFlusher() {
  const { userId } = useLearningContext();

  useEffect(() => {
    if (!userId) return;
    // 上次注册后没挪完的访客作答先挪给新账号（这次登录的可能就是它），再补传当前身份的；
    // 没传完的在前台隔一会儿再试（见 outboxRetry）
    const loop = createOutboxRetryLoop({
      flush: () => resumeOutboxMoves().then(() => flushOutbox(userId)),
      isActive: () => AppState.currentState === 'active',
    });
    loop.trigger();
    deliverReviewAnswers(userId);
    // 这个身份记下了新的待传作答（做题时才断网之类）：过一会儿补传一轮，传上的早已删掉、只补还没传上的
    const unsubscribe = onOutboxAdded(owner => {
      if (owner === userId) loop.nudge();
    });
    // 别的身份（注册前的访客、换下去的账号）留下的队列不会再补传：放太久的清掉
    void pruneOtherOutboxes(userId);
    const sub = AppState.addEventListener('change', state => {
      // 回前台补一次；切到后台不再定时试（回前台时会补）
      if (state === 'active') {
        loop.trigger();
        deliverReviewAnswers(userId);
      } else loop.pause();
    });
    return () => {
      loop.dispose();
      unsubscribe();
      sub.remove();
    };
  }, [userId]);

  return null;
}
