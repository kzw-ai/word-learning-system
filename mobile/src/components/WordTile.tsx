import { StyleSheet, Text, View } from 'react-native';
import { hanzi, ios, MAX_SCALE, useScale } from '@/theme';
import { glue } from '@/lib/zhText';

/** 浅灰方块里的词：楷体大字。三四个字的词分两行，字不至于太小（同网页） */
export default function WordTile({ word }: { word: string }) {
  const scale = useScale(MAX_SCALE.hero);
  const chars = Array.from(word);
  const fontSize = chars.length === 1 ? 44 : chars.length === 2 ? 32 : 26;
  // 三四个字按两个一行自己断开：交给系统折行的话，字距稍有出入就变成三行
  const lines = chars.length > 2 ? [chars.slice(0, 2).join(''), chars.slice(2).join('')] : [word];
  return (
    <View style={[styles.tile, { width: 76 * scale, height: 76 * scale }]} accessible accessibilityLabel={word} accessibilityLanguage="zh-CN">
      {lines.map((line, i) => (
        <Text
          key={i}
          style={[styles.text, { fontSize, lineHeight: Math.round(fontSize * 1.18) }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.5}
          maxFontSizeMultiplier={MAX_SCALE.hero}
        >
          {glue(line)}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { borderRadius: 16, backgroundColor: ios.groupedBg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  text: { color: ios.label, ...hanzi },
});
