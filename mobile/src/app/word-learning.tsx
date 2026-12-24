import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import HowToWrite from '@/components/HowToWrite';
import LearningScreen from '@/components/LearningScreen';
import Panel from '@/components/Panel';
import { Senses } from '@/components/Senses';
import Text from '@/components/Text';
import WordTiles from '@/components/WordTiles';
import { useWordData, type WordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, useLearningNavigation } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { ios, MAX_SCALE, radius, textStyle, tidyText, useScale, useScreenClass } from '@/theme';
import { autoPlayOn } from '@/lib/autoPlay';
import { definitionSenses } from '@/lib/definition';
import { toneMarks } from '@/lib/pinyinLine';
import type { WordCharacter } from '@/lib/types';
import { isRealWordForm } from '@/lib/wordForm';

export default function WordLearning() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, serverStateLoaded, updateSession } = useLearningSession();
  const { word, loading, error, refresh } = useWordData({ initialWordId: session.wordId ?? undefined });
  const singleChar = isSingleCharacter(word);
  // 词显示出来了、就是学习位置里的那个：登记「正在学」（服务器位置重试才到、又是另一个词时不打断）
  useStudyingMark(word && word.id === session.wordId ? word.id : null);
  // 没有搭配的词跳过搭配页（同网页）
  const noPhrases = hasNoPhrases(word);
  const { previous, next, goTo } = useLearningNavigation('word', { skipCharacter: singleChar, skipCollocation: noPhrases });

  const tracking = useComprehensiveTracking({
    userId,
    wordId: session.wordId ?? 1,
    moduleType: 'word',
    sessionType: session.reviewMode ? 'review' : 'learning',
    initialLevel: session.vksLevel ?? undefined,
    recommendationId: session.recommendationId ?? undefined,
    // 等词取到、而且就是学习位置里那个词才建计时会话：取词失败的页面不记一条什么都没学的会话（同网页）
    ready: hydrated && restored && Boolean(word) && word?.id === session.wordId,
  });

  // 等服务器上的学习位置真正返回了再记模块（serverStateLoaded）：提前记会把本地旧位置的时间刷成现在，
  // 盖过另一台设备上的新进度。只等到 3 秒超时（restored）还不够：服务器的新进度晚到时会因为「比本地旧」被丢掉
  // 页面上的词也要就是学习位置里的那个：学习位置刚换了词、新词还在加载（或加载失败）时，用户并没有看到它的这一步
  useEffect(() => {
    if (!hydrated || !restored || !serverStateLoaded || !session.wordId || word?.id !== session.wordId) return;
    // 单字词从字页转过来的：这一轮本来从字页开始，改记为从词页开始（同网页）
    const fixEntry = singleChar && session.entryModule === 'character';
    updateSession({ module: 'word', ...(fixEntry ? { entryModule: 'word' } : {}) });
  }, [hydrated, restored, serverStateLoaded, session.wordId, word?.id, singleChar, session.entryModule, updateSession]);

  useEffect(() => {
    // 仅当返回的词仍与当前会话词一致时补写词形，防止切账号后旧请求污染新用户会话
    // 同样要等服务器的学习位置返回：补写也会刷新本地位置的时间
    // 占位词形（没有字表的词显示的英文 Word）不写：首页「Last word」会显示成 Word
    if (restored && serverStateLoaded && word && session.wordId === word.id && isRealWordForm(word.hanzi)) {
      updateSession({ wordId: word.id, word: word.hanzi });
    }
  }, [restored, serverStateLoaded, word, session.wordId, updateSession]);

  const handleNavigate = (direction: 'previous' | 'next') => {
    const target = direction === 'previous' ? previous : next;
    // 词还没取到时不翻页（同网页）：这时还不知道有没有字页、搭配页，会翻到没有的那一页再弹回来
    if (!target || !word) return;
    tracking.trackEvent('module_navigate', 'word', { direction, to: target.key });
    goTo(target.key);
  };

  const { short } = useScreenClass();

  return (
    <LearningScreen
      module="word"
      entry={session.entryModule}
      skipCharacter={singleChar}
      skipCollocation={noPhrases}
      reviewMode={Boolean(session.reviewMode)}
      word={word}
      status={!hydrated || loading || (!session.wordId && !restored) ? 'loading' : !session.wordId ? 'empty' : error || !word ? 'error' : 'ready'}
      loadingText="Loading the word…"
      errorTitle="Couldn’t load the word"
      onRetry={refresh}
      onPrevious={() => handleNavigate('previous')}
      onNext={() => handleNavigate('next')}
      onStepSelect={key => {
        tracking.trackEvent('step_progress', 'word', { key });
        goTo(key);
      }}
    >
      {word && (
        <View style={{ gap: short ? 16 : 20 }}>
          <WordHero word={word} />
          <DefinitionBlock definition={word.definition} />
          {/* 单字词拆不出字，又跳过了字页：在这里看怎么写 */}
          {singleChar ? <HowToWrite key={word.id} character={word.hanzi} /> : <CharacterBreakdown characters={word.characters} />}
        </View>
      )}
    </LearningScreen>
  );
}

/** 词页的主角：深蓝画板里一个字一格田字格，下面拼音和发音。矮屏上拼音和喇叭排成一行，省出的高度给释义（同网页） */
function WordHero({ word }: { word: WordData }) {
  const { short } = useScreenClass();
  return (
    <Panel tone="brand" style={[styles.hero, short && styles.heroShort]}>
      {/* 没有字表的词拿不到汉字，词形是占位的英文，不拆进田字格 */}
      {isRealWordForm(word.hanzi)
        ? <View accessibilityRole="header"><WordTiles word={word.hanzi} max={short ? 124 : undefined} room={short ? 240 : undefined} /></View>
        : <Text style={styles.noForm} accessibilityRole="header">{word.hanzi}</Text>}
      <View style={[styles.heroSound, short && styles.heroSoundShort]}>
        <Text style={[styles.heroPinyin, short && styles.heroPinyinShort]}>{word.pinyin}</Text>
        <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" variant="onBrand" label="Play the word" autoPlay={autoPlayOn()} />
      </View>
    </Panel>
  );
}

// 释义的字号：短的 30，长的降档，最长的（「被」一百六十多个字母）用正文，不排成一堵黑墙
const SENSE_LIMITS = [40, 72, 110];
const senseSize = (text: string, first: boolean) => {
  const step = SENSE_LIMITS.findIndex(limit => text.length <= limit);
  return Math.min(SENSE_LIMITS.length, (step < 0 ? SENSE_LIMITS.length : step) + (first ? 0 : 1));
};

/** 释义：一个词性一段，词性写全称、灰色小字放在上面，第一段最大 */
function DefinitionBlock({ definition }: { definition: string }) {
  const { short } = useScreenClass();
  const senses = definitionSenses(definition);
  if (senses.length === 0) return <Text style={styles.empty}>No definition yet.</Text>;
  return (
    <View style={{ gap: short ? 10 : 14 }}>
      {senses.map((sense, i) => {
        const size = senseSize(sense.text, i === 0);
        return (
          <View key={i} accessible>
            {sense.pos && <Text style={styles.pos}>{sense.pos}</Text>}
            <Text style={[styles.senses[size], size === 0 && short && styles.senseShort]} {...tidyText}>{sense.text}</Text>
          </View>
        );
      })}
    </View>
  );
}

/** 逐字拆解：两个字、四个字一行两块，意思排在下面；三个字、窄屏、系统字号调大时一行一块，意思跟在拼音下面 */
function CharacterBreakdown({ characters }: { characters: WordCharacter[] }) {
  const { narrow } = useScreenClass();
  const big = useScale() > 1.2;
  if (characters.length === 0) return null;
  const pairs = characters.length % 2 === 0 && !narrow && !big;
  const rows = pairs ? characters.flatMap((_, i) => (i % 2 ? [] : [characters.slice(i, i + 2)])) : characters.map(item => [item]);
  return (
    <View style={styles.breakdown}>
      {rows.map((row, r) => (
        <View key={r} style={styles.breakdownRow}>
          {row.map((item, i) => {
            const audio = <AudioPlayer text={item.character} audioUrl={item.audio || undefined} language="zh-CN" label={`Play character ${r * (pairs ? 2 : 1) + i + 1}`} />;
            const character = <Text style={styles.character} maxFontSizeMultiplier={MAX_SCALE.hero} accessibilityLanguage="zh-CN">{item.character}</Text>;
            const pinyin = <Text style={styles.characterPinyin}>{toneMarks(item.pinyin)}</Text>;
            const meaning = <Senses definition={item.definition} narrow style={styles.characterMeaning} />;
            return pairs ? (
              <View key={i} style={styles.block}>
                <View style={styles.blockHead}>
                  {character}
                  <View style={styles.flex}>{pinyin}</View>
                  {audio}
                </View>
                <View style={styles.blockMeaning}>{meaning}</View>
              </View>
            ) : (
              <View key={i} style={[styles.block, styles.blockHead]}>
                {character}
                <View style={[styles.flex, styles.blockText]}>{pinyin}{meaning}</View>
                {audio}
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = {
  ...StyleSheet.create({
    flex: { flex: 1, minWidth: 0 },
    // 6.1 英寸的 iPhone 上，单字词的笔顺不用滚动就整块看得到
    hero: { paddingHorizontal: 20, paddingVertical: 24, gap: 18, alignItems: 'center' },
    heroShort: { paddingTop: 20, paddingBottom: 16, gap: 14 },
    noForm: { ...textStyle.display, color: ios.surface, textAlign: 'center' },
    heroSound: { alignItems: 'center', gap: 18 },
    // 拼音太长、一行放不下时喇叭换到下一行
    heroSoundShort: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 16, rowGap: 12 },
    heroPinyin: { fontSize: 32, lineHeight: 40, fontWeight: '600', color: ios.surface, textAlign: 'center' },
    heroPinyinShort: { fontSize: 27, lineHeight: 34 },
    empty: { ...textStyle.body, color: ios.secondary },
    pos: { ...textStyle.note, fontWeight: '600', color: ios.secondary, marginBottom: 2 },
    senseShort: { fontSize: 25, lineHeight: 30 },
    breakdown: { gap: 10 },
    breakdownRow: { flexDirection: 'row', gap: 10 },
    block: { flex: 1, minWidth: 0, paddingLeft: 14, paddingRight: 8, paddingVertical: 8, borderRadius: radius.tile, backgroundColor: ios.bg },
    blockHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    blockText: { paddingVertical: 4 },
    blockMeaning: { paddingRight: 6, paddingBottom: 6 },
    character: { fontSize: 30, lineHeight: 36, fontWeight: '500' },
    characterPinyin: { ...textStyle.body, lineHeight: 23, letterSpacing: 0, fontWeight: '600' },
    characterMeaning: { ...textStyle.note, lineHeight: 20 },
  }),
  senses: [
    { fontSize: 30, lineHeight: 35, fontWeight: '700', letterSpacing: -0.45 },
    textStyle.headline,
    { ...textStyle.lead, fontWeight: '600' },
    { ...textStyle.body, fontWeight: '500' },
  ] as const,
};
