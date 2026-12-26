import type { ComponentRef, ReactNode, Ref } from 'react';
import { StyleSheet, View, type ColorValue } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import NoticeLine from '@/components/NoticeLine';
import OptionTile, { type OptionState } from '@/components/OptionTile';
import { OptionNote, spokenNote, type WrongOption } from '@/components/exercise/OptionNote';
import { hasLongOptions, isHanzi, plainOption } from '@/lib/exercise/questions';
import { spokenOption } from '@/lib/spokenOption';
import { BIG_TEXT, ios, useScale, useScreenClass } from '@/theme';

/**
 * 答完以后底栏换成更高的结果面板，选项一格都不能挪、也不能被面板盖住。画板高度跟内容走，能让的是选项一格的高度（同网页 QuestionCard 的 --opt）：
 * 屏幕减掉状态栏、底部横条、顶栏、说明、画板、留白和结果面板，剩下的两行平分，最高 100，用手点的一格不小于 56。
 * tall：题干比别的选择题高（补部件：田字格下面还有拼音和意思），选项让出来一点
 */
export const optionHeight = ({ short, usable }: { short: boolean; usable: number }, tall: boolean): number => {
  const [taken, most] = short ? (tall ? [570, 68] : [541, 72]) : tall ? [660, 100] : [653, 100];
  return Math.round(Math.min(most, Math.max(short ? 56 : 60, (usable - taken) / 2)));
};

/** 给读屏器念的对错（屏幕上靠颜色和图标） */
const VERDICT: Partial<Record<OptionState, string>> = { right: 'The correct answer', wrong: 'Your answer, not correct', tried: 'Not this one' };

/** 画出来的部件跟着选项的字变色 */
const inkOf = (state: OptionState): ColorValue => (state === 'tried' ? ios.secondary : state === 'dimmed' ? ios.tertiary : ios.label);

/**
 * 选择题的选项（同网页 OptionGrid）：两列大方块，有英文或四个字以上的排成一列。第一次选错先不揭晓，划掉那一项（eliminated）再选一次；
 * 揭晓（revealed）以后几个选项都留着，标出正确的和选错的
 */
export default function OptionGrid({ options, answer, selected, eliminated, revealed, optionAudio, wrongOf, onChoose, onPlay, draw, waiting = false, ref }: {
  options: string[];
  answer: string;
  selected: string;
  eliminated: string[];
  revealed: boolean;
  optionAudio?: Record<string, string>;
  /** 选错的那一项是什么词、什么意思，写在「再选一个」下面 */
  wrongOf: (option: string) => WrongOption | null;
  onChoose: (option: string) => void;
  /** 放了第几个选项的发音（记行为事件用） */
  onPlay?: (index: number) => void;
  /** 选项照笔画画，不写字（补部件）：没有发音。height 是选项多高，spoken 给读屏器念它是什么 */
  draw?: { glyph: (option: string, height: number, color: ColorValue) => ReactNode; spoken: (option: string) => string };
  /** 选项还没画出来：不能选，也不像能按的 */
  waiting?: boolean;
  /** 几个选项外面那层：结果面板不盖住它（见 AnswerSheet 的 clearOf） */
  ref?: Ref<ComponentRef<typeof View>>;
}) {
  const screen = useScreenClass();
  const { short, narrow } = screen;
  const height = optionHeight(screen, Boolean(draw));
  // 系统字号调大时，三个字的词和左边的喇叭在半宽的方块里放不下，也排成一列；再大，两个字的也会被喇叭和勾叉压住
  const scale = useScale();
  const fits = scale > BIG_TEXT ? 1 : scale > 1.15 ? 2 : Infinity;
  // 画出来的部件不跟系统字号变，总是两列
  const long = !draw && (hasLongOptions(options) || options.some(option => Array.from(option).length > fits));
  // 三个字的词：字小一号，答完以后喇叭、勾叉不压在字上
  const tight = !long && !draw && options.some(option => Array.from(option).length > 2);
  const wrong = eliminated.length > 0 && !revealed ? wrongOf(eliminated[eliminated.length - 1]) : null;
  const stateOf = (option: string): OptionState => {
    if (revealed && option === answer) return 'right';
    if (revealed && option === selected) return 'wrong';
    if (eliminated.includes(option)) return 'tried';
    if (revealed || waiting) return 'dimmed';
    return option === selected ? 'picked' : 'idle';
  };
  const columns = long ? 1 : 2;
  const rows = Array.from({ length: Math.ceil(options.length / columns) }, (_, r) => options.slice(r * columns, (r + 1) * columns));
  return (
    <View>
      <View ref={ref} collapsable={false} style={[styles.grid, long && short && styles.gridTight]} accessibilityRole="radiogroup">
        {rows.map((row, r) => (
          <View key={r} style={styles.row}>
            {row.map((option, i) => {
              const state = stateOf(option);
              const chosen = option === selected;
              const verdict = state === 'right' && chosen ? 'Your answer, correct' : VERDICT[state];
              const language = isHanzi(option) ? 'zh-CN' : undefined;
              // 答完才给发音（正确答案和自己选的那项）：先凭字形作答，答完再把音和形连起来
              const withAudio = language && !draw && (state === 'right' || state === 'wrong');
              return (
                <View key={i} style={styles.cell}>
                  <OptionTile
                    state={state}
                    long={long}
                    tight={tight}
                    drawn={draw?.glyph(option, height, inkOf(state))}
                    minHeight={long ? (short ? 48 : 54) : height}
                    selected={chosen}
                    disabled={revealed || waiting}
                    onPress={() => onChoose(option)}
                    style={styles.tile}
                    markRoom
                    {...spokenOption(draw ? draw.spoken(option) : option, verdict, language)}
                  >
                    {option}
                  </OptionTile>
                  {/* 和选项并列、叠在上面，不放进选项里：选项整个是一个读屏元素，里面的按钮点不到 */}
                  {withAudio && (
                    <View style={[styles.audio, long ? styles.audioLong : (narrow || tight) && styles.audioNarrow]}>
                      <AudioPlayer
                        text={plainOption(option)}
                        audioUrl={optionAudio?.[option]}
                        language="zh-CN"
                        label={state === 'right' ? 'Play the correct answer' : 'Play your answer'}
                        onPlay={() => onPlay?.(r * columns + i)}
                      />
                    </View>
                  )}
                </View>
              );
            })}
            {row.length < columns && <View style={styles.cell} />}
          </View>
        ))}
      </View>
      {eliminated.length > 0 && !revealed && (
        <NoticeLine style={styles.notice} detail={wrong && <OptionNote option={wrong} />} detailLabel={wrong ? spokenNote(wrong) : undefined}>Not quite. Try another one.</NoticeLine>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { gap: 12 },
  gridTight: { gap: 10 },
  row: { flexDirection: 'row', gap: 12 },
  cell: { flex: 1, minWidth: 0 },
  tile: { flex: 1 },
  // 上下居中；只有喇叭自己收点按
  audio: { position: 'absolute', left: 4, top: 0, bottom: 0, justifyContent: 'center', pointerEvents: 'box-none' },
  audioNarrow: { left: 0 },
  audioLong: { left: undefined, right: 48 },
  notice: { marginTop: 16, paddingHorizontal: 4 },
});
