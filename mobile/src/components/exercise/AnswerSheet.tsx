import { useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import BriefMeaning from '@/components/BriefMeaning';
import { HandwritingThumb } from '@/components/HandwritingPad';
import Icon from '@/components/Icon';
import ResultSheet, { ResultLine } from '@/components/ResultSheet';
import StrokeOrderAnimation from '@/components/StrokeOrderAnimation';
import Text from '@/components/Text';
import type { WordData } from '@/hooks/useWordData';
import { curly, definitionPlain } from '@/lib/definition';
import { normaliseAnswer } from '@/lib/exercise/answers';
import { answerPhrase, answerSentence, firstMeaning, firstSense, plainOption, type AnswerText, type FillMode } from '@/lib/exercise/questions';
import type { Stroke } from '@/lib/handwriting';
import type { ExerciseQuestionPayload } from '@/lib/types';
import { GUTTER, ios, radius, textStyle, tidyText, useScale, useScreenClass, zhFont } from '@/theme';

/** 面板和它上面那块（选项）之间至少留多少 */
const CLEAR = 6;
/** 安卓上夹了汉字的英文行要更高：行高不够时上下各收一截，g、y 的尾巴会被切掉，系统字号调大时最明显 */
const ROOM = Platform.OS === 'android' ? 4 : 0;

/** 正确的那一条：中文、拼音、英文，右边是发音 */
const Answer = ({ answer, meaning = answer.translation, lines, label }: { answer: AnswerText; meaning?: string; lines?: number; label: string }) => (
  <ResultLine
    zh={answer.text}
    segmented={answer.segmented}
    pinyin={answer.pinyin}
    meaning={curly(meaning)}
    meaningLines={lines}
    audio={<AudioPlayer text={answer.text} audioUrl={answer.audio} language="zh-CN" variant="onSheet" label={label} />}
  />
);

/** 顺带提一句某个词的意思：「顺利: smooth; going well」 */
const WordMeaning = ({ word, pinyin, meaning, lines }: { word: string; pinyin?: string; meaning: string; lines: number }) => (
  <Text style={[styles.note, styles.noteMixed]} numberOfLines={lines}>
    <Text style={styles.noteWord}>{word}</Text>{pinyin ? ` ${pinyin}` : ''}: {meaning}
  </Text>
);

/**
 * 答完一题的结果面板（同网页 AnswerSheet）：对错、正确的词或整条搭配（整句）和发音；填字题是自己写的字和标准笔顺对照。
 * 下面的按钮由外面给（action）。放在 Screen 的 sheet 里。
 *
 * clearOf：面板不能盖住的那一块（选项）。放不下时先省「You’ll see this one again」，再省「选的那个词是什么意思」；
 * 都省了还差多少，用 onCovered 告诉外面滚上去多少（刚好露出选项）
 */
export default function AnswerSheet({ question, wordLabel, word, definition, correct, retried, streak, comesBack, picked, fill, action, clearOf, onCovered }: {
  question: ExerciseQuestionPayload;
  /** 这道题的词：词形，和词条（拼音、录音、搭配、例句；没取到时只显示词形） */
  wordLabel: string;
  word: WordData | null | undefined;
  definition: string;
  correct: boolean;
  /** 不是第一次答这道题 */
  retried: boolean;
  /** 连着几道第一次就答对，两题以上显示小火苗 */
  streak: number;
  /** 这一轮最后还会再考它 */
  comesBack: boolean;
  /** 选择题选的那一项 */
  picked?: string;
  /** 填字题交上去的那份答案：手写的笔迹，或者打的字 */
  fill?: { mode: FillMode; strokes: Stroke[]; text: string; hint: string | null };
  action: ReactNode;
  clearOf?: RefObject<ComponentRef<typeof View> | null>;
  onCovered?: (by: number) => void;
}) {
  const { short, narrow, width } = useScreenClass();
  const scale = useScale();
  const meaning = definitionPlain(definition);
  // 顺带提一句这个词的意思时只写第一个词性的：面板每高一行，上面的选项就可能被顶走
  const brief = firstSense(definition);
  const phrase = answerPhrase(question, word);
  const sentence = question.type === 'choose_word' ? answerSentence(question, word) : null;
  // 搭配、整句上面已经带着拼音和英文，不再重复；搭配答错了多给一行这个词本身的意思（整句的英文已经有两三行，不再加；矮屏上也不加）
  const complete = Boolean(phrase?.pinyin || sentence?.pinyin);
  const withOwnMeaning = Boolean(brief && (phrase || sentence) && (!complete || (phrase && !correct && !short)));
  const pickedMeaning = !correct && picked ? question.optionMeaning?.[picked] : undefined;

  // 可以省的，先省的在前
  const extras = [comesBack && 'again', pickedMeaning && 'picked'].filter(Boolean) as ('again' | 'picked')[];
  const [dropped, setDropped] = useState(0);
  const shown = new Set(extras.slice(dropped));
  const sheetRef = useRef<ComponentRef<typeof View>>(null);
  const settled = useRef(false);
  const left = extras.length - dropped;
  useLayoutEffect(() => {
    const block = clearOf?.current;
    const sheet = sheetRef.current;
    if (!block || !sheet || settled.current) return;
    // 新架构上这两次测量当场就有结果，省掉的行不会先闪一下
    block.measureInWindow((_x, y, _w, height) => {
      sheet.measureInWindow((_sx, top) => {
        const covered = y + height + CLEAR - top;
        if (covered > 1 && left > 0) {
          setDropped(n => n + 1);
          return;
        }
        // 只在刚升起来时量：之后学习者自己滚动，面板里的内容不跟着变
        settled.current = true;
        if (covered > 1) onCovered?.(covered);
      });
    });
  }, [clearOf, left, onCovered]);

  // 自己写的字和标准写法并排对照，右边是词和拼音。系统字号调大、右边剩不下一个词的宽度时，词整块换到下面，不把拼音从中间断开
  const pair = narrow ? 72 : 88;
  const column = (label: number) => Math.max(pair, label * scale) + 16;
  const below = width - GUTTER * 2 - column(92) - column(72) < 80 * scale;
  const typed = fill?.mode === 'type' ? fill.text.trim() : '';
  const own = fill && (
    fill.mode === 'write' && fill.strokes.length > 0 ? <HandwritingThumb strokes={fill.strokes} size={pair} result={correct ? 'correct' : 'wrong'} />
      // 打的就是答案字时不放：和右边的标准写法一模一样。用黑体：楷体只收了词库里的字
      : typed && normaliseAnswer(typed) !== normaliseAnswer(question.correctAnswer) ? (
        <View style={[styles.typed, { width: pair, height: pair, borderColor: correct ? ios.green : ios.red }]}>
          <Text style={[styles.typedText, Array.from(typed).length > 1 && styles.typedTextMany]} allowFontScaling={false} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.4} accessibilityLanguage="zh-CN">{typed}</Text>
        </View>
      ) : null
  );

  return (
    <ResultSheet
      ref={sheetRef}
      correct={correct}
      title={!correct ? 'Not quite' : retried ? 'That’s it!' : streak >= 3 ? 'Excellent!' : 'Correct'}
      badge={correct && !retried && streak >= 2 ? (
        <View style={styles.streak} accessible accessibilityLabel={`${streak} correct in a row`}>
          <Icon name="flame" size={18} maxScale={1.3} color={ios.warm} />
          <Text style={styles.streakText}>{streak} in a row</Text>
        </View>
      ) : null}
      action={action}
    >
      <View style={short ? styles.bodyShort : styles.body}>
        {/* 搭配的英文题目里就有：矮屏上只写第一条，少把选项顶上去 */}
        {phrase && <Answer answer={phrase} meaning={short && question.gloss ? firstMeaning(phrase.translation) : undefined} lines={short ? 1 : 3} label="Play the phrase" />}
        {sentence && <Answer answer={sentence} label="Play the sentence" />}
        {question.type === 'definition' && (
          <Answer
            answer={{ text: wordLabel, pinyin: word?.pinyin ?? '', translation: meaning, audio: word?.audio || undefined }}
            meaning={short ? brief : meaning}
            lines={short ? 1 : 3}
            label="Play the word"
          />
        )}
        {fill && (
          <>
            {!correct && fill.hint ? <Text style={styles.hint} {...tidyText}>{fill.hint}</Text> : null}
            {/* 另一种也对的写法（options），对错都告诉学习者 */}
            {question.options.length > 0 ? <Text style={[styles.hint, styles.hintMixed]}>Also accepted: {question.options.join('、')}</Text> : null}
            <View style={styles.pair}>
              {own ? (
                <View style={styles.pairItem}>
                  {own}
                  <Text style={styles.pairLabel}>{fill.mode === 'write' ? 'Your writing' : 'Your answer'}</Text>
                </View>
              ) : null}
              <StrokeOrderAnimation character={question.correctAnswer} size={pair} />
              <View style={[styles.pairText, below && styles.pairTextBelow]}>
                <Text style={styles.pairWord} accessibilityLanguage="zh-CN">{wordLabel}</Text>
                {word?.pinyin ? <Text style={styles.pairPinyin}>{word.pinyin}</Text> : null}
                <BriefMeaning style={styles.pairMeaning} lines={scale > 1.2 ? undefined : narrow ? 2 : 3}>{firstSense(definition, true)}</BriefMeaning>
              </View>
            </View>
          </>
        )}
        {withOwnMeaning && <WordMeaning word={wordLabel} pinyin={complete ? undefined : word?.pinyin} meaning={brief} lines={complete ? 1 : 2} />}
        {/* 选错的那个词是什么意思：光说「不对」学不到东西 */}
        {pickedMeaning && picked && shown.has('picked') ? <WordMeaning word={plainOption(picked)} meaning={curly(pickedMeaning)} lines={1} /> : null}
        {shown.has('again') && <Text style={styles.note} {...tidyText}>You’ll see this one again at the end.</Text>}
      </View>
    </ResultSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 8 },
  bodyShort: { gap: 6 },
  streak: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  streakText: { ...textStyle.note, fontWeight: '600', color: ios.secondary, fontVariant: ['tabular-nums'] },
  hint: { ...textStyle.body, color: ios.secondary },
  hintMixed: { lineHeight: textStyle.body.lineHeight + ROOM },
  note: { ...textStyle.note, color: ios.secondary },
  noteMixed: { lineHeight: textStyle.note.lineHeight + ROOM },
  noteWord: { color: ios.label, fontWeight: '600' },
  pair: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: 16, rowGap: 4 },
  pairItem: { alignItems: 'center', gap: 4 },
  // 行高同旁边的 Replay 按钮，两行字对齐
  pairLabel: { ...textStyle.note, lineHeight: 36, color: ios.secondary },
  pairText: { flex: 1, minWidth: 0, paddingTop: 2 },
  pairTextBelow: { flex: undefined, width: '100%' },
  pairWord: { ...zhFont(600), fontSize: 24, lineHeight: 30 },
  pairPinyin: { ...textStyle.body, lineHeight: 24, letterSpacing: 0, fontWeight: '500', color: ios.pinyin, marginTop: 2 },
  pairMeaning: { ...textStyle.note, lineHeight: 21 },
  typed: { borderRadius: radius.tile, borderWidth: 2, backgroundColor: ios.surface, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  typedText: { ...zhFont(500), fontSize: 54, lineHeight: 66, textAlign: 'center' },
  typedTextMany: { fontSize: 26, lineHeight: 34 },
});
