// 问过会多少中文没有（同网页 components/Onboarding.tsx 的 onboardingSeen，键名也一样）。自动弹出的开头说明看完、点了 Skip 都算；
// 自己从「How it works」点开的不算，和网页不一样（见 hooks/useIntro）
import { deviceRecord } from './deviceRecord';

const record = deviceRecord<true>('learningSystem.onboardingSeen', raw => (raw === '1' ? true : null), () => '1');

export const onboardingSeen = (): boolean => record.get() === true;
export const markOnboardingSeen = (): void => record.set(true);
export const { loaded: onboardingLoaded, subscribe: subscribeOnboarding } = record;
