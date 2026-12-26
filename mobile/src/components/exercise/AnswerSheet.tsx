import { useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import { Note } from '@/components/CharacterParts';
import { HandwritingThumb } from '@/components/HandwritingPad';
import Icon from '@/components/Icon';
import ResultSheet, { ResultLine } from '@/components/ResultSheet';
import StrokeOrderAnimation from '@/components/StrokeOrderAnimation';
import Text from '@/components/Text';
import Zh from '@/components/Zh';
import { Gloss, GlossFit } from '@/components/exercise/Gloss';
import { MarkedLine, NOTE_LINE, OptionNote, spokenNote, wrongOption, type WrongOption } from '@/components/exercise/OptionNote';
import type { WordData } from '@/hooks/useWordData';
import { autoPlayOn } from '@/lib/autoPlay';
import { curly, definitionPlain, definitionSenses, splitMeanings } from '@/lib/definition';
import { normaliseAnswer } from '@/lib/exercise/answers';
import { answerPhrase, answerSentence, everyMeaning, firstSense, type AnswerText, type FillMode } from '@/lib/exercise/questions';
import { isQuiet } from '@/lib/exercise/quiet';
import type { WroteInstead } from '@/lib/exercise/soundAlikes';
import type { Stroke } from '@/lib/handwriting';
import { latinWidth } from '@/lib/textWidth';
import type { ExerciseQuestionPayload } from '@/lib/types';
import { GUTTER, ios, radius, textStyle, tidyText, useScreenClass, useTextScale, zhFont } from '@/theme';

/** 面板和它上面那块（选项）之间至少留多少 */
const CLEAR = 6;
/** 填字题：每个词性头一条意思加起来不超过这么多个字母，就写在两个方格右边（那一栏三行放得下） */
const BESIDE = 40;

/** 正确的那一条：中文、拼音、英文，右边是发音。lines 是英文最多几行（见 Gloss），整句的翻译不限 */
const Answer = ({ answer, lines, label, onPlay, autoPlay = false }: { answer: AnswerText; lines?: number; label: string; onPlay?: () => void; autoPlay?: boolean }) => (
  <ResultLine
    zh={answer.text}
    segmented={answer.segmented}
    pieces={answer.pieces}
    pinyin={answer.pinyin}
    meaning={curly(answer.translation)}
    meaningLines={lines}
    audio={<AudioPlayer text={answer.text} audioUrl={answer.audio} language="zh-CN" variant="onSheet" label={label} onPlay={onPlay} autoPlay={autoPlay} />}
  />
);

/** 「You wrote 她 tā “she”. This one is 他 “he”.」：写成了同音、形近的另一个字。虚字的意思是一句说明，本来就在括号里，不加引号；没有意思的只写字 */
const WroteAnother = ({ wrote, answer }: WroteInstead) => {
  // curly：「(like -ly)」不在连字符后面断开
  const meaning = (text: string) => curly(text.startsWith('(') ? text : `“${text}”`).replace(/ /g, '\u00a0');
  const hanzi = (char: string) => <Text style={styles.wroteZh} accessibilityLanguage="zh-CN">{char}</Text>;
  return (
    <Text style={[styles.hint, styles.hintMixed, styles.wrote]} {...tidyText}>
      You wrote {hanzi(wrote.char)}{wrote.pinyin ? <>{'\u00a0'}<Text style={styles.wrotePinyin}>{wrote.pinyin}</Text></> : null}{wrote.meaning ? ` ${meaning(wrote.meaning)}` : ''}. This one is {hanzi(answer.char)}{answer.meaning ? `\u00a0${meaning(answer.meaning)}` : ''}.
    </Text>
  );
};

/**
 * 答完一题的结果面板（同网页 AnswerSheet）：对错、正确的词或整条搭配（整句）和发音；填字题是自己写的字和标准笔顺对照。
 * 下面的按钮由外面给（action）。放在 Screen 的 sheet 里。
 *
 * clearOf：面板不能盖住的那一块（选项）。放不下时先收起「一轮末尾还会考」，几处英文意思再写短一点，最后收起选错的那个词，
 * 正确答案不收；都收了还差多少，用 onCovered 告诉外面滚上去多少（刚好露出选项）。
 * 没有选错的那一行时，末尾还会考的那句不收：面板本来就矮
 */
export default function AnswerSheet({ question, wordLabel, word, definition, correct, retried, streak, comesBack, wrongPick, fill, about, wrongOne, whole, speak = false, onPlay, action, clearOf, onCovered }: {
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
  /** 选择题里选错的那一项（第二次才选对的，是第一次选的）：说一句它是什么意思 */
  wrongPick?: string;
  /** 填字题交上去的那份答案：手写的笔迹，或者打的字 */
  fill?: { mode: FillMode; strokes: Stroke[]; text: string; hint: string | null; instead?: WroteInstead | null };
  /** 补部件：缺的部件是什么意思、读音（字页上的那句讲解） */
  about?: string;
  /** 补部件：选错的那一项（照笔画画的，见 wrongPart） */
  wrongOne?: WrongOption | null;
  /** 连词成句：答案是整句，不是这个词 */
  whole?: AnswerText;
  /** 补部件、连词成句答对了就念出来 */
  speak?: boolean;
  /** 放了面板里的发音（记行为事件用） */
  onPlay?: (id: string) => void;
  action: ReactNode;
  clearOf?: RefObject<ComponentRef<typeof View> | null>;
  onCovered?: (by: number) => void;
}) {
  const { short, narrow, width } = useScreenClass();
  const scale = useTextScale(textStyle.note.fontSize);
  const meaning = definitionPlain(definition);
  // 几个词性的词（花：flower；to spend）题里用的不一定是第一条，只写第一条会对不上（「花钱」下面写 flower）
  const several = definitionSenses(definition).length > 1;
  // 顺带提一句这个词的意思时只写第一个词性的：面板每高一行，上面的选项就可能被顶走
  const brief = several ? meaning : firstSense(definition);
  const phrase = answerPhrase(question, word);
  const sentence = question.type === 'choose_word' ? answerSentence(question, word) : null;
  // 搭配、整句上面已经带着拼音和英文，不再重复；搭配答错了多给一行这个词本身的意思（整句的英文已经有两三行，不再加；几个词性的也不加）
  const complete = Boolean(phrase?.pinyin || sentence?.pinyin);
  const sense = Boolean((phrase || sentence) && (!complete || (phrase && !correct && !several)) && brief) && (
    <Gloss
      style={styles.note}
      lines={complete ? 1 : 2}
      before={<><Text style={styles.noteWord} accessibilityLanguage="zh-CN"><Zh>{wordLabel}</Zh></Text>{!complete && word?.pinyin ? ` ${word.pinyin}` : ''}: </>}
      text={brief}
    />
  );
  const wrong = wrongOne ?? wrongOption(question, wrongPick);
  // 答对了就念出来：关了自动播放、说了听不了的不出声。升起来的那一刻定下
  const [says] = useState(() => speak && correct && autoPlayOn() && !isQuiet());

  // 放不下时一步一步收，先收的在前。two、one：几处英文意思最多两行、一行
  const steps = [wrong && comesBack && 'again', 'two', 'one', wrong && 'note'].filter(Boolean);
  const [taken, setTaken] = useState(0);
  const done = steps.slice(0, taken);
  const sheetRef = useRef<ComponentRef<typeof View>>(null);
  const settled = useRef(false);
  // 里面哪处意思正在收短：等它收好（measured 跟着变）再量
  const shrinking = useRef(false);
  const [measured, setMeasured] = useState(0);
  const atMost = done.includes('one') ? 1 : done.includes('two') ? 2 : Infinity;
  const fit = useMemo(() => ({
    atMost,
    onShrink: () => {
      shrinking.current = true;
      setMeasured(n => n + 1);
    },
  }), [atMost]);
  const left = steps.length - taken;
  useLayoutEffect(() => {
    if (shrinking.current) {
      shrinking.current = false;
      return;
    }
    const block = clearOf?.current;
    const sheet = sheetRef.current;
    if (!block || !sheet || settled.current) return;
    // 新架构上这两次测量当场就有结果，收掉的行不会先闪一下
    block.measureInWindow((_x, y, _w, height) => {
      sheet.measureInWindow((_sx, top) => {
        const covered = y + height + CLEAR - top;
        if (covered > 1 && left > 0) {
          setTaken(n => n + 1);
          return;
        }
        // 只在刚升起来时量：之后学习者自己滚动，面板里的内容不跟着变
        settled.current = true;
        if (covered > 1) onCovered?.(covered);
      });
    });
  }, [clearOf, left, measured, onCovered]);

  // 自己写的字和标准写法并排对照，右边是词和拼音。右边放不下拼音（gāosùgōnglù）时，词整块换到下面，不把拼音从中间断开
  const pair = narrow ? 72 : 88;
  const column = (label: number) => Math.max(pair, label * scale) + 16;
  const pinyinWidth = Math.max(0, ...(word?.pinyin ?? '').split(/\s+/).map(latinWidth)) * textStyle.body.fontSize * 1.04;
  const below = width - GUTTER * 2 - column(92) - column(72) < Math.max(80, pinyinWidth) * scale;
  // 头一条就长的（吗：used at the end of a sentence…）在右边那一栏里会挤成五行，放到方格下面占满一行；短的写在右边，不加高面板
  const meanings = everyMeaning(definition);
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
  const meaningsBelow = Boolean(own) && !below && meanings.map(text => splitMeanings(text)[0]).join('; ').length > BESIDE;

  return (
    <GlossFit value={fit}>
      <ResultSheet
        ref={sheetRef}
        correct={correct}
        // 整句自己带着句号，后面还要接一个
        answer={whole ? whole.text.replace(/[。！？]$/, '') : question.correctAnswer}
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
          {/* 搭配的英文题目里就有：矮屏上只写一行，这个词本身的意思也不写，少把选项顶上去 */}
          {phrase && <Answer answer={phrase} lines={question.gloss ? (short ? 1 : 3) : undefined} label="Play the phrase" onPlay={() => onPlay?.('answer-phrase')} />}
          {sentence && <Answer answer={sentence} label="Play the sentence" onPlay={() => onPlay?.('answer-sentence')} />}
          {/* 补部件：词、拼音、意思都在上面的画板里，这里只说缺的那块管什么，和整个词的发音 */}
          {about ? (
            <View style={styles.about}>
              <View style={styles.aboutText}><Note text={about} large /></View>
              <AudioPlayer text={wordLabel} audioUrl={word?.audio || undefined} language="zh-CN" variant="onSheet" label="Play the word" onPlay={() => onPlay?.('answer-word')} autoPlay={says} />
            </View>
          ) : null}
          {question.type === 'definition' && !about && (
            <Answer
              // 连词成句的英文就在上面的画板里，不再写一遍：地方留给排好的那几行
              answer={whole ? { ...whole, translation: '' } : { text: wordLabel, pinyin: word?.pinyin ?? '', translation: meaning, audio: word?.audio || undefined }}
              lines={whole ? undefined : short ? 2 : 3}
              label={whole ? 'Play the sentence' : 'Play the word'}
              onPlay={() => onPlay?.(whole ? 'answer-sentence' : 'answer-word')}
              autoPlay={says}
            />
          )}
          {whole?.another ? <Text style={styles.note}>Your order is right too.</Text> : null}
          {fill && (
            <>
              {!correct && fill.instead ? <WroteAnother {...fill.instead} /> : !correct && fill.hint ? <Text style={styles.hint} {...tidyText}>{fill.hint}</Text> : null}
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
                  {meaningsBelow ? null : <Gloss style={styles.pairMeaning} lines={narrow ? 2 : 3} text={meanings} />}
                </View>
              </View>
              {meaningsBelow ? <Gloss style={styles.pairMeaning} lines={2} text={meanings} /> : null}
            </>
          )}
          {/* 这个词本身的意思，和选错的那个词上下两行：行首一个勾、一个叉。答对了、没选错过时只有上面这一行，不用标 */}
          {correct && !wrong ? sense : !(complete && short) && sense ? <MarkedLine correct spoken={`${wordLabel}: ${brief}`}>{sense}</MarkedLine> : null}
          {wrong && !done.includes('note') && <MarkedLine correct={false} spoken={spokenNote(wrong)}><OptionNote option={wrong} /></MarkedLine>}
          {comesBack && !done.includes('again') && <Text style={styles.note} {...tidyText}>You’ll see this one again at the end.</Text>}
        </View>
      </ResultSheet>
    </GlossFit>
  );
}

const styles = StyleSheet.create({
  body: { gap: 8 },
  bodyShort: { gap: 6 },
  streak: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  streakText: { ...textStyle.note, fontWeight: '600', color: ios.secondary, fontVariant: ['tabular-nums'] },
  hint: { ...textStyle.body, color: ios.secondary },
  hintMixed: { lineHeight: textStyle.body.lineHeight + NOTE_LINE - textStyle.note.lineHeight },
  wrote: { color: ios.label },
  wroteZh: { fontWeight: '500' },
  wrotePinyin: { color: ios.pinyin, fontWeight: '500' },
  about: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  aboutText: { flex: 1, minWidth: 0 },
  note: { ...textStyle.note, lineHeight: NOTE_LINE, color: ios.secondary },
  noteWord: { color: ios.label, fontWeight: '500' },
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
