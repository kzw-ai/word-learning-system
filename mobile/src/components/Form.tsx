import { useState, type ComponentRef, type Ref } from 'react';
import { Platform, Pressable, StyleSheet, Switch, Text, TextInput, View, type TextInputProps } from 'react-native';
import NoticeLine from './NoticeLine';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';
import { caret, ios, spacing, textStyle } from '@/theme';

/**
 * 表单（登录、注册）：灰底上的白色圆角输入框（同 iOS 分组表单），标签在上方用灰字。
 * hint：要求写在标签右边（「At least 6 characters」）。写成占位字的话，一输入就看不到了；标签已经说了是什么，也不再用占位字重复一遍。
 * error：这一格哪里不对，写在框下面，框描红边。password：右侧一个「Show / Hide」文字按钮（蓝色，能点）。
 */
export function FormField({
  label,
  hint,
  error,
  password = false,
  ref,
  ...inputProps
}: { label: string; hint?: string; error?: string | null; password?: boolean; ref?: Ref<ComponentRef<typeof TextInput>> } & Omit<TextInputProps, 'ref'>) {
  const [shown, setShown] = useState(false);
  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <Text style={styles.label}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      <View style={[styles.inputWrap, error ? styles.inputWrong : null]}>
        <TextInput
          {...caret}
          ref={ref}
          style={styles.input}
          placeholderTextColor={ios.secondaryLabel}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry={password && !shown}
          accessibilityLabel={hint ? `${label}, ${hint}` : label}
          {...inputProps}
        />
        {password && (
          <Pressable
            style={styles.showBtn}
            onPress={() => setShown(!shown)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={shown ? 'Hide password' : 'Show password'}
          >
            <Text style={styles.showText}>{shown ? 'Hide' : 'Show'}</Text>
          </Pressable>
        )}
      </View>
      {error ? <NoticeLine style={styles.fieldError}>{error}</NoticeLine> : null}
    </View>
  );
}

/** 开关一行（白色圆角条，文字在左、开关在右），代替勾选框。 */
export function FormSwitch({
  label,
  value,
  onValueChange,
  disabled = false,
}: {
  label: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <View style={styles.switchRow}>
      <Text style={styles.switchLabel}>{label}</Text>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        // 关着的轨道用中灰（白底上看得见；ios.fill 太浅，安卓上几乎看不出有个开关）
        // 安卓的圆钮比轨道大、有一半露在外面：白钮放在白卡片上像缺了一截，打开时用安卓惯用的主色钮配浅色轨道
        trackColor={{ true: Platform.OS === 'android' ? '#a8c1f7' : ios.tint, false: '#c7c7cc' }}
        thumbColor={Platform.OS === 'android' && value ? ios.tint : '#ffffff'}
        ios_backgroundColor="#c7c7cc"
        accessibilityLabel={label}
        // iOS 的 Switch 自带 alignSelf: 'flex-start'，不跟着这一行居中，比文字高 3 个点
        style={styles.switchControl}
      />
    </View>
  );
}

/** 表单下面的去处：「No account yet? Sign up」，灰字里能点的那几个字是蓝色（同网页 FormLink） */
export function FormLink({ children, action, onPress, disabled = false }: { children?: string; action: string; onPress: () => void; disabled?: boolean }) {
  const guard = useCarriedTapGuard();
  return (
    <Pressable
      style={({ pressed }) => [styles.link, pressed && styles.linkPressed]}
      onPress={guard(onPress)}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={children ? `${children} ${action}` : action}
      accessibilityState={{ disabled }}
    >
      <Text style={styles.linkText}>
        {children ? `${children} ` : null}
        <Text style={children ? styles.linkAction : null}>{action}</Text>
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  labelRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: spacing.md, paddingHorizontal: spacing.xs },
  label: { ...textStyle.subheadline, fontWeight: '600', color: ios.secondaryLabel },
  hint: { ...textStyle.subheadline, color: ios.secondaryLabel },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: ios.surface,
    borderRadius: 12,
    minHeight: 50,
    paddingLeft: spacing.lg,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  input: { flex: 1, minHeight: 50, fontSize: 17, color: ios.label, paddingRight: spacing.lg },
  showBtn: { minHeight: 44, paddingHorizontal: spacing.lg, alignItems: 'center', justifyContent: 'center' },
  showText: { fontSize: 15, fontWeight: '600', color: ios.tint },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: ios.surface,
    borderRadius: 12,
    minHeight: 50,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  inputWrong: { borderColor: ios.red },
  fieldError: { paddingHorizontal: spacing.xs },
  link: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.lg },
  linkPressed: { opacity: 0.5 },
  linkText: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center' },
  linkAction: { fontWeight: '600', color: ios.tint },
  switchControl: { alignSelf: 'center' },
  switchLabel: { ...textStyle.callout, color: ios.label, flex: 1 },
});
