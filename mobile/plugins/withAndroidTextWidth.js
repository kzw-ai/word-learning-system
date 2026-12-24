// 自定义 config plugin：安卓 15 起，TextView 默认按笔画外沿算一行放不放得下（useBoundsForWidth），
// 而 React Native 量宽度时按字宽算，两边差不到一个像素，宽度由文字撑开的那一行就会把最后一个词折到第二行、裁掉
// （首页「Where you left off」只剩「Where you left」）。在主题里给所有 TextView 关掉它，两边一致。
const { AndroidConfig, withAndroidStyles } = require('expo/config-plugins');

const { assignStylesValue } = AndroidConfig.Styles;

module.exports = function withAndroidTextWidth(config) {
  return withAndroidStyles(config, config => {
    config.modResults = assignStylesValue(config.modResults, {
      add: true,
      parent: { name: 'AppTextView', parent: 'Widget.AppCompat.TextView' },
      name: 'android:useBoundsForWidth',
      value: 'false',
    });
    config.modResults = assignStylesValue(config.modResults, {
      add: true,
      parent: AndroidConfig.Styles.getAppThemeGroup(),
      name: 'android:textViewStyle',
      value: '@style/AppTextView',
    });
    return config;
  });
};
