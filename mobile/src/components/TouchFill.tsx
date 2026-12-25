import { Platform, StyleSheet, View } from 'react-native';

/**
 * 停用着也要收点按的按钮里垫一层铺满的（点按交给 onPress 当场判断，见 PrimaryButton 的 decides）：
 * 安卓上停用的按钮自己收不到点击，只有里面的东西收得到，不垫的话只有点在字上才算
 */
export default function TouchFill() {
  return Platform.OS === 'android' ? <View style={StyleSheet.absoluteFill} collapsable={false} /> : null;
}
