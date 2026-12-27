// 自定义 config plugin：正式包用自己的签名。Expo 生成的工程里正式包用的是公开的调试签名，
// 谁都能用同一个签名做出能覆盖安装的包，不能发给别人。
// 打包时用 -PwordLearningSigning=<目录> 指明签名放在哪（目录里要有 keystore.properties，见 scripts/build_android_release.sh）；
// 不带这个参数时照旧用调试签名，别人拿到代码也能编。带了参数但文件不全就直接报错，不会悄悄换回调试签名。
const { withAppBuildGradle } = require('expo/config-plugins');

const MARK = 'wordLearningSigning';
const CONFIG = `        if (findProperty('${MARK}')) {
            release {
                def signingDir = new File(findProperty('${MARK}'))
                def signing = new Properties()
                new File(signingDir, 'keystore.properties').withInputStream { signing.load(it) }
                storeFile new File(signingDir, signing.getProperty('storeFile'))
                storePassword signing.getProperty('storePassword')
                keyAlias signing.getProperty('keyAlias')
                keyPassword signing.getProperty('keyPassword')
            }
        }
`;

function addReleaseSigning(source) {
  if (source.includes(MARK)) return source;
  const withConfig = source.replace(/(\n    signingConfigs \{\n        debug \{\n[\s\S]*?\n        \}\n)/, `$1${CONFIG}`);
  const withUse = withConfig.replace(
    /(\n        release \{\n(?:\s*\/\/.*\n)*\s*signingConfig )signingConfigs\.debug\n/,
    `$1findProperty('${MARK}') ? signingConfigs.release : signingConfigs.debug\n`
  );
  if (withConfig === source || withUse === withConfig) throw new Error('withAndroidReleaseSigning: build.gradle 的写法变了，没加上');
  return withUse;
}

module.exports = function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, config => {
    config.modResults.contents = addReleaseSigning(config.modResults.contents);
    return config;
  });
};
module.exports.addReleaseSigning = addReleaseSigning;
