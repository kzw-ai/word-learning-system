// 没有要复习的时候：分清「今天没有」「还没学过」「今天的都做完了」「晚些时候还有」
import { emptyReview } from '../reviewRound/empty';

const HOUR = 3600_000;
const utc = (millis: number) => new Date(millis).toISOString().slice(0, 19).replace('T', ' ');
beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 11, 26, 10) }));
afterEach(() => jest.useRealTimers());
const at = (hours: number) => utc(new Date(2026, 11, 26, 10).getTime() + hours * HOUR);

test('学过词、今天没有到期的：不说「还没有」，写下次哪天', () => {
  expect(emptyReview(at(48), false)).toEqual({ title: 'No reviews due today', line: 'Your next review is on Dec 28.', badge: false });
});

test('还没学过词：说学了会回到这里', () => {
  expect(emptyReview(null, false)).toEqual({ title: 'Nothing to review yet', line: 'Words you learn come back here for review.', badge: false });
});

test('今天的都做完了：给徽章；晚些时候还有的不给', () => {
  expect(emptyReview(at(24), true)).toEqual({ title: 'Reviews done for today', line: 'Your next review is tomorrow.', badge: true });
  expect(emptyReview(at(5), true)).toMatchObject({ title: 'Done for now', badge: false });
});

test('时间刚到、还没重取的那一下：不说「下次复习是现在」，也不说今天没有', () => {
  expect(emptyReview(at(-1), false)).toEqual({ title: 'Nothing to review yet', line: 'Words you learn come back here for review.', badge: false });
  expect(emptyReview(at(-1), true).line).toBe('Come back tomorrow, or learn a new word now.');
});
