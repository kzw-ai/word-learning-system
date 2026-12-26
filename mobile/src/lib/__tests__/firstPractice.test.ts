// 第一次练习做到哪个词了：被系统收掉再打开还记得，练完清掉，不影响别的词
const disk = new Map<string, string>();
/** 重新打开 App：内存里的都没了，只剩本机存着的 */
const open = (): typeof import('../exercise/firstPractice') => {
  jest.resetModules();
  jest.doMock('../storage', () => ({
    getLocalWithRetry: async (key: string) => { await new Promise(resolve => setTimeout(resolve, 5)); return disk.get(key) ?? null; },
    setLocalWithRetry: async (key: string, value: string) => { disk.set(key, value); return true; },
  }));
  return jest.requireActual('../exercise/firstPractice');
};
beforeEach(() => disk.clear());

test('练了一半被收掉再打开：还算第一次；别的词、别的人不算', async () => {
  open().startFirstPractice('guest_a:7');
  const app = open();
  expect(await app.isFirstPractice('guest_a:7')).toBe(true);
  expect(await app.isFirstPractice('guest_a:8')).toBe(false);
  expect(await app.isFirstPractice('user_b:7')).toBe(false);
});

test('练完清掉；清别的词时不动它', async () => {
  const app = open();
  app.startFirstPractice('guest_a:7');
  app.endFirstPractice('guest_a:8');
  expect(await app.isFirstPractice('guest_a:7')).toBe(true);
  app.endFirstPractice('guest_a:7');
  expect(await app.isFirstPractice('guest_a:7')).toBe(false);
  expect(await open().isFirstPractice('guest_a:7')).toBe(false);
});

test('没记过的：等本机读完才有结论', async () => {
  expect(await open().isFirstPractice('guest_a:7')).toBe(false);
});
