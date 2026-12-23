import { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View, type TextInputProps } from 'react-native';
import Icon from './Icon';
import { ios, spacing, textStyle } from '@/theme';

/**
 * 表单（登录、注册）：灰底上的白色圆角输入框（同 iOS 分组表单），标签在上方用灰字。
 * hint：要求写在标签右边（「At least 6 characters」）。写成占位字的话，一输入就看不到了。
 * password：右侧一个「Show / Hide」文字按钮（靛蓝，能点）。
 */
export function FormField({
  label,
  hint,
  password = false,
  ...inputProps
}: { label: string; hint?: string; password?: boolean } & TextInputProps) {
  const [shown, setShown] = useState(false);
  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <Text style={styles.label}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      <View style={styles.inputWrap}>
        <TextInput
          style={styles.input}
          placeholderTextColor={ios.tertiaryLabel}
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
        trackColor={{ true: ios.tint, false: '#c7c7cc' }}
        thumbColor="#ffffff"
        ios_backgroundColor="#c7c7cc"
        accessibilityLabel={label}
        // iOS 的 Switch 自带 alignSelf: 'flex-start'，不跟着这一行居中，比文字高 3 个点
        style={styles.switchControl}
      />
    </View>
  );
}

/** 出错提示：红色图标加红字（红色只表示出错）。 */
export function FormError({ message }: { message: string }) {
  return (
    <View style={styles.errorRow} accessibilityRole="alert">
      <Icon name="warning" size={17} color={ios.red} />
      <Text style={styles.errorText}>{message}</Text>
    </View>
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
  switchControl: { alignSelf: 'center' },
  switchLabel: { ...textStyle.callout, color: ios.label, flex: 1 },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingHorizontal: spacing.xs },
  errorText: { ...textStyle.subheadline, color: ios.red, flex: 1 },
});
