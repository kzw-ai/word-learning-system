import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type PressableProps, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import Animated, { ZoomIn } from 'react-native-reanimated';
import Icon from './Icon';
import { RIGHT, TARGET, WRONG } from './PhraseTiles';
import Text from './Text';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { hapticSelection } from '@/lib/haptics';
import { hasHanzi, ios, radius, textStyle, tidyText, useScale, useScreenClass } from '@/theme';

/** tried：选择题第一次选错的那一项，不能再选，正确答案还没揭晓；dimmed：揭晓以后没选的那几项 */
export type OptionState = 'idle' | 'picked' | 'right' | 'wrong' | 'tried' | 'dimmed';

// 选中和答完以后字还是黑的，颜色只在底、圈和勾叉上：汉字染了色认得更慢
const LOOK = {
  idle: { backgroundColor: ios.surface, borderColor: ios.edge, borderWidth: 1.5 },
  picked: TARGET,
  right: RIGHT,
  wrong: WRONG,
  tried: { ...WRONG, borderColor: ios.redBg },
  dimmed: { backgroundColor: ios.surface, borderColor: ios.separator, borderWidth: 1.5 },
};

/** 厚底边露出来几个点，按下去就沉几个点 */
const EDGE = 3;

/** 勾叉的大小，系统字号调大时最多放大几倍；长条右边的留白、字和勾叉的间隔 */
const MARK = 24;
const MARK_SCALE = 1.3;
const LONG_END = 14;
const LONG_GAP = 10;

/** 三个字的词：390 宽 26，360 宽 23，更窄 20（同网页） */
const tightText = (width: number) => (width >= 390 ? { fontSize: 26, lineHeight: 34 } : width >= 360 ? { fontSize: 23, lineHeight: 30 } : { fontSize: 20, lineHeight: 26 });

/**
 * 一个选项（同网页 OptionTile）：白底、描边、厚底边，和浅灰的题干分得开，一看就能按；按下沉三个点，底边消失。
 * 选中蓝圈，答对绿圈加勾，答错红圈加叉（不只靠颜色分）。
 * 默认是两列的大方块，中文黑体大字；long：选项是英文意思或四个字以上的中文时用一列的长条，字小一号。
 * tight：有三个字的词，方块里的字小一号、勾叉小一点贴着角，答完喇叭、勾叉不压在字上。
 * 每两块之间留 12（厚底边画在外面，不占位置）。用在单选里；onPress 里只管记下选了什么，触感、「用户动了」这里已经做了
 */
export default function OptionTile({ children, state = 'idle', long = false, tight = false, minHeight, selected = state === 'picked', disabled = false, trailing, markRoom = false, onPress, style, faceStyle, textStyle: ownText, drawn, ...props }: Omit<PressableProps, 'children' | 'onPress' | 'disabled' | 'style'> & {
  children: string;
  state?: OptionState;
  long?: boolean;
  tight?: boolean;
  /** 方块最小多高，不传按屏幕高矮定 */
  minHeight?: number;
  selected?: boolean;
  disabled?: boolean;
  /** 答完以后放在字右边的（发音按钮） */
  trailing?: ReactNode;
  /** 长条右边先给勾叉留好位置：答完才让出来的话，刚好一行的字会折成两行，下面几项都往下挪 */
  markRoom?: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  /** 白底那一块、里面的字另外写样式：自评的五个选项是整句话，字小、上下留白少 */
  faceStyle?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  /** 照笔画画出来的（补部件），画它不写字：还没画好是 null，空着 */
  drawn?: ReactNode;
}) {
  const { short, width } = useScreenClass();
  const noteUserActivity = useNoteUserActivity();
  const marked = state === 'right' || state === 'wrong' || state === 'tried';
  const zh = hasHanzi(children);
  const scale = Math.min(useScale(), MARK_SCALE);
  const live = state === 'idle' && !disabled;
  const height = minHeight ?? (long ? (short ? 52 : 60) : short ? 72 : 100);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={children}
      accessibilityLanguage={zh ? 'zh-CN' : undefined}
      accessibilityState={{ selected, disabled: disabled || marked || state === 'dimmed' }}
      {...props}
      disabled={disabled || marked || state === 'dimmed'}
      onPress={() => {
        noteUserActivity();
        hapticSelection();
        onPress();
      }}
      style={style}
    >
      {({ pressed }) => (
        <>
          {state === 'idle' && <View style={styles.edge} />}
          <View style={[styles.face, long ? styles.long : styles.tile, { minHeight: height }, long && markRoom && !marked && { paddingRight: LONG_END + LONG_GAP + MARK * scale }, faceStyle, LOOK[state], live && pressed && styles.down]}>
            {drawn !== undefined ? drawn : <Text
              {...(long && !zh ? tidyText : null)}
              style={[
                long ? styles.longText : styles.tileText,
                zh && (long ? styles.zhLong : short ? styles.zhTileShort : styles.zhTile),
                zh && tight && !long && tightText(width),
                ownText,
                state === 'tried' && styles.tried,
                state === 'dimmed' && styles.dimmed,
              ]}
            >
              {children}
            </Text>}
            {trailing}
            {marked && (
              <Animated.View entering={ZoomIn.springify()} style={long ? styles.markLong : tight ? styles.markTight : styles.mark}>
                <Icon name={state === 'right' ? 'correct' : 'wrong'} size={tight && !long ? 20 : MARK} maxScale={MARK_SCALE} color={state === 'right' ? ios.green : ios.red} />
              </Animated.View>
            )}
          </View>
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', left: 0, right: 0, top: radius.tile, bottom: -EDGE, borderRadius: radius.tile, backgroundColor: ios.edge },
  face: { flexGrow: 1, borderRadius: radius.tile, flexDirection: 'row', alignItems: 'center' },
  down: { transform: [{ translateY: EDGE }] },
  tile: { justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 6 },
  long: { paddingLeft: 20, paddingRight: LONG_END, paddingVertical: 10, gap: LONG_GAP },
  tileText: { ...textStyle.lead, fontWeight: '500', textAlign: 'center' },
  longText: { ...textStyle.lead, lineHeight: 25, fontWeight: '500', flex: 1 },
  zhTile: { fontSize: 30, lineHeight: 38 },
  zhTileShort: { fontSize: 26, lineHeight: 34 },
  zhLong: { fontSize: 26, lineHeight: 34 },
  tried: { color: ios.secondary },
  dimmed: { color: ios.tertiary },
  mark: { position: 'absolute', top: 8, right: 8 },
  markTight: { position: 'absolute', top: 4, right: 4 },
  markLong: { marginLeft: 'auto' },
});
