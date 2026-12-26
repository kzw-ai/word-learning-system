import { deviceRecord } from '@/lib/deviceRecord';

/**
 * 第一次练习做到哪个词了（谁、哪个词）。练了一半被系统收掉、再打开，前几题的作答已经排了复习，
 * 按「有没有下次复习的时间」看就成了练过的，写字题会变成默写。网页记在 sessionStorage（刷新还在、关掉就没）；
 * App 被收掉再打开也要还在，所以存本机，练完清掉
 */
const record = deviceRecord<string>('learningSystem.firstPractice', raw => raw);

const loaded = (): Promise<void> => (record.loaded() ? Promise.resolve() : new Promise(resolve => {
  const stop = record.subscribe(() => {
    if (!record.loaded()) return;
    stop();
    resolve();
  });
}));

/** 正在第一次练这个词（以前记过、还没练完） */
export const isFirstPractice = async (owner: string): Promise<boolean> => {
  await loaded();
  return record.get() === owner;
};
export const startFirstPractice = (owner: string): void => record.set(owner);
/** 练完了。不是这一个词的不动 */
export const endFirstPractice = (owner: string): void => {
  if (record.get() === owner) record.set('');
};
