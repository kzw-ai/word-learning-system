import { useEffect, useRef, useState, type ComponentRef, type Ref } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import HandwritingPad, { type PenHandle } from '@/components/HandwritingPad';
import NoticeLine from '@/components/NoticeLine';
import Text from '@/components/Text';
import TouchFill from '@/components/TouchFill';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { focusReader } from '@/hooks/useReaderFocus';
import { noteTap, spotOf, useCarriedTap } from '@/lib/exercise/carriedTap';
import type { FillMode } from '@/lib/exercise/questions';
import type { Stroke } from '@/lib/handwriting';
import { hapticLight } from '@/lib/haptics';
import { caret, ios, MAX_SCALE, radius, textStyle, useScale, useScreenClass, zhFont } from '@/theme';

/**
 * 画板里的小按钮（撤销、清空、换输入方式）：白色小胶囊。disabled 只管样子和读屏器，点按照样交给 onPress 当场判断（同 PrimaryButton 的 decides）。
 * beside：矮屏上在手写格右边竖着排，窄一点，字可以折成两行。
 * 刚换上来的不收同一处连点的第二下：点了「Show me」它就没了，别的按钮挪到它的位置，连点两下会变成打字
 */
const ToolButton = ({ title, disabled = false, beside = false, onPress }: { title: string; disabled?: boolean; beside?: boolean; onPress: () => void }) => {
  const { narrow } = useScreenClass();
  const carried = useCarriedTap();
  // 读屏器的点击不经过触摸事件：自己告诉学习位置「用户动了」
  const noteUserActivity = useNoteUserActivity();
  return (
    <Pressable
      style={({ pressed }) => [styles.tool, narrow && styles.toolNarrow, beside && (narrow ? styles.toolBesideNarrow : styles.toolBeside), pressed && !disabled && styles.toolPressed]}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={event => {
        const spot = spotOf(event);
        if (carried(spot)) return;
        noteTap(spot);
        noteUserActivity();
        if (!disabled) hapticLight();
        onPress();
      }}
    >
      <TouchFill />
      <Text style={[styles.toolText, beside && (narrow ? styles.toolTextNarrow : styles.toolTextBeside), disabled && styles.toolTextOff]} maxFontSizeMultiplier={MAX_SCALE.button}>{title}</Text>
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
  /** 照着描：垫在手写格里的字 */
  trace?: string[] | null;
  /** 一、二级默写时：想不起来，按没写出来算，接着照着写一遍 */
  onShowMe?: () => void;
  /**
   * 一、二级：打了拼音时顺带说可以手写，初学者多半没装中文输入法，打不出来。写字题上面多一行英文、下面多一个「Show me」，
   * 矮屏上小按钮排到手写格右边，才都看得见
   */
  beginner?: boolean;
  /** 手写格和小按钮整块：矮屏上出题时滚到它露全（见 useShowWhole） */
  ref?: Ref<ComponentRef<typeof View>>;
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
export default function FillAnswer({ mode, strokes, onStrokes, onWritingChange, text, onText, onSubmit, onTypeInstead, onWriteInstead, locked, isLocked, acceptsPen, needHanzi, writeUnavailable, autoFocus, onFocusChange, inputRef, trace, onShowMe, beginner = false, ref }: FillAnswerProps) {
  const { short, narrow } = useScreenClass();
  // 系统字号调大时右边那一栏放不下这几个字，照旧排在下面
  const beside = useScale() <= 1.2 && beginner && short;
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
    // 正写着一笔时点了它：那一笔不要了，抬手时不会落到下一张干净的格子上
    const showMe = onShowMe && (() => {
      pen.current?.discard();
      onShowMe();
    });
    return (
      <View ref={ref} collapsable={false} style={[styles.area, short && styles.areaShort, beside && styles.areaBeside]}>
        <HandwritingPad ref={pen} area={area} strokes={strokes} onChange={onStrokes} disabled={locked} accepts={acceptsPen} onWritingChange={onWritingChange} trace={trace} beside={beside} />
        {/* 有没有「Show me」换一组新的：挪到它位置上的那个是刚换上来的 */}
        <View key={onShowMe ? 'recall' : 'copy'} style={beside ? [styles.toolsBeside, narrow && styles.toolsBesideNarrow] : [styles.tools, Boolean(onShowMe) && styles.toolsPaired]}>
          <ToolButton beside={beside} title="Undo" disabled={empty} onPress={unlessLocked(undo)} />
          <ToolButton beside={beside} title="Clear" disabled={empty} onPress={unlessLocked(clear)} />
          <ToolButton beside={beside} title="Type instead" disabled={locked} onPress={unlessLocked(onTypeInstead)} />
          {showMe && <ToolButton beside={beside} title="Show me" disabled={locked} onPress={unlessLocked(showMe)} />}
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.area, styles.areaType, short && styles.areaTypeShort]}>
      <TypeField text={text} onText={value => { if (!isLocked()) onText(value); }} onSubmit={onSubmit} locked={locked} autoFocus={autoFocus} onFocusChange={onFocusChange} inputRef={inputRef} />
      {/* 句子里的「write it instead」不做成能点的：嵌在字里的安卓读屏器选不中，下面就是那个按钮 */}
      {needHanzi && <NoticeLine>{beginner && !writeUnavailable ? 'Type a Chinese character, not pinyin, or write it instead.' : 'Type a Chinese character, not pinyin.'}</NoticeLine>}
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
  // 格子在左、小按钮竖着排在右边
  areaBeside: { flexDirection: 'row', gap: 8 },
  toolsBeside: { flex: 1, minWidth: 0, gap: 8 },
  toolsBesideNarrow: { gap: 4 },
  // 四个小按钮：两个一行
  toolsPaired: { maxWidth: 260 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  tool: { minHeight: 44, paddingHorizontal: 16, borderRadius: 22, backgroundColor: ios.surface, alignItems: 'center', justifyContent: 'center' },
  toolNarrow: { paddingHorizontal: 10 },
  toolBeside: { paddingHorizontal: 4 },
  toolBesideNarrow: { paddingHorizontal: 2 },
  toolPressed: { backgroundColor: ios.fill },
  toolText: { ...textStyle.note, fontWeight: '600' },
  toolTextBeside: { lineHeight: 17, textAlign: 'center' },
  toolTextNarrow: { fontSize: 13, lineHeight: 15, textAlign: 'center' },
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
