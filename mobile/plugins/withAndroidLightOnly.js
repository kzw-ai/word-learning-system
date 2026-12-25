// 自定义 config plugin：界面只有浅色（app.json 的 userInterfaceStyle: light）。expo-system-ui 到打开页面时才告诉系统，
// 而 React Native 在那以前已经按系统的深浅色定好了底部导航栏：手机用深色、又用三个按键导航时，白色页面底下多出一条深灰。
// 在应用启动的最开头就设成浅色。
const { withMainApplication } = require('expo/config-plugins');

const IMPORT = 'import androidx.appcompat.app.AppCompatDelegate';
const CALL = 'AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_NO)';

module.exports = function withAndroidLightOnly(config) {
  return withMainApplication(config, config => {
    let source = config.modResults.contents;
    if (!source.includes(CALL)) {
      const withImport = source.replace(/^(package .+\n)/, `$1\n${IMPORT}\n`);
      const withCall = withImport.replace(/(override fun onCreate\(\) \{\n)(\s*)/, `$1$2${CALL}\n$2`);
      if (withImport === source || withCall === withImport) throw new Error('withAndroidLightOnly: MainApplication 的写法变了，没加上');
      source = withCall;
    }
    config.modResults.contents = source;
    return config;
  });
};
