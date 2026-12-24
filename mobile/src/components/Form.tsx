import { useState, type ComponentRef, type Ref } from 'react';
import { Platform, Pressable, StyleSheet, Switch, TextInput, View, type TextInputProps } from 'react-native';
import NoticeLine from './NoticeLine';
import Text from './Text';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';
import { caret, ios, latinFont, MAX_SCALE, radius, textStyle } from '@/theme';

/**
 * 登录、注册的输入框（同网页 FormField）：白底加一圈细边（能动手的地方都是白底描边，同选择题的选项），标签在上面用灰字。
 * hint：要求写在标签右边（「At least 6 characters」）。写成占位字的话，一输入就看不到了；标签已经说了是什么，也不再用占位字重复一遍。
 * error：这一格哪里不对，写在框下面，框描红边。password：右侧一个「Show / Hide」文字按钮（蓝色，能点）。
 */
export function FormField({
  label,
  hint,
  error,
  password = false,
  ref,
  onFocus,
  onBlur,
  ...inputProps
}: { label: string; hint?: string; error?: string | null; password?: boolean; ref?: Ref<ComponentRef<typeof TextInput>> } & Omit<TextInputProps, 'ref'>) {
  const [shown, setShown] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <Text style={styles.label}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      {/* 出错的格子有光标时红框留着，外面再加一圈蓝：换成蓝框的话，两格都错时看着只错了一格。
          细边、粗边之间的差用外边距补上，光标进来时里面的字不挪 */}
      <View style={[styles.box, focused && styles.boxFocused, error ? styles.boxWrong : null, error && focused ? styles.boxWrongFocused : null]}>
        <TextInput
          {...caret}
          ref={ref}
          style={styles.input}
          placeholderTextColor={ios.secondary}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry={password && !shown}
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
            accessibilityLabel={shown ? 'Hide password' : 'Show password'}
          >
            <Text style={styles.showText} maxFontSizeMultiplier={MAX_SCALE.button}>{shown ? 'Hide' : 'Show'}</Text>
          </Pressable>
        )}
      </View>
      {error ? <NoticeLine>{error}</NoticeLine> : null}
    </View>
  );
}

/**
 * 开关一行：文字在左、开关在右，浅灰底。整行都能点。开关用系统的（iOS 是玻璃滑块，安卓是 Material 的）。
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
  return (
    <Pressable style={[styles.switchRow, panel && styles.switchPanel]} onPress={() => onValueChange(!value)} disabled={disabled} accessible={false}>
      <Text style={styles.switchLabel}>{label}</Text>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        // 安卓的圆钮比轨道大、有一半露在外面：打开时用安卓惯用的主色钮配浅色轨道
        trackColor={{ true: Platform.OS === 'android' ? ios.tintSoft : ios.tint, false: ios.tertiary }}
        thumbColor={Platform.OS === 'android' && value ? ios.tint : ios.surface}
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
    gap: 12,
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radius.chip,
    backgroundColor: ios.bg,
  },
  switchPanel: { minHeight: 56, borderRadius: radius.panel },
  switchLabel: { ...textStyle.body, flex: 1 },
  switchControl: { alignSelf: 'center' },
  link: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 16 },
  linkText: { ...textStyle.note, color: ios.secondary, textAlign: 'center' },
  linkAction: { fontWeight: '600', color: ios.tint },
  linkPlain: { fontWeight: '400' },
});
