import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import Icon from './Icon';
import Text from './Text';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { ios, MAX_SCALE, textStyle } from '@/theme';

/** 从头再写一遍：单字页几个字一起重来，词页的单字词也用它（同网页 WordBlocks 的 WatchAgain）。配合 StrokeOrderAnimation 的 round */
export default function WatchAgain({ onPress, style }: { onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const noteUserActivity = useNoteUserActivity();
  return (
    <Pressable
      style={({ pressed }) => [styles.button, style, pressed && styles.pressed]}
      onPress={() => {
        noteUserActivity();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel="Watch again"
    >
      <Icon name="replay" size={17} color={ios.tint} />
      <Text style={styles.text} maxFontSizeMultiplier={MAX_SCALE.button}>Watch again</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 44, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 6 },
  pressed: { opacity: 0.6 },
  text: { ...textStyle.note, fontWeight: '600', color: ios.tint },
});
