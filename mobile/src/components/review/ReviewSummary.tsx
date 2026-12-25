import { useEffect, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { ZoomIn } from 'react-native-reanimated';
import { Gloss } from '@/components/exercise/Gloss';
import MissedRow from '@/components/exercise/MissedRow';
import Icon from '@/components/Icon';
import ListRow, { ListCard } from '@/components/ListRow';
import NavBar, { NavIconButton } from '@/components/NavBar';
import NoticeLine from '@/components/NoticeLine';
import PageTitle from '@/components/PageTitle';
import Panel, { Section } from '@/components/Panel';
import PracticeBar from '@/components/PracticeBar';
import PrimaryButton from '@/components/PrimaryButton';
import RoundNoteLine from '@/components/review/RoundNoteLine';
import Screen from '@/components/Screen';
import SecondaryButton from '@/components/SecondaryButton';
import Text from '@/components/Text';
import { useReaderFocus } from '@/hooks/useReaderFocus';
import { useTapSettle } from '@/hooks/useTapSettle';
import { firstSense } from '@/lib/exercise/questions';
import { hapticSuccess } from '@/lib/haptics';
import type { ContrastLink, RoundView, WordSummary } from '@/lib/reviewRound';
import { formatHiddenReviewTime, formatReviewTime, reviewMillis } from '@/lib/reviewTime';
import type { ExerciseQuestionPayload } from '@/lib/types';
import { ios, textStyle, useScale, useScreenClass, zhFont } from '@/theme';

type SummaryView = Extract<RoundView, { phase: 'summary' }>;

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

/** 单独写的时候句首大写、不带 on：Tomorrow、Dec 28、Today at 9:07 PM */
const asLabel = (when: string) => {
  const text = when === 'now' ? 'today' : when.replace(/^on /, '');
  return text[0].toUpperCase() + text.slice(1);
};

/** 这个词下次什么时候复习。reviewed：今天的复习列表不再出现的词，刚答错的下一次见到是明天 */
const nextTime = ({ wordId, nextReviewAt }: WordSummary, reviewed: number[]): string | null =>
  (nextReviewAt === null ? null : reviewed.includes(wordId) ? formatHiddenReviewTime(nextReviewAt) : formatReviewTime(nextReviewAt));

/** 最早的那次复习：哪天（大字，写上星期几：Sun, Dec 27）、有几个词 */
const soonest = (words: WordSummary[], reviewed: number[]) => {
  const times = words.map(word => ({ word, at: reviewMillis(word.nextReviewAt), when: nextTime(word, reviewed) }))
    .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  const first = times[0];
  if (!first?.when) return null;
  const day = first.when.startsWith('on ') && first.at !== null
    ? new Date(first.at).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : asLabel(first.when);
  return { when: first.when, day, words: times.filter(({ when }) => when === first.when).map(({ word }) => word) };
};

/** 时间还没查到时占着位置 */
const Blank = ({ width, height, top = 0 }: { width: number; height: number; top?: number }) =>
  <View style={{ width, height, marginTop: top, borderRadius: 6, backgroundColor: 'rgba(255, 255, 255, 0.25)' }} />;

/** 蓝板上的完成徽章：勾是镂空的，后面垫白，不然透出来是蓝的 */
const Done = ({ size }: { size: number }) => (
  <Animated.View entering={ZoomIn.springify()} style={{ width: size, height: size }}>
    <View style={[styles.doneBack, { left: size * 0.22, top: size * 0.22, width: size * 0.56, height: size * 0.56, borderRadius: size * 0.28 }]} />
    <Icon name="done" size={size} maxScale={1} color={ios.warm} />
  </Animated.View>
);

/** 一个词：错了几道、拼音和意思（回头看一眼，写得下几条写几条）。dated：几个词下次不是同一天，右边写各自哪天，错了几道挪到意思后面 */
function WordRow({ word, reviewed, dated, first }: { word: WordSummary; reviewed: number[]; dated: boolean; first: boolean }) {
  const { narrow } = useScreenClass();
  // 和绿勾一样跟着系统字号放大，几行字才对得齐
  const mark = 24 * useScale(1.3);
  const { missed, fixed } = word;
  const when = dated ? nextTime(word, reviewed) : null;
  const missedNote = missed > 0 ? `Missed\u00a0${missed}` : null;
  // 错过、末尾重考答对了的也是绿勾；还没答对的琥珀：下次还会考
  const fine = missed <= fixed;
  const meaning = firstSense(word.definition, true);
  const verdict = !fine ? 'Needs more practice' : missed ? 'Right in the end' : 'All right';
  return (
    <View
      style={[styles.word, !first && styles.wordDivider]}
      accessible
      accessibilityLabel={[word.word, word.pinyin, meaning, verdict, missedNote, when && `Next review: ${asLabel(when)}`].filter(Boolean).join(', ')}
    >
      <View>
        {fine ? <Icon name="correct" size={24} maxScale={1.3} color={ios.green} /> : <View style={[styles.more, { width: mark, height: mark, borderRadius: mark / 2 }]}><Icon name="replay" size={14} maxScale={1.3} color={ios.surface} /></View>}
      </View>
      <View style={styles.flex}>
        <View style={styles.wordHead}>
          <Text style={[styles.wordZh, narrow && styles.wordZhNarrow]} accessibilityLanguage="zh-CN">{word.word}</Text>
          <Text style={styles.wordNote}>{dated ? when && asLabel(when) : missedNote}</Text>
        </View>
        <Gloss
          style={styles.wordMeaning}
          lines={1}
          before={word.pinyin ? <Text style={styles.wordPinyin}>{word.pinyin}{'\u2002'}</Text> : null}
          text={meaning}
          after={dated && missedNote ? `\u00a0· ${missedNote}` : undefined}
        />
      </View>
    </View>
  );
}

/** 深蓝画板里的一句 */
const Lead = ({ children }: { children: ReactNode }) => <Text style={styles.lead}>{children}</Text>;

/**
 * 一轮做完（同网页 ReviewSummary）：几个词、下一次什么时候、每个词怎么样（错得多的在前）、错了哪几条搭配，有易混淆词的从这里去辨析。
 * 今天没有剩下的了，标题换成「Reviews done for today」。
 * 作答先交上才查得到下次的时间：没交上时说一声，存在本机、连上网会自动补
 */
export default function ReviewSummary({ view, reviewed, kept, exitLabel, onExit, onNextRound, onHome, onContrast }: {
  view: SummaryView;
  /** 今天复习过的词 */
  reviewed: number[];
  /** 没交上的作答存进了本机，关掉 App 也不会丢 */
  kept: boolean;
  exitLabel: string;
  onExit: () => void;
  onNextRound: () => void;
  onHome: () => void;
  onContrast: (link: ContrastLink) => void;
}) {
  const { short, narrow } = useScreenClass();
  const settle = useTapSettle(true);
  const heading = useReaderFocus('summary');
  useEffect(() => hapticSuccess(), []);

  const { words, saving, dueLeft, contrasts } = view;
  const waiting = saving === 'waiting';
  // 正在交、正在查：主按钮先转圈，不然刚要点就从「Back to home」换成「Review 3 more words」
  const loading = view.details === 'loading' && !waiting;
  const total = words.reduce((sum, word) => sum + word.total, 0);
  const right = words.reduce((sum, word) => sum + word.right, 0);
  const states = words.flatMap(word => word.questions.map(({ first, fixed }) => (first || fixed ? 'right' as const : 'wrong' as const)));
  const next = soonest(words, reviewed);
  const more = dueLeft ?? 0;
  const firstTries = `${right} of ${total}`;
  // 今天不再有要复习的（下一次就在今天晚些时候的不算）
  const done = dueLeft === 0 && !next?.when.startsWith('today');
  const count = `${words.length} ${plural(words.length, 'word')}`;
  // 一句话占一行：手机上两句放不进一行
  const sub = [
    // 查不到下次的时间时，答对几道写在画板里
    ...(done ? [next ? `${count}, ${firstTries} right on the first try.` : `${count} reviewed.`]
      : loading || next ? [`${firstTries} right on the first try.`] : []),
    ...(more > 0 ? [`${more} ${plural(more, 'word')} still due today.`] : []),
  ].join('\n');
  // 还没答对的、错得多的在前：最该看的是它们
  const ranked = [...words].sort((a, b) => (b.missed - b.fixed) - (a.missed - a.fixed) || b.missed - a.missed);
  const dated = next !== null && next.words.length < words.length;
  const phrases = ranked.flatMap(word => word.questions
    .filter(({ question, first }) => question.type === 'collocation' && !first)
    .map(({ question }) => ({ word, question: question as ExerciseQuestionPayload })));
  const comesBack = next && (
    <Lead>
      {next.words.length === 1 ? `${next.words[0].word} comes back then`
        : `${next.words.length === words.length ? (words.length === 2 ? 'Both' : `All ${words.length}`) : next.words.length} words come back then`}
    </Lead>
  );

  return (
    <Screen
      nav={(
        <NavBar
          left={<NavIconButton kind="close" label={exitLabel} onPress={onExit} />}
          center={<PracticeBar states={states} label={`${firstTries} right on the first try`} />}
          right={<View style={styles.navEnd} />}
        />
      )}
      footer={(
        <View style={{ gap: short ? 8 : 10 }}>
          <PrimaryButton title={more > 0 ? `Review ${more} more ${plural(more, 'word')}` : 'Back to home'} loading={loading} onPress={settle(more > 0 ? onNextRound : onHome)} />
          {more > 0 && <SecondaryButton title="Back to home" onPress={settle(onHome)} />}
        </View>
      )}
    >
      <PageTitle ref={heading} sub={sub || undefined}>{done ? 'Reviews done for today' : `${count} reviewed`}</PageTitle>
      {/* 一句最要紧的：下次什么时候来。查不到就写第一次答对了几道 */}
      <Panel tone="brand" style={[styles.next, short && styles.nextShort, narrow && styles.nextNarrow]}>
        {/* 三种各给一个 key：同一个 View 接着用的话，安卓不清掉上一种的读屏标签，查完了还念「Loading」 */}
        {loading ? (
          <View key="loading" accessible accessibilityLabel="Loading your next review">
            <Blank width={96} height={16} />
            <Blank width={160} height={32} top={10} />
            <Blank width={192} height={16} top={13} />
          </View>
        ) : next ? (
          // 都做完了的徽章放在日期右边：标题那里查完才换，放在标题上下面的都会跳
          <View key="next" accessible>
            <View style={styles.nextRow}>
              <View style={styles.flex}>
                <Text style={styles.nextNote}>Next review</Text>
                <Text style={[styles.nextDay, narrow && styles.nextDayNarrow]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>{next.day}</Text>
              </View>
              {done && <Done size={narrow ? 48 : 64} />}
            </View>
            {comesBack}
          </View>
        ) : (
          <View key="tries" accessible>
            <Text style={styles.nextDay}>{firstTries}</Text>
            <Lead>right on the first try</Lead>
          </View>
        )}
      </Panel>
      {view.note && <RoundNoteLine note={view.note} style={styles.line} />}
      {waiting && (
        <NoticeLine style={styles.line}>
          {kept ? 'Some answers haven’t been sent yet. They’re saved on this device and will be sent when you’re back online.'
            : 'Some answers haven’t been sent yet. Keep the app open until you’re back online.'}
        </NoticeLine>
      )}
      <Panel style={styles.words}>
        {ranked.map((word, i) => <WordRow key={word.wordId} word={word} reviewed={reviewed} dated={dated} first={i === 0} />)}
      </Panel>
      {phrases.length > 0 && (
        <Section title="Missed the first time" style={[styles.section, short && styles.sectionShort]}>
          <Panel>
            {phrases.map(({ word, question }, i) => <MissedRow key={question.id} question={question} word={null} wordLabel={word.word} definition={word.definition} first={i === 0} />)}
          </Panel>
        </Section>
      )}
      {contrasts.length > 0 && (
        <Section title="Easy to mix up" style={[styles.section, short && styles.sectionShort]}>
          <ListCard>
            {contrasts.map(link => (
              <ListRow
                key={link.pairId}
                label={link.names.length === 2 ? `Compare ${link.names[0]} and ${link.names[1]}` : `A word like ${words.find(({ wordId }) => wordId === link.wordId)?.word}`}
                onPress={() => onContrast(link)}
              />
            ))}
          </ListCard>
        </Section>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  navEnd: { width: 8 },
  next: { marginTop: 16, paddingHorizontal: 24, paddingVertical: 20 },
  nextShort: { paddingVertical: 16 },
  nextNarrow: { paddingHorizontal: 20 },
  nextRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  nextNote: { ...textStyle.note, fontWeight: '600', color: 'rgba(255, 255, 255, 0.9)' },
  nextDay: { ...textStyle.display, color: ios.surface, marginTop: 2 },
  nextDayNarrow: textStyle.title,
  lead: { ...textStyle.body, color: ios.surface, marginTop: 4 },
  doneBack: { position: 'absolute', backgroundColor: ios.surface },
  line: { marginTop: 16, paddingHorizontal: 4 },
  words: { marginTop: 12 },
  word: { marginLeft: 16, paddingRight: 16, minHeight: 64, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 14 },
  wordDivider: { borderTopWidth: 1, borderTopColor: ios.separator },
  more: { backgroundColor: ios.amberBar, alignItems: 'center', justifyContent: 'center' },
  // 系统字号调得很大、一行放不下时右边的灰字换到下一行，不把词挤成半个字
  wordHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12 },
  wordZh: { ...zhFont(500), fontSize: 26, lineHeight: 33, flexShrink: 1 },
  wordZhNarrow: { fontSize: 23, lineHeight: 30 },
  wordNote: { ...textStyle.note, color: ios.secondary },
  wordMeaning: { ...textStyle.note, color: ios.secondary, marginTop: 2 },
  wordPinyin: { color: ios.pinyin, fontWeight: '500' },
  section: { marginTop: 28 },
  sectionShort: { marginTop: 20 },
});
