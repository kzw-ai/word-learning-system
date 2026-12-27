import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Animated as NativeAnimated, Pressable, StyleSheet, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';
import AudioPlayer from '@/components/AudioPlayer';
import NoticeLine from '@/components/NoticeLine';
import Panel from '@/components/Panel';
import { RIGHT, WRONG } from '@/components/PhraseTiles';
import Text from '@/components/Text';
import { useShake } from '@/components/exercise/useShake';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { useReaderFocus } from '@/hooks/useReaderFocus';
import { announce } from '@/lib/announce';
import { autoPlayOn } from '@/lib/autoPlay';
import { curly } from '@/lib/definition';
import { arrangedTiles, isTile, pinyinOnTiles, placeTile, takeTile, wrongPlaces, type Slot } from '@/lib/exercise/order';
import { MARK_PULL, orderPlan, rowsHeight, splitTile, tileSizes, type TileSizes } from '@/lib/exercise/orderLayout';
import { isQuiet } from '@/lib/exercise/quiet';
import { hapticSelection } from '@/lib/haptics';
import { spokenOption } from '@/lib/spokenOption';
import type { OrderPuzzle } from '@/lib/types';
import { GUTTER, ios, MAX_SCALE, radius, textStyle, tidyText, useScale, useScreenClass, zhFont } from '@/theme';

type Look = 'idle' | 'still' | 'right' | 'wrong';
const LOOK = {
  // 能点的：白底、描边、厚底边（同 OptionTile）
  idle: { backgroundColor: ios.surface, borderColor: ios.edge, borderWidth: 1.5 },
  // 揭晓以后排对的那几块：不能再点，不要底边
  still: { backgroundColor: ios.surface },
  right: RIGHT,
  wrong: WRONG,
};
const EDGE = 3;
/** 横线离词块的下边多远 */
const LINE = 5;
/** 词块换地方时滑过去，不是一闪就没了。开着「减弱动态效果」时系统自己不滑 */
const SLIDE = LinearTransition.duration(190);
/** 一块刚挪走，手指还在原处：这一小段里又点到它（正滑着），是连点的第二下，不把它拿回来 */
const MOVED_MS = 300;

/** 词块里的字：上面拼音（考的那块先空着，占住位置），下面词和标点。标点右边空着的半格收回来，字才居中 */
function Face({ tile, pinyin, sizes: { font, small } }: { tile: string; pinyin: string | undefined; sizes: TileSizes }) {
  const [words, mark] = splitTile(tile);
  const zh = [styles.zh, { fontSize: font, lineHeight: Math.round(font * 1.25) }];
  return (
    <>
      {pinyin === undefined ? null : <Text style={[styles.pinyin, { fontSize: small, lineHeight: Math.round(small * 1.25), height: Math.round(small * 1.25) }]} allowFontScaling={false} numberOfLines={1}>{pinyin}</Text>}
      <View style={styles.words}>
        <Text style={zh} allowFontScaling={false} numberOfLines={1}>{words}</Text>
        {mark ? <Text style={[zh, { marginRight: -MARK_PULL * font }]} allowFontScaling={false}>{mark}</Text> : null}
      </View>
    </>
  );
}

/** 第一次排错以后的提示，旁边一个喇叭：放一遍整句，词块多半没学过的人能听着排（说了听不了的不放） */
function Hint({ puzzle, wrong, right, down, total, onPlay }: { puzzle: OrderPuzzle; wrong: number; right: number; down: number; total: number; onPlay?: () => void }) {
  const { short, narrow } = useScreenClass();
  // 出来的那一刻定下：渲染时不直接读模块里的变量（见移植计划第 8 节）
  const [silent] = useState(isQuiet);
  const [auto] = useState(autoPlayOn);
  const others = `The other ${right === 1 ? 'word is' : 'words are'} in the right place.`;
  const more = right > 0 && wrong > 0 && !narrow;
  // 红的都挪走以后不再说「Not quite」：已经改对了、还没点 Check 的，看着像还是不对。一块都没放时照旧
  const notice = wrong > 0 ? 'Not quite. Move the red words.' : down === total ? 'Now check it again.' : down > 0 ? 'Now fill in the rest.' : 'Not quite. Try again.';
  return (
    <View style={[styles.hint, short && styles.hintShort]}>
      <NoticeLine style={styles.hintText} detail={more && <Text style={styles.others} {...tidyText}>{others}</Text>} detailLabel={more ? others : undefined}>
        {notice}
      </NoticeLine>
      {!silent && <AudioPlayer text={puzzle.sentence} audioUrl={puzzle.audio || undefined} language="zh-CN" variant="soft" label="Play the sentence" onPlay={onPlay} autoPlay={auto} />}
    </View>
  );
}

/**
 * 连词成句（同网页 OrderCard）：上面是英文和排好的一行，下面是打乱的词块。点一块放上去，点上面的拿回来：从中间拿走的原处留一个空位，
 * 下一块先补它。不做拖动。词块上面标拼音：初学时句子里多半是没学过的词；要考的词不标，答完再标。一开始没有喇叭：考的是知不知道先后。
 * 第一次排错，只有位置不对的标红，留在原处自己改，挪开的就不红了。揭晓以后词块不能再动。
 *
 * 一块词块从头到尾是同一个，按算好的位置（orderPlan）绝对定位，上去下来只是换位置：滑得过去，读屏焦点也还在它上面
 */
export default function OrderCard({ turn, puzzle, tiles, placed, onPlace, wrongAnswer, revealed, correct, lineRef, onPlay, children }: {
  /** 第几次出题：变了就把读屏焦点移到开头 */
  turn: string;
  puzzle: OrderPuzzle;
  /** 打乱的词块 */
  tiles: string[];
  /** 排好的一行：tiles 里的第几块，或者空位 */
  placed: Slot[];
  /** 放上一块、拿回一块：照当时最新的那一行改（手机忙的时候几下点按攒在一起处理） */
  onPlace: (update: (row: Slot[]) => Slot[]) => void;
  /** 第一次排错的那个顺序；没有错过为 null */
  wrongAnswer: string[] | null;
  revealed: boolean;
  correct: boolean;
  /** 排好的那几行：结果面板不盖住它，看得见哪里排错了 */
  lineRef?: Ref<ComponentRef<typeof View>>;
  /** 听了一遍整句 */
  onPlay?: () => void;
  /** 词块下面说一声（换了一道题、少了几个词） */
  children?: ReactNode;
}) {
  const screen = useScreenClass();
  const { short, width } = screen;
  const noteUserActivity = useNoteUserActivity();
  const start = useReaderFocus(revealed ? null : turn);
  const pad = short ? 16 : 20;
  const bankRoom = width - GUTTER * 2;
  const lineRoom = bankRoom - pad * 2;

  const pinyin = pinyinOnTiles(puzzle, tiles, revealed);
  // 考的那块的拼音答完才写，宽度先算进去：揭晓时词块不挪
  const full = pinyinOnTiles(puzzle, tiles, true);
  const sizes = tileSizes(tiles, full, lineRoom, screen, useScale(MAX_SCALE.hero));
  const plan = orderPlan({ right: puzzle.tiles, rightPinyin: full && puzzle.tilePinyin, tiles, pinyin: full, placed, lineRoom, bankRoom, sizes });

  const line = placed.map(slot => (isTile(slot) ? tiles[slot] : null));
  const untouched = wrongAnswer !== null && line.join(' ') === wrongAnswer.join(' ');
  // 第一次排错的那几个位置：同一块还在那里就是红的。揭晓以后按最后排的看
  const wrongBefore = wrongAnswer && !revealed ? wrongPlaces(puzzle, wrongAnswer) : [];
  const wrongNow = revealed ? (correct ? [] : wrongPlaces(puzzle, line as string[])) : wrongBefore.filter(at => line[at] === wrongAnswer![at]);
  const nextGap = placed.findIndex(slot => !isTile(slot));
  const shake = useShake(untouched && !revealed);

  // 画板里英文折几行才知道横线、词块从哪里开始：排好以后、画到屏幕上以前量
  const box = useRef<ComponentRef<typeof View>>(null);
  const area = useRef<ComponentRef<typeof View>>(null);
  const bank = useRef<ComponentRef<typeof View>>(null);
  useImperativeHandle(lineRef, () => area.current as ComponentRef<typeof View>, []);
  const [tops, setTops] = useState<{ line: number; bank: number } | null>(null);
  const measure = () => {
    const [top, first, second] = [box, area, bank].map(({ current }) => current?.getBoundingClientRect?.().top ?? 0);
    const next = { line: first - top, bank: second - top };
    setTops(was => (was && Math.abs(was.line - next.line) < 0.5 && Math.abs(was.bank - next.bank) < 0.5 ? was : next));
  };
  useLayoutEffect(measure);

  // 排完了念一遍整句
  const whole = arrangedTiles(placed, tiles)?.join('') ?? '';
  useEffect(() => (whole ? announce(whole) : undefined), [whole]);

  const movedAt = useRef<Record<number, number>>({});
  const press = (index: number, from: 'line' | 'bank') => {
    const now = performance.now();
    if (now - (movedAt.current[index] ?? -Infinity) < MOVED_MS) return;
    movedAt.current[index] = now;
    noteUserActivity();
    hapticSelection();
    // 照点下去时它在哪办：两下排在一起处理时，第二下还是「放上去」，不会又拿回来
    onPlace(row => (from === 'bank' ? placeTile(row, index) : takeTile(row, index)));
  };

  return (
    <View style={styles.main}>
      <Text ref={start} style={[styles.title, short && styles.titleShort]} accessibilityRole="header">Put the words in order</Text>
      <View ref={box} collapsable={false}>
        <Panel style={{ padding: pad }}>
          <Text style={[styles.gist, short && styles.gistShort]} {...tidyText}>{curly(puzzle.translation)}</Text>
          <View
            ref={area}
            onLayout={measure}
            collapsable={false}
            style={[styles.area, short && styles.areaShort, { height: rowsHeight(plan.rows, sizes.height, sizes.rowGap) + LINE + EDGE }]}
          >
            {Array.from({ length: plan.rows }, (_, i) => <View key={i} style={[styles.rule, { top: (i + 1) * sizes.height + i * sizes.rowGap + LINE }]} />)}
            {placed.map((slot, at) => (isTile(slot) ? null : (
              // 空位：同题干里的空格，虚线框。下一块补的是最前面那个，蓝的
              <View
                key={slot.gap}
                accessible
                accessibilityLabel="empty place"
                style={[styles.gap, at === nextGap && styles.nextGap, { ...plan.line[at], width: plan.widths[slot.gap], height: sizes.height }]}
              />
            )))}
          </View>
        </Panel>
        <View ref={bank} onLayout={measure} collapsable={false} style={[styles.bank, short && styles.bankShort, { height: rowsHeight(plan.bankRows, sizes.height, sizes.bankRowGap) }]}>
          {/* 放上去了：原处留一个浅灰的印子，别的词块不挪地方 */}
          {!revealed && placed.map(slot => (isTile(slot) ? <View key={slot} style={[styles.print, { ...plan.bank[slot], width: plan.widths[slot], height: sizes.height }]} /> : null))}
        </View>
        {tops && tiles.map((tile, index) => {
          const at = placed.indexOf(index);
          const up = at >= 0;
          const spot = up ? { left: pad + plan.line[at].left, top: tops.line + plan.line[at].top } : { left: plan.bank[index].left, top: tops.bank + plan.bank[index].top };
          const wrong = up && wrongNow.includes(at);
          const look: Look = up && revealed && correct ? 'right' : wrong ? 'wrong' : revealed ? 'still' : 'idle';
          return (
            <Animated.View key={index} layout={SLIDE} style={[styles.tile, spot, { width: plan.widths[index], height: sizes.height }]}>
              <NativeAnimated.View style={[styles.fill, up && shake]}>
                <Pressable
                  style={styles.fill}
                  disabled={revealed}
                  // 一个字的词块不到 44 宽：旁边的空也算上，不和隔壁的重叠
                  hitSlop={{ left: 3, right: 3, top: 4, bottom: 4 }}
                  onPress={() => press(index, up ? 'line' : 'bank')}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: revealed }}
                  accessibilityHint={revealed ? undefined : up ? 'Take back' : 'Move to the sentence'}
                  {...spokenOption(tile, wrong ? 'in the wrong place' : up ? 'in the sentence' : undefined, 'zh-CN')}
                >
                  {({ pressed }) => (
                    <>
                      {look === 'idle' && <View style={styles.edge} />}
                      <View style={[styles.face, LOOK[look], look === 'idle' && pressed && styles.down]}><Face tile={tile} pinyin={pinyin?.[index]} sizes={sizes} /></View>
                    </>
                  )}
                </Pressable>
              </NativeAnimated.View>
            </Animated.View>
          );
        })}
      </View>
      {wrongAnswer && !revealed && <Hint puzzle={puzzle} wrong={wrongNow.length} right={wrongAnswer.length - wrongBefore.length} down={placed.filter(isTile).length} total={tiles.length} onPlay={onPlay} />}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  main: { flexGrow: 1 },
  // 同 QuestionCard 的说明
  title: { ...textStyle.lead, lineHeight: 26, fontWeight: '600', color: ios.secondary, marginBottom: 12 },
  titleShort: { fontSize: 17, lineHeight: 24 },
  gist: { ...textStyle.headline, fontWeight: '600' },
  gistShort: { fontSize: 20, lineHeight: 26 },
  area: { marginTop: 20 },
  areaShort: { marginTop: 16 },
  rule: { position: 'absolute', left: 0, right: 0, height: 2, backgroundColor: ios.edge },
  gap: { position: 'absolute', borderRadius: radius.chip, borderWidth: 2, borderStyle: 'dashed', borderColor: ios.blank },
  nextGap: { borderColor: ios.tint, backgroundColor: ios.tintBg },
  bank: { marginTop: 24 },
  bankShort: { marginTop: 16 },
  print: { position: 'absolute', borderRadius: radius.chip, backgroundColor: ios.bg },
  tile: { position: 'absolute' },
  fill: { flex: 1 },
  edge: { position: 'absolute', left: 0, right: 0, top: radius.chip, bottom: -EDGE, borderRadius: radius.chip, backgroundColor: ios.edge },
  face: { flex: 1, borderRadius: radius.chip, alignItems: 'center', justifyContent: 'center' },
  down: { transform: [{ translateY: EDGE }] },
  words: { flexDirection: 'row' },
  zh: { ...zhFont(500), color: ios.label },
  pinyin: { fontWeight: '500', letterSpacing: 0, color: ios.pinyin },
  hint: { marginTop: 20, flexDirection: 'row', alignItems: 'center', gap: 12 },
  hintShort: { marginTop: 12 },
  hintText: { flex: 1, minWidth: 0, paddingHorizontal: 4 },
  others: { ...textStyle.note, color: ios.secondary },
});
