import { studyDay } from './reviewRound/plan';

/** 复习上的「今天」：清早 4 点换天，和服务器排复习的时刻一致。「今天复习过」、到期列表是哪天取的都按它比 */
export const todayReviewKey = () => studyDay(Date.now());
