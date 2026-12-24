import { StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import BriefMeaning from '@/components/BriefMeaning';
import Calendar, { weeksTo } from '@/components/Calendar';
import { Stat } from '@/components/Meter';
import NavBar, { NavIconButton } from '@/components/NavBar';
import NoticeLine from '@/components/NoticeLine';
import PageTitle from '@/components/PageTitle';
import Panel, { Section } from '@/components/Panel';
import PracticeBar from '@/components/PracticeBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import SecondaryButton from '@/components/SecondaryButton';
import Text from '@/components/Text';
import WordTiles from '@/components/WordTiles';
import type { WordData } from '@/hooks/useWordData';
import { curly, definitionPlain } from '@/lib/definition';
import { answerPhrase, answerSentence, firstSense } from '@/lib/exercise/questions';
import { formatHiddenReviewTime, formatReviewTime, reviewMillis } from '@/lib/reviewTime';
import type { ExerciseQuestionPayload } from '@/lib/types';
import { keepWords } from '@/lib/zhText';
import { useTapSettle } from '@/hooks/useTapSettle';
import { GUTTER, ios, textStyle, useScale, useScreenClass, zhFont } from '@/theme';

/** 做完一个词的小结要显示的数据 */
export interface PracticeResult {
  /** 每道题第一次作答对不对，按出题的顺序 */
  firstTries: boolean[];
  /** 第一次就答错的题 */
  missed: ExerciseQuestionPayload[];
  /** 这个词刚排好的下次复习时间；没查到时为 null */
  nextReviewAt: string | null;
  /** 本级学过几个词、一共几个（算上这个词）；没查到时不显示 */
  level: { hskLevel: number; studied: number; words: number } | null;
  /** 复习时：今天还剩几个到期的词；没查到、不在复习时为 null */
  dueLeft: number | null;
  /** 有作答被服务器拒收、没存上：不说下次什么时候再来，告诉学习者这个词没算做完、还会再出现 */
  unsaved: boolean;
}

const UNSAVED = 'Some of your answers couldn’t be saved, so this word isn’t marked as done. It will come up again.';

/** 深蓝画板里一个田字格的边长，和两格之间的空 */
const TILE = 60;
const TILE_GAP = 5;
const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);
const midnight = (day: Date, offset = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset);

/** 下次复习是哪一天，和句子里的说法（tomorrow、on Dec 28、today at 9:07 PM、now） */
const nextReview = (at: string | null, hiddenToday: boolean, today: Date) => {
  const millis = reviewMillis(at);
  if (!at || millis === null) return null;
  // 复习时答错的词又排在今天，但今天的复习列表不再出现复习过的词：下一次见到它是明天。
  // 收尾拖过了午夜、没记成今天复习过的照实写（今天的列表里还有它）
  return hiddenToday
    ? { when: formatHiddenReviewTime(at), day: new Date(Math.max(millis, midnight(today, 1).getTime())) }
    : { when: formatReviewTime(at), day: new Date(Math.max(millis, midnight(today).getTime())) };
};

const KIND: Record<ExerciseQuestionPayload['type'], string> = { definition: 'Meaning', collocation: 'Phrase', choose_word: 'Sentence', fill_word: 'Writing' };

/** 一道第一次就答错的题：中文，和考的是什么 */
function MissedRow({ question, word, wordLabel, definition, first }: { question: ExerciseQuestionPayload; word: WordData | null | undefined; wordLabel: string; definition: string; first: boolean }) {
  // 系统字号调大时不截断
  const big = useScale() > 1.2;
  const answer = answerPhrase(question, word) ?? answerSentence(question, word) ?? { text: wordLabel, translation: definition, segmented: undefined };
  return (
    <View style={[styles.missed, !first && styles.missedDivider]} accessible>
      <View style={styles.missedText}>
        <Text style={styles.missedZh} accessibilityLanguage="zh-CN">{keepWords(answer.text, answer.segmented)}</Text>
        {answer.translation ? <Text style={styles.missedMeaning} numberOfLines={big ? undefined : 2}>{curly(answer.translation)}</Text> : null}
      </View>
      <Text style={styles.missedKind}>{KIND[question.type]}</Text>
    </View>
  );
}

/**
 * 做完一个词的小结（同网页 PracticeSummary）：标题写这个词什么时候再来，下面是这个词、日历上的那一天、几道一次答对、哪些题错了，
 * 然后往下学（复习时接着复习）。错过的题不给徽章也不打分：说清楚下次复习还会再考
 */
export default function PracticeSummary({ result, wordLabel, word, definition, reviewing, hiddenToday, exitLabel, onExit, onNextWord, onProgress, onContinueReview, onHome }: {
  result: PracticeResult;
  wordLabel: string;
  word: WordData | null | undefined;
  definition: string;
  reviewing: boolean;
  /** 记成今天复习过了：今天的复习列表里不再有它 */
  hiddenToday: boolean;
  exitLabel: string;
  onExit: () => void;
  onNextWord: () => void;
  onProgress: () => void;
  onContinueReview: () => void;
  onHome: () => void;
}) {
  const { short, width } = useScreenClass();
  const scale = useScale();
  // 小结换上来的主按钮和刚点的 Continue 在同一个位置
  const settle = useTapSettle(true);
  const { firstTries, missed, level, dueLeft, unsaved } = result;
  const total = firstTries.length;
  const firstTry = total - missed.length;
  // 这是最后一个到期的：按钮不能还写「接着复习」，点下去是「今天都复习完了」
  const lastReview = reviewing && dueLeft === 0;

  const today = new Date();
  const next = nextReview(result.nextReviewAt, hiddenToday, today);
  const soon = next?.when === 'now';
  const daysAway = next ? Math.round((midnight(next.day).getTime() - midnight(today).getTime()) / 86_400_000) : 0;
  const fullDate = next?.day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  // 标题折行时不拆开「comes back」
  const title = unsaved ? 'Practice finished'
    : !next ? `${wordLabel} is done for today`
      : soon ? `${wordLabel} needs another look today`
        : `${wordLabel} comes\u00a0back ${next.when}`;
  // 一句话占一行：手机上两句放不进一行，自己折的话会把后一句拆开
  const sub = unsaved ? undefined : [
    missed.length > 0
      ? `You missed ${missed.length} of ${total} ${plural(total, 'question')}.\n${soon ? 'It’s already in today’s reviews.' : `You’ll see ${plural(missed.length, 'it', 'them')} again ${next ? 'then' : 'when you review it'}.`}`
      : next ? (soon ? 'It’s already in today’s reviews.' : 'Just before you’d forget it.') : 'It’ll come back in your reviews.',
    ...(lastReview ? ['That was your last review for today.'] : []),
  ].join('\n');

  const letters = Array.from(wordLabel).length;
  const pad = short ? 16 : 20;
  const inner = width - GUTTER * 2 - pad * 2;
  const room = Math.min(inner, letters * TILE + (letters - 1) * TILE_GAP);
  const beside = inner - room - 16 >= 150 * scale;
  // 有几种词性的只写第一种：这里是回头看一眼，不是再学一遍
  const brief = firstSense(definition, true);

  return (
    <Screen
      nav={(
        <NavBar
          left={<NavIconButton kind="close" label={exitLabel} onPress={onExit} />}
          center={<PracticeBar states={firstTries.map(ok => (ok ? 'right' : 'wrong'))} label={`${firstTry} of ${total} right on the first try`} />}
          right={<View style={styles.navEnd} />}
        />
      )}
      footer={(
        <View style={short ? styles.footerShort : styles.footer}>
          <PrimaryButton title={lastReview ? 'Finish' : reviewing ? 'Continue reviewing' : 'Next word'} onPress={settle(reviewing ? onContinueReview : onNextWord)} />
          <SecondaryButton title={reviewing ? 'Back to home' : 'See my progress'} onPress={settle(reviewing ? onHome : onProgress)} />
        </View>
      )}
    >
      <PageTitle sub={sub}>{title}</PageTitle>
      {unsaved && <NoticeLine style={styles.unsaved}>{UNSAVED}</NoticeLine>}
      {/* 刚学的词。三四个字的词、窄屏上、系统字号调大时，拼音和意思折到田字格下面 */}
      <Panel tone="brand" style={[styles.word, !beside && styles.wordStacked, { padding: pad }]}>
        <WordTiles word={wordLabel} max={TILE} room={room} style={beside ? undefined : styles.tiles} />
        <View style={beside ? [styles.wordText, styles.flex] : styles.wordText}>
          <View style={styles.flex}>
            {word?.pinyin ? <Text style={styles.wordPinyin}>{word.pinyin}</Text> : null}
            {brief ? <BriefMeaning style={styles.wordMeaning} lines={scale > 1.2 ? undefined : 2}>{brief}</BriefMeaning> : null}
          </View>
          <AudioPlayer text={wordLabel} audioUrl={word?.audio || undefined} language="zh-CN" variant="onSheet" label="Play the word" />
        </View>
      </Panel>
      {next && (weeksTo(next.day, today) <= 3 ? (
        <Panel style={[styles.calendar, short && styles.calendarShort]}>
          <Calendar weeks={3} today={today} next={[next.day]} label={`Next review: ${fullDate}`} />
        </Panel>
      ) : (
        // 三周以外：日历上画不到那一天，直接写日期
        <Panel style={[styles.farther, short && styles.fartherShort]}>
          <View style={styles.dayCircle} accessible={false}>
            <Text style={styles.dayNumber} maxFontSizeMultiplier={1.3}>{next.day.getDate()}</Text>
          </View>
          <View style={styles.flex} accessible>
            <Text style={styles.fullDate}>{fullDate}</Text>
            <Text style={styles.daysAway}>{daysAway} days from now</Text>
          </View>
        </Panel>
      ))}
      <View style={[styles.stats, short && styles.statsShort]}>
        {/* 一道都没一次答对的不写「0 of 3」：错过的后面都重新练过了，这时最要紧的是下次什么时候再来 */}
        {firstTry > 0 ? <Stat value={`${firstTry} of ${total}`}>right on the first try</Stat> : <Stat value={`${total}`}>{plural(total, 'question')} practiced</Stat>}
        {reviewing ? (dueLeft ? <Stat value={`${dueLeft}`}>{plural(dueLeft, 'word')} still due today</Stat> : null)
          : level ? <Stat value={`${level.studied} of ${level.words}`}>HSK {level.hskLevel} words studied</Stat> : null}
      </View>
      {missed.length > 0 && (
        <View style={short ? styles.missedListShort : styles.missedList}>
          <Section title="Missed the first time">
            <Panel>
              {missed.map((question, i) => (
                <MissedRow key={question.id} question={question} word={word} wordLabel={wordLabel} definition={definitionPlain(definition)} first={i === 0} />
              ))}
            </Panel>
          </Section>
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  navEnd: { width: 8 },
  footer: { gap: 10 },
  footerShort: { gap: 8 },
  unsaved: { marginTop: 8 },
  word: { marginTop: 16, flexDirection: 'row', alignItems: 'center', gap: 16 },
  wordStacked: { flexDirection: 'column', alignItems: 'stretch', gap: 12 },
  tiles: { alignSelf: 'flex-start' },
  wordText: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  wordPinyin: { fontSize: 22, lineHeight: 28, fontWeight: '600', color: ios.surface },
  wordMeaning: { ...textStyle.body, lineHeight: 24, color: ios.surface, marginTop: 4 },
  calendar: { marginTop: 12, paddingHorizontal: 16, paddingVertical: 20 },
  calendarShort: { paddingVertical: 12 },
  farther: { marginTop: 12, padding: 20, flexDirection: 'row', alignItems: 'center', gap: 16 },
  fartherShort: { paddingVertical: 16 },
  dayCircle: { width: 56, height: 56, borderRadius: 28, backgroundColor: ios.tintBg, borderWidth: 2, borderColor: ios.tint, alignItems: 'center', justifyContent: 'center' },
  dayNumber: { fontSize: 22, lineHeight: 28, fontWeight: '600', color: ios.tint },
  fullDate: { ...textStyle.lead, fontWeight: '600' },
  daysAway: { ...textStyle.body, color: ios.secondary },
  stats: { marginTop: 24, flexDirection: 'row', gap: 16 },
  statsShort: { marginTop: 16 },
  missedList: { marginTop: 28 },
  missedListShort: { marginTop: 20 },
  missed: { marginLeft: 16, paddingRight: 16, minHeight: 56, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 12 },
  missedDivider: { borderTopWidth: 1, borderTopColor: ios.separator },
  missedText: { flex: 1, minWidth: 0 },
  missedZh: { ...zhFont(500), fontSize: 18, lineHeight: 25 },
  missedMeaning: { ...textStyle.note, color: ios.secondary },
  missedKind: { ...textStyle.note, color: ios.secondary },
});
