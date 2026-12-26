// 开头说明看过没有（同网页 components/Onboarding.tsx 的 onboardingSeen，键名也一样）。看过、点了 Skip 都算；从「How it works」打开的也算
import { deviceRecord } from './deviceRecord';

const record = deviceRecord<true>('learningSystem.onboardingSeen', raw => (raw === '1' ? true : null), () => '1');

export const onboardingSeen = (): boolean => record.get() === true;
export const markOnboardingSeen = (): void => record.set(true);
export const { loaded: onboardingLoaded, subscribe: subscribeOnboarding } = record;
