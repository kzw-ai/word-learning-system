// expo-secure-store 的安卓补丁（patches/expo-secure-store+<版本>.patch）：读写钥匙串改到 IO 线程上做，
// 钥匙串卡住时不再连带卡住网络请求。补丁静默失效的几种情况在这里报出来：
// 升级了版本、补丁文件名没跟上（postinstall 打不上）；模块改回用预编译的 AAR（改源码不生效）
// 项目的类型检查只带 jest 的类型（App 代码里不该出现 Node 的东西），这里只声明用到的几个
declare const __dirname: string;
type Fs = { readFileSync(file: string, encoding: 'utf8'): string; existsSync(file: string): boolean };
type Path = { resolve(...parts: string[]): string; join(...parts: string[]): string };
const fs = jest.requireActual<Fs>('fs');
const path = jest.requireActual<Path>('path');

const root = path.resolve(__dirname, '../../..');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

describe('expo-secure-store 安卓补丁', () => {
  it('装上的版本有对应的补丁文件，package.json 锁的是同一个版本', () => {
    const installed = readJson('node_modules/expo-secure-store/package.json').version;
    expect(fs.existsSync(path.join(root, `patches/expo-secure-store+${installed}.patch`))).toBe(true);
    expect(readJson('package.json').dependencies['expo-secure-store']).toBe(installed);
  });

  it('补丁只改 SecureStoreModule.kt（不能混进 android/build 下的编译产物：干净安装时会被写成空文件）', () => {
    const installed = readJson('node_modules/expo-secure-store/package.json').version;
    const patch = fs.readFileSync(path.join(root, `patches/expo-secure-store+${installed}.patch`), 'utf8');
    const files = patch.split(/\r?\n/).filter(line => line.startsWith('diff --git '));
    expect(files).toEqual([
      'diff --git a/node_modules/expo-secure-store/android/src/main/java/expo/modules/securestore/SecureStoreModule.kt b/node_modules/expo-secure-store/android/src/main/java/expo/modules/securestore/SecureStoreModule.kt',
    ]);
  });

  it('补丁已经打进源码，并且安卓构建从源码编译这个模块', () => {
    const source = fs.readFileSync(
      path.join(root, 'node_modules/expo-secure-store/android/src/main/java/expo/modules/securestore/SecureStoreModule.kt'),
      'utf8',
    );
    expect(source).toContain('storeLock.withLock { withContext(Dispatchers.IO) { block() } }');
    for (const fn of ['setValueWithKeyAsync', 'getValueWithKeyAsync', 'deleteValueWithKeyAsync']) {
      expect(source).toMatch(new RegExp(`AsyncFunction\\("${fn}"\\) Coroutine[\\s\\S]{0,200}?offSharedQueue`));
    }
    // 写盘失败（commit() 返回 false）按写入失败报给 JS：原版忽略了，会把没写上的凭证当成写上了
    expect(source).toContain('if (!saveEncryptedItem(encryptedItem, prefs, keychainAwareKey, options.requireAuthentication, options.keychainService)) {');
    expect(readJson('package.json').expo.autolinking.android.buildFromSource).toContain('expo-secure-store');
  });
});

export {};
