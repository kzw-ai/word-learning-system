import { useEffect, useRef, useState, type ComponentRef, type Ref } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import HandwritingPad, { type PenHandle } from '@/components/HandwritingPad';
import NoticeLine from '@/components/NoticeLine';
import Text from '@/components/Text';
import TouchFill from '@/components/TouchFill';
import { focusReader } from '@/hooks/useReaderFocus';
import type { FillMode } from '@/lib/exercise/questions';
import type { Stroke } from '@/lib/handwriting';
import { hapticLight } from '@/lib/haptics';
import { caret, ios, MAX_SCALE, radius, textStyle, useScreenClass, zhFont } from '@/theme';

/** 画板里的小按钮（撤销、清空、换输入方式）：白色小胶囊。disabled 只管样子和读屏器，点按照样交给 onPress 当场判断（同 PrimaryButton 的 decides） */
const ToolButton = ({ title, disabled = false, onPress }: { title: string; disabled?: boolean; onPress: () => void }) => {
  const { narrow } = useScreenClass();
  return (
    <Pressable
      style={({ pressed }) => [styles.tool, narrow && styles.toolNarrow, pressed && !disabled && styles.toolPressed]}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={() => {
        if (!disabled) hapticLight();
        onPress();
      }}
    >
      <TouchFill />
      <Text style={[styles.toolText, disabled && styles.toolTextOff]} maxFontSizeMultiplier={MAX_SCALE.button}>{title}</Text>
    </Pressable>
  );
};

interface FillAnswerProps {
  mode: FillMode;
  strokes: Stroke[];
  /** 写完一笔、撤销、清空：照当时最新的笔画改 */
  onStrokes: (update: (strokes: Stroke[]) => Stroke[]) => void;
  /** 手指在手写格上时外面不滚动 */
  onWritingChange: (writing: boolean) => void;
  text: string;
  onText: (text: string) => void;
  /** 打字时按键盘上的 Done */
  onSubmit: () => void;
  onTypeInstead: () => void;
  onWriteInstead: () => void;
  locked: boolean;
  /** 现在锁着没有，点下去的那一刻问：手机忙的时候点了 Check 又点 Undo，处理到 Undo 时屏幕上还没画成锁着 */
  isLocked: () => boolean;
  /** 锁着时手写格还收不收：点 Check 那一刻还没处理到的笔画要收进来（见 penSettled） */
  acceptsPen: () => boolean;
  /** 只打了拼音：提示要打汉字 */
  needHanzi: boolean;
  /** 笔画数据取不到、判不了手写：说明为什么改成打字 */
  writeUnavailable: boolean;
  /** 自己点了 Type instead：输入框一出来就弹出键盘 */
  autoFocus: boolean;
  onFocusChange: (focused: boolean) => void;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
}

/** 打字的框。换成手写时整个拆掉，「光标在不在里面」跟着清掉 */
function TypeField({ text, onText, onSubmit, locked, autoFocus, onFocusChange, inputRef }: Pick<FillAnswerProps, 'text' | 'onText' | 'onSubmit' | 'locked' | 'autoFocus' | 'onFocusChange' | 'inputRef'>) {
  const { short } = useScreenClass();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <TextInput
        {...caret}
        style={[styles.input, short && styles.inputShort, focused && styles.inputFocused]}
        value={text}
        ref={inputRef}
        onChangeText={onText}
        autoFocus={autoFocus}
        onFocus={() => {
          setFocused(true);
          onFocusChange(true);
        }}
        onBlur={() => {
          setFocused(false);
          onFocusChange(false);
        }}
        editable={!locked}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        maxFontSizeMultiplier={MAX_SCALE.nav}
        accessibilityLabel="Type the missing character"
        // 按 Done 不收键盘：打的是拼音时要接着打。判完分输入框撤掉，键盘跟着收起
        submitBehavior="submit"
        onSubmitEditing={onSubmit}
      />
      {/* 不用 placeholder：它按输入文字的大字号画，比题干还抢眼。光标进了框就收起：居中的光标会压在这行字上 */}
      {!text && !focused && (
        <View style={styles.placeholder} accessible={false} importantForAccessibility="no-hide-descendants">
          <Text style={styles.placeholderText}>Type here</Text>
        </View>
      )}
    </View>
  );
}

/**
 * 填字题的作答区（同网页 FillAnswer），放在题目画板里：手写格（撤销、清空），或者打字的输入框，两种随时能换。
 * 写了什么、打了什么由外面拿着；locked 是正在判分，这时不能再改：结果面板显示的笔迹、输入方式要和判的那份一致
 */
export default function FillAnswer({ mode, strokes, onStrokes, onWritingChange, text, onText, onSubmit, onTypeInstead, onWriteInstead, locked, isLocked, acceptsPen, needHanzi, writeUnavailable, autoFocus, onFocusChange, inputRef }: FillAnswerProps) {
  const { short } = useScreenClass();
  const pen = useRef<PenHandle>(null);
  const area = useRef<ComponentRef<typeof View>>(null);
  // 点 Write instead 换成手写以后按钮没了，读屏焦点会跳到左上角的关闭：移到手写格上。改成打字的不用管，光标进了输入框
  const lastMode = useRef(mode);
  useEffect(() => {
    const switched = lastMode.current !== mode;
    lastMode.current = mode;
    return switched && mode === 'write' ? focusReader(() => area.current) : undefined;
  }, [mode]);
  const unlessLocked = (run: () => void) => () => {
    if (!isLocked()) run();
  };
  if (mode === 'write') {
    const empty = locked || strokes.length === 0;
    // 「抬笔」还没处理到的那一笔就是刚写的：撤掉它，前面的不动
    const undo = () => {
      if (!pen.current?.discard()) onStrokes(now => now.slice(0, -1));
    };
    const clear = () => {
      pen.current?.discard();
      onStrokes(() => []);
    };
    return (
      <View style={[styles.area, short && styles.areaShort]}>
        <HandwritingPad ref={pen} area={area} strokes={strokes} onChange={onStrokes} disabled={locked} accepts={acceptsPen} onWritingChange={onWritingChange} />
        <View style={styles.tools}>
          <ToolButton title="Undo" disabled={empty} onPress={unlessLocked(undo)} />
          <ToolButton title="Clear" disabled={empty} onPress={unlessLocked(clear)} />
          <ToolButton title="Type instead" disabled={locked} onPress={unlessLocked(onTypeInstead)} />
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.area, styles.areaType, short && styles.areaTypeShort]}>
      <TypeField text={text} onText={value => { if (!isLocked()) onText(value); }} onSubmit={onSubmit} locked={locked} autoFocus={autoFocus} onFocusChange={onFocusChange} inputRef={inputRef} />
      {needHanzi && <NoticeLine>Type a Chinese character, not pinyin.</NoticeLine>}
      {writeUnavailable && <NoticeLine>Couldn’t check handwriting right now. Type the character instead.</NoticeLine>}
      <ToolButton title="Write instead" disabled={locked} onPress={unlessLocked(onWriteInstead)} />
    </View>
  );
}

const styles = StyleSheet.create({
  area: { flexGrow: 1, paddingTop: 16, alignItems: 'center', justifyContent: 'center', gap: 12 },
  areaShort: { paddingTop: 12 },
  areaType: { paddingTop: 24 },
  areaTypeShort: { paddingTop: 16 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  tool: { minHeight: 44, paddingHorizontal: 16, borderRadius: 22, backgroundColor: ios.surface, alignItems: 'center', justifyContent: 'center' },
  toolNarrow: { paddingHorizontal: 10 },
  toolPressed: { backgroundColor: ios.fill },
  toolText: { ...textStyle.note, fontWeight: '600' },
  // 还没落笔时点不动，字变灰
  toolTextOff: { color: ios.tertiary },
  field: { width: '100%', maxWidth: 272 },
  // 边框一直占着位置，光标进来只换颜色
  input: {
    minHeight: 88,
    paddingHorizontal: 14,
    borderRadius: radius.tile,
    borderWidth: 2,
    borderColor: ios.surface,
    backgroundColor: ios.surface,
    textAlign: 'center',
    fontSize: 40,
    ...zhFont(500),
    color: ios.label,
  },
  inputShort: { minHeight: 72 },
  inputFocused: { borderColor: ios.tint },
  placeholder: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' },
  placeholderText: { ...textStyle.body, color: ios.secondary },
});
