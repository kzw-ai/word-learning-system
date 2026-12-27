import type { ComponentRef, ReactNode, Ref } from 'react';
import { StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import Panel from '@/components/Panel';
import { spokenSenses } from '@/components/Senses';
import Stem, { stemLabel } from '@/components/Stem';
import Text from '@/components/Text';
import PhraseStem, { fitsTiles, joined } from '@/components/exercise/PhraseStem';
import RubyStem from '@/components/exercise/RubyStem';
import { useReaderFocus } from '@/hooks/useReaderFocus';
import { curly, definitionSenses, splitLastAside } from '@/lib/definition';
import { questionTitle, hasLongOptions, type AnswerText, type FillMode } from '@/lib/exercise/questions';
import { stemWords, tilePinyin } from '@/lib/exercise/reading';
import { parseFillHint } from '@/lib/fillHint';
import type { ExerciseQuestionPayload } from '@/lib/types';
import { hanzi, ios, MAX_SCALE, spacing, textStyle, tidyText, useScreenClass } from '@/theme';

/** 说明：做什么。小字、灰的，主角是下面的题干 */
const Instruction = ({ children, ref }: { children: string; ref: Ref<ComponentRef<typeof Text>> }) => {
  const { short } = useScreenClass();
  return <Text ref={ref} style={[styles.title, short && styles.titleShort]} accessibilityRole="header">{children}</Text>;
};

/**
 * 带空位的整句题干，读屏器念 label。写在外面这层，不写在 Text 上：iOS 上 Text 的字没变就不更新念的内容，
 * 填进去的答案是行内的方块、不算字，揭晓以后念的还是「blank」
 */
const Sentence = ({ label, children }: { label: string; children: ReactNode }) => (
  <View accessible accessibilityLanguage="zh-CN" accessibilityLabel={label}>{children}</View>
);

/** 释义越长字越小：短的一两行大字，最长的一百多个字母也不撑出一大块 */
const definitionSize = (length: number, short: boolean) =>
  (length <= 40 ? styles.sense : length <= 80 ? styles.senseMid : styles.senseLong)[short ? 1 : 0];

/** 释义题的题干：每条意思上面一行小字是词性。asideBelow：最后的补充另起一行、小一号，大字不断在括号中间（一、二级） */
function DefinitionStem({ definition, asideBelow }: { definition: string; asideBelow: boolean }) {
  const { short } = useScreenClass();
  const senses = definitionSenses(definition).map(({ pos, text }) => ({ pos, ...(asideBelow ? splitLastAside(text) : { main: text, aside: null }) }));
  const size = definitionSize(definition.length - senses.reduce((n, { aside }) => n + (aside ? aside.length + 1 : 0), 0), short);
  return (
    <View style={base.senses} accessible accessibilityLabel={spokenSenses(definition)}>
      {senses.map((sense, i) => (
        <View key={i}>
          {sense.pos && <Text style={[base.pos, short && base.posShort]}>{sense.pos}</Text>}
          <Text style={size} {...tidyText}>{sense.main}</Text>
          {sense.aside && <Text style={[base.aside, short && base.asideShort]} {...tidyText}>{sense.aside}</Text>}
        </View>
      ))}
    </View>
  );
}

/**
 * 一道题（同网页 QuestionCard）：一行小字写要做什么，浅灰画板里是题干，作答的地方由 children 给（选择题放在画板下面，填字题放在画板里、题干下面）。
 * 揭晓（revealed）以后空位里放正确答案，答对答错都一样：错的只在选项上标红，学习者最后看到、听到的是对的那条。
 * 只管显示，选了什么、揭晓没有都由外面传进来
 */
export default function QuestionCard({ turn, question, word, mode, revealed, selected, copying = false, tracing = false, sentence, onPlaySentence, prompt, beginner = false, children }: {
  /** 第几次出题（换一题、照着再写一遍都变）：变了就把读屏焦点移到这道题开头 */
  turn: string;
  question: ExerciseQuestionPayload;
  /** 正在练的词。空位是词里的一个字时，折行不拆开这个词 */
  word: string;
  mode: FillMode;
  /** 答案揭晓了没有。第一次选错、还能再选时没有揭晓 */
  revealed: boolean;
  /** 选择题选中、还没揭晓的那一项，直接填进空位 */
  selected?: string;
  /** 填字题答错以后照着再写一遍：给出答案字 */
  copying?: boolean;
  /** 填字题：手写格里垫着字，照着描（一、二级第一次练习） */
  tracing?: boolean;
  /**
   * 填好的整句（answerSentence）。填字题揭晓以后给英文和发音：答题前不给，不然不用想就知道缺哪个字；它的分词只用来折行。
   * 一、二级的英文答题前就给：拼音本来就写着，考的是字形，句子里别的词又多半没学过，没有英文分不出 tā 是 他 还是 她
   */
  sentence?: AnswerText | null;
  onPlaySentence?: () => void;
  /** 换掉说明和题干：混合复习的听音选词、看词选意思（见 components/review/），版式照选择题 */
  prompt?: { title: string; stem: ReactNode };
  /** 一、二级的词 */
  beginner?: boolean;
  children?: ReactNode;
}) {
  const { short, narrow } = useScreenClass();
  // 揭晓以后焦点归结果面板：照着写完一遍再交，turn 也变了，不能又移回题目上
  const start = useReaderFocus(revealed ? null : turn);
  const title = prompt?.title ?? questionTitle(question.type, mode, tracing);

  if (question.type === 'fill_word') {
    const { stem, hint, initialOnly } = parseFillHint(question.question, question.reading !== undefined);
    const ruby = stemWords(question, word, revealed);
    const size = stem.length > 28 ? (short ? 20 : 21) : short ? 21 : 23;
    return (
      <View style={base.main}>
        {/* 矮屏上答完就不再写要做什么：地方留给句子和结果面板 */}
        {!(revealed && short) && <Instruction ref={start}>{title}</Instruction>}
        {/* 手写时画板撑满，格子尽量大；打字时跟内容走，输入框靠上，键盘弹出来也挡不住 */}
        <Panel style={[base.panel, short && base.fillShort, !revealed && mode === 'write' && base.grow]}>
          {ruby ? <RubyStem stem={ruby} missing={question.correctAnswer} filled={revealed ? question.correctAnswer : null} tone="right" /> : (
            <Sentence label={stemLabel(stem, revealed ? question.correctAnswer : null, word)}>
              <Text style={[base.stem, { fontSize: size, lineHeight: Math.round(size * 1.5) }]}>
                <Stem text={stem} answer={revealed ? question.correctAnswer : null} word={word} size={size} oneChar full={sentence?.text} segmented={sentence?.segmented} />
              </Text>
            </Sentence>
          )}
          {ruby && !revealed && sentence?.translation ? <Text style={[base.gist, short && base.gistShort]} {...tidyText}>{curly(sentence.translation)}</Text> : null}
          {copying && !revealed ? (
            // 照着再写：答案字放在这里对照
            <View style={base.copy}>
              <Text style={base.copyLabel}>{mode === 'write' ? 'Copy this character:' : 'Type this character:'}</Text>
              <Text style={[base.copyChar, short && base.copyCharShort]} maxFontSizeMultiplier={MAX_SCALE.hero} accessibilityLanguage="zh-CN">{question.correctAnswer}</Text>
            </View>
          ) : hint && !revealed ? (
            // 括号里的字母是答案那个字的拼音提示（还能填别的字时才给）。放在白色小块里，只给了开头的写成「l…」：单独一个 l 像一条竖线
            <View style={base.hint} accessible accessibilityLabel={`${initialOnly ? 'Its pinyin starts with' : 'Its pinyin is'} ${hint}`}>
              <Text style={base.hintText}>{initialOnly ? 'Its pinyin starts with' : 'Its pinyin is'}</Text>
              <View style={base.hintChip}><Text style={base.hintLetters}>{hint}{initialOnly && '…'}</Text></View>
            </View>
          ) : null}
          {revealed && sentence ? (
            <View style={base.sentence}>
              <Text style={base.translation} {...tidyText}>{curly(sentence.translation)}</Text>
              <AudioPlayer text={sentence.text} audioUrl={sentence.audio} language="zh-CN" variant="soft" label="Play the sentence" onPlay={onPlaySentence} />
            </View>
          ) : null}
          {children}
        </Panel>
      </View>
    );
  }

  const isDefinition = question.type === 'definition';
  const filled = revealed ? question.correctAnswer : selected || null;
  const tone = revealed ? 'right' : 'picked';
  const tiles = question.type === 'collocation' && fitsTiles(question.question, question.options, question.correctAnswer, word);
  const ruby = question.type === 'collocation' && !tiles ? stemWords(question, word, revealed) : null;
  const line = question.type === 'collocation' ? joined(question.question) : question.question;
  const minHeight = hasLongOptions(question.options) ? 130
    : isDefinition ? (short ? (narrow ? 100 : 130) : 170) : short ? 150 : 190;
  const size = short ? 22 : 24;
  return (
    <View style={base.main}>
      <Instruction ref={start}>{title}</Instruction>
      <Panel style={[isDefinition ? base.definition : base.panel, base.choice, short && (isDefinition ? base.definitionShort : base.choiceShort), { minHeight }]}>
        {/* 释义题的题干是英文释义，学习者自己读；不给朗读 */}
        {prompt ? prompt.stem : isDefinition ? <DefinitionStem definition={question.question} asideBelow={beginner} />
          : tiles ? <PhraseStem stem={question.question} options={question.options} slot={filled ? { state: tone, word: filled } : { state: 'empty' }} pinyin={tilePinyin(question, word, revealed)} />
            : ruby ? <RubyStem stem={ruby} missing={question.correctAnswer} filled={filled} tone={tone} /> : (
              <Sentence label={stemLabel(line, filled)}>
                <Text style={[base.stem, { fontSize: size, lineHeight: Math.round(size * 1.6) }]}>
                  <Stem text={line} answer={filled} tone={tone} word={word} size={size} chars={Math.max(...question.options.map(option => Array.from(option).length))} full={sentence?.text} segmented={sentence?.segmented} />
                </Text>
              </Sentence>
            )}
        {/* 搭配的英文意思：「知道 ( )」后面几乎什么词都能接上，按意思选才只有一个答案 */}
        {question.type === 'collocation' && question.gloss ? <Text style={[base.gloss, short && base.glossShort]} {...tidyText}>{curly(question.gloss)}</Text> : null}
      </Panel>
      <View style={[base.answers, short && base.answersShort]}>{children}</View>
    </View>
  );
}

const base = StyleSheet.create({
  main: { flexGrow: 1 },
  panel: { padding: 20 },
  fillShort: { padding: 16 },
  grow: { flexGrow: 1 },
  choice: { justifyContent: 'center', gap: 16 },
  choiceShort: { paddingVertical: 16, gap: 12 },
  definition: { padding: 24 },
  definitionShort: { paddingHorizontal: 20, paddingVertical: 16 },
  answers: { marginTop: 20 },
  answersShort: { marginTop: 16 },
  stem: { fontWeight: '500' },
  senses: { gap: 10 },
  pos: { ...textStyle.note, fontWeight: '500', color: ios.secondary, marginBottom: 6 },
  posShort: { marginBottom: 4 },
  aside: { ...textStyle.lead, lineHeight: 26, fontWeight: '500', color: ios.secondary, marginTop: 6 },
  asideShort: { fontSize: 17, lineHeight: 23 },
  gist: { ...textStyle.body, lineHeight: 24, marginTop: 8 },
  gistShort: { ...textStyle.note, marginTop: 6 },
  gloss: { fontSize: 20, lineHeight: 27, letterSpacing: -0.3, fontWeight: '500' },
  glossShort: { fontSize: 18, lineHeight: 25 },
  hint: { marginTop: 6, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  hintText: { ...textStyle.body, color: ios.secondary },
  hintChip: { backgroundColor: ios.surface, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 },
  hintLetters: { ...textStyle.body, lineHeight: 23, letterSpacing: 0, fontWeight: '600' },
  copy: { marginTop: 8, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  copyLabel: { ...textStyle.body, fontWeight: '600', color: ios.secondary },
  copyChar: { fontSize: 40, lineHeight: 44, ...hanzi },
  copyCharShort: { fontSize: 34, lineHeight: 38 },
  sentence: { marginTop: 8, flexDirection: 'row', alignItems: 'center', gap: 12 },
  translation: { ...textStyle.body, lineHeight: 24, flex: 1, minWidth: 0 },
});

const styles = {
  title: { ...textStyle.lead, lineHeight: 26, fontWeight: '600', color: ios.secondary, marginBottom: 12 },
  titleShort: { fontSize: 17, lineHeight: 24 },
  // 释义的三档字号，后一个是矮屏上的
  sense: [
    { fontSize: 30, lineHeight: 36, fontWeight: '700', letterSpacing: -0.7 },
    { fontSize: 25, lineHeight: 30, fontWeight: '700', letterSpacing: -0.6 },
  ],
  senseMid: [
    { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -0.5 },
    { fontSize: 21, lineHeight: 27, fontWeight: '700', letterSpacing: -0.4 },
  ],
  senseLong: [
    { fontSize: 20, lineHeight: 27, fontWeight: '600', letterSpacing: -0.3 },
    { fontSize: 18, lineHeight: 24, fontWeight: '600', letterSpacing: -0.2 },
  ],
} as const;
