import { StyleSheet } from 'react-native';
import Text from './Text';

/**
 * 夹在英文里的一个中文词（同网页 components/app/PageTitle.tsx 的 Zh）。别的词不用它也一样，汉字由 Text 自己分出来；
 * 「一」单独夹着像破折号（The character —），垫一小块淡底，看得出是一个字。放在 Text 里用
 */
export default function Zh({ children }: { children: string }) {
  return <Text style={children === '一' && styles.one} accessibilityLanguage="zh-CN">{children === '一' ? '\u2009一\u2009' : children}</Text>;
}

const styles = StyleSheet.create({
  one: { backgroundColor: 'rgba(14, 20, 51, 0.1)' },
});
