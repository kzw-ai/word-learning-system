import { useImperativeHandle, useRef, useState, type ComponentRef, type Ref, type RefObject } from 'react';
import { Platform, Pressable, StyleSheet, Switch, TextInput, View, type ScrollView, type TextInputProps } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import NoticeLine from './NoticeLine';
import Text from './Text';
import { useShowError } from '@/hooks/useShowError';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';
import { caret, ios, latinFont, MAX_SCALE, radius, textLimit, textStyle } from '@/theme';

/**
 * 登录、注册的输入框（同网页 FormField）：白底加一圈细边（能动手的地方都是白底描边，同选择题的选项），标签在上面用灰字。
 * hint：要求写在标签右边（「At least 6 characters」）。写成占位字的话，一输入就看不到了；标签已经说了是什么，也不再用占位字重复一遍。
 * error：这一格哪里不对，写在框下面，框描红边；给了 scroll（外面滚动的那一层）的，有光标时把说明滚进来。password：右侧一个「Show / Hide」文字按钮（蓝色，能点）。
 */
export function FormField({
  label,
  hint,
  error,
  password = false,
  scroll,
  ref,
  onFocus,
  onBlur,
  ...inputProps
}: { label: string; hint?: string; error?: string | null; password?: boolean; scroll?: RefObject<ComponentRef<typeof ScrollView> | null>; ref?: Ref<ComponentRef<typeof TextInput>> } & Omit<TextInputProps, 'ref'>) {
  const [shown, setShown] = useState(false);
  const [focused, setFocused] = useState(false);
  const field = useRef<ComponentRef<typeof View>>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  useImperativeHandle(ref, () => input.current!, []);
  useShowError(field, input, scroll, Boolean(error) && focused);
  return (
    <View ref={field} style={styles.field}>
      {/* 输入框自己念标签和要求，这一行读屏时跳过，不念两遍 */}
      <View style={styles.labelRow} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={styles.label}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      {/* 出错的格子有光标时红框留着，外面再加一圈蓝：换成蓝框的话，两格都错时看着只错了一格。
          细边、粗边之间的差用外边距补上，光标进来时里面的字不挪 */}
      <View style={[styles.box, focused && styles.boxFocused, error ? styles.boxWrong : null, error && focused ? styles.boxWrongFocused : null]}>
        <TextInput
          {...caret}
          ref={input}
          style={styles.input}
          placeholderTextColor={ios.secondary}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry={password && !shown}
          maxFontSizeMultiplier={textLimit(styles.input.fontSize)}
          accessibilityLabel={hint ? `${label}, ${hint}` : label}
          onFocus={event => {
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={event => {
            setFocused(false);
            onBlur?.(event);
          }}
          {...inputProps}
        />
        {password && (
          <Pressable
            style={({ pressed }) => [styles.show, pressed && styles.pressed]}
            onPress={() => setShown(!shown)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`${shown ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          >
            <Text style={styles.showText} maxFontSizeMultiplier={MAX_SCALE.button}>{shown ? 'Hide' : 'Show'}</Text>
          </Pressable>
        )}
      </View>
      {error ? <NoticeLine>{error}</NoticeLine> : null}
    </View>
  );
}

/** 安卓的开关自己画，和网页一个样子：系统给的是旧版的小开关，关着的时候白圆钮在浅灰底上几乎看不见 */
function AndroidSwitch({ value, disabled }: { value: boolean; disabled: boolean }) {
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: withTiming(value ? 20 : 0, { duration: 160 }) }] }));
  return (
    <View style={[styles.track, value && styles.trackOn, disabled && styles.trackDisabled]}>
      <Animated.View style={[styles.thumb, thumb]} />
    </View>
  );
}

/**
 * 开关一行：文字在左、开关在右，浅灰底。整行都能点。iOS 用系统的玻璃滑块，安卓见 AndroidSwitch。
 * panel：和列表画板（ListCard）放在同一页时用一样的圆角和高度；默认的和输入框一样
 */
export function FormSwitch({
  label,
  value,
  onValueChange,
  disabled = false,
  panel = false,
}: {
  label: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
  panel?: boolean;
}) {
  if (Platform.OS === 'android') {
    return (
      <Pressable
        style={[styles.switchRow, panel && styles.switchPanel]}
        onPress={() => onValueChange(!value)}
        disabled={disabled}
        accessibilityRole="switch"
        accessibilityLabel={label}
        accessibilityState={{ checked: value, disabled }}
      >
        <Text style={styles.switchLabel}>{label}</Text>
        <AndroidSwitch value={value} disabled={disabled} />
      </Pressable>
    );
  }
  return (
    <Pressable style={[styles.switchRow, panel && styles.switchPanel]} onPress={() => onValueChange(!value)} disabled={disabled} accessible={false}>
      {/* 开关自己念这句，不念两遍 */}
      <Text style={styles.switchLabel} accessibilityElementsHidden>{label}</Text>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={{ true: ios.tint, false: ios.tertiary }}
        thumbColor={ios.surface}
        ios_backgroundColor={ios.tertiary}
        accessibilityLabel={label}
        // iOS 的 Switch 自带 alignSelf: 'flex-start'，不跟着这一行居中，比文字高 3 个点
        style={styles.switchControl}
      />
    </Pressable>
  );
}

/** 表单下面的去处：「No account yet? Sign up」，灰字里能点的那几个字是蓝色（同网页 FormLink） */
export function FormLink({ children, action, onPress, disabled = false }: { children?: string; action: string; onPress: () => void; disabled?: boolean }) {
  const guard = useCarriedTapGuard();
  return (
    <Pressable
      style={({ pressed }) => [styles.link, pressed && styles.pressed]}
      onPress={guard(onPress)}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={children ? `${children} ${action}` : action}
      accessibilityState={{ disabled }}
    >
      <Text style={styles.linkText}>
        {children ? `${children} ` : null}
        <Text style={children ? styles.linkAction : styles.linkPlain}>{action}</Text>
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  labelRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12 },
  label: { ...textStyle.note, fontWeight: '600', color: ios.secondary },
  hint: { ...textStyle.note, color: ios.secondary },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    margin: 0.5,
    borderWidth: 1.5,
    // 比选项的描边深：和白底的对比度 3.1，看得清哪里能填（同网页）
    borderColor: '#8a92aa',
    borderRadius: radius.chip,
    backgroundColor: ios.surface,
  },
  boxFocused: { margin: 0, borderWidth: 2, borderColor: ios.tint },
  boxWrong: { borderColor: ios.red },
  boxWrongFocused: { outlineWidth: 2, outlineOffset: 2, outlineColor: ios.tint, outlineStyle: 'solid' },
  input: { flex: 1, minHeight: 50, fontSize: 17, ...latinFont(400), color: ios.label, paddingHorizontal: 16 },
  show: { minHeight: 44, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  showText: { ...textStyle.note, fontWeight: '600', color: ios.tint },
  pressed: { opacity: 0.5 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    // iOS 26 的开关比以前宽：右边少留一点，「Keep me signed in for 7 days」在小屏手机上才放得进一行
    gap: 8,
    minHeight: 54,
    paddingLeft: 16,
    paddingRight: 12,
    paddingVertical: 8,
    borderRadius: radius.chip,
    backgroundColor: ios.bg,
  },
  switchPanel: { minHeight: 56, borderRadius: radius.panel },
  switchLabel: { ...textStyle.body, flex: 1 },
  track: { width: 52, height: 32, borderRadius: 16, padding: 3, backgroundColor: ios.tertiary },
  trackOn: { backgroundColor: ios.tint },
  trackDisabled: { opacity: 0.5 },
  thumb: { width: 26, height: 26, borderRadius: 13, backgroundColor: ios.surface },
  switchControl: { alignSelf: 'center' },
  link: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 16 },
  linkText: { ...textStyle.note, color: ios.secondary, textAlign: 'center' },
  linkAction: { fontWeight: '600', color: ios.tint },
  linkPlain: { fontWeight: '400' },
});
