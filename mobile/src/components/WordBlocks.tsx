// 学习材料的几块（同网页 components/learning/WordBlocks）：字、词、搭配、例句四页各用各的，混合复习里再看一遍材料时也用它们
import { Image } from 'expo-image';
import { useEffect, useRef, useState, type ComponentRef, type Ref } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import CharacterParts from '@/components/CharacterParts';
import { cleanCollocation, TextWithTarget } from '@/components/CollocationText';
import Icon from '@/components/Icon';
import Panel from '@/components/Panel';
import PhraseTiles from '@/components/PhraseTiles';
import RubySentence from '@/components/RubySentence';
import { Senses, spokenSenses, StackedSenses } from '@/components/Senses';
import StrokeOrderAnimation from '@/components/StrokeOrderAnimation';
import Text from '@/components/Text';
import WatchAgain from '@/components/WatchAgain';
import WordReminder from '@/components/WordReminder';
import WordTiles from '@/components/WordTiles';
import { withZh } from '@/components/Zh';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { hasCharacterNotes } from '@/hooks/useLearningNavigation';
import { focusReader } from '@/hooks/useReaderFocus';
import type { WordData } from '@/hooks/useWordData';
import { buildApiUrl } from '@/lib/apiClient';
import { autoPlayOn } from '@/lib/autoPlay';
import { longestWord } from '@/lib/balanceText';
import { curly, definitionSenses, loosen, splitLastAside, splitMeanings } from '@/lib/definition';
import { besidePhoto, lineEms, notedCard, photoSize } from '@/lib/partsLayout';
import { pinyinLine, toneMarks } from '@/lib/pinyinLine';
import { markTarget, rubyPinyin } from '@/lib/rubyPinyin';
import type { WordCharacter, WordExample } from '@/lib/types';
import { isRealWordForm } from '@/lib/wordForm';
import { glueWords } from '@/lib/zhText';
import { FEW, GUTTER, ios, MAX_SCALE, pinyinStyle, radius, textLimit, textStyle, tidyText, useBigText, useScale, useScreenClass, useTextScale } from '@/theme';

/** 叠字词（妈妈、谢谢）两个字一样：只讲一次，不把同一块重复放两遍。只管一、二级的，返回留下的字和它是第几个 */
export const onceEach = (characters: WordCharacter[]) => characters
  .map((item, index) => ({ item, index }))
  .filter(({ item, index }) => !hasCharacterNotes(item) || characters.findIndex(other => other.character === item.character && other.pinyin === item.pinyin) === index);

/** 叠字词的第二个字读轻声的（māma），字上标的却是它本来的声调。看整词的拼音，最后一个音节没有声调就是；不是叠字词、不读轻声的返回空 */
export const lightSecond = (characters: WordCharacter[], pinyin = ''): string | null => {
  if (characters.length !== 2 || onceEach(characters).length !== 1) return null;
  const light = toneMarks(characters[1].pinyin).normalize('NFD').replace(/[\u0300\u0301\u0304\u030c]/g, '').normalize('NFC');
  return pinyin.normalize('NFC').endsWith(light) ? light : null;
};

/** 上面那种词，说一句 */
function SecondIsLight({ characters, pinyin, small = false }: { characters: WordCharacter[]; pinyin?: string; small?: boolean }) {
  const light = lightSecond(characters, pinyin);
  if (!light) return null;
  return (
    <Text style={small ? textStyle.note : textStyle.body} {...tidyText}>
      The second <Text style={styles.second}>{characters[1].character}</Text> is said lightly: <Text style={styles.light}>{light}</Text>.
    </Text>
  );
}

/** 词页的主角：深蓝画板里一个字一格田字格，下面拼音和发音。矮屏上拼音和喇叭排成一行，省出的高度给释义（同网页）。ref 是词，读屏焦点移过去用 */
export function WordHero({ word, ref }: { word: WordData; ref?: Ref<ComponentRef<typeof View>> }) {
  const { short } = useScreenClass();
  return (
    <Panel tone="brand" style={[styles.hero, short && styles.heroShort]}>
      {/* 没有字表的词拿不到汉字，词形是占位的英文，不拆进田字格 */}
      {isRealWordForm(word.hanzi)
        ? <View accessibilityRole="header"><WordTiles ref={ref} word={word.hanzi} max={short ? 124 : undefined} room={short ? 240 : undefined} /></View>
        : <Text ref={ref} style={styles.noForm} accessibilityRole="header">{word.hanzi}</Text>}
      <View style={[styles.heroSound, short && styles.heroSoundShort]}>
        <Text style={[styles.heroPinyin, short && styles.heroPinyinShort]}>{word.pinyin}</Text>
        <AudioPlayer text={word.hanzi} audioUrl={word.audio || undefined} language="zh-CN" variant="onBrand" label="Play the word" autoPlay={autoPlayOn()} />
      </View>
    </Panel>
  );
}

// 释义的字号：短的 30，长的降档，最长的（「被」一百六十多个字母）用正文，不排成一堵黑墙
const SENSE_LIMITS = [40, 72, 110];
/** narrow：旁边有照片。里面有断不开的长词（good‑looking）时小一号，不挤到照片上 */
const senseSize = (text: string, first: boolean, narrow = false) => {
  const long = narrow && /[^\s;]{12,}/.test(text);
  const step = long ? 1 : SENSE_LIMITS.findIndex(limit => text.length <= limit);
  return Math.min(SENSE_LIMITS.length, (step < 0 ? SENSE_LIMITS.length : step) + (first ? 0 : 1));
};

/** 词页的照片（一、二级能拍出来的词）：意思就在旁边写着，读屏器不念。取不到时整块不显示，意思占满一行。存在本机，取过的断网也有 */
function WordPhoto({ path, size, onMissing }: { path: string; size: number; onMissing: () => void }) {
  // 外面这层也要写大小：照片在意思下面时（系统字号调大）它会被拉满一行，那圈边跟着变成一个空框
  return (
    <View style={{ width: size, height: size }}>
      <Image source={{ uri: buildApiUrl(path) }} style={[styles.photo, { width: size, height: size }]} contentFit="cover" onError={onMissing} accessible={false} />
      <View style={styles.photoEdge} pointerEvents="none" />
    </View>
  );
}

/**
 * 释义：一个词性一段，词性写全称、灰色小字放在上面，第一段最大。
 * characters：给了的话，一、二级的最后那句补充另起一行、小一号，和练习的题干一样。photo：词条的 photo，放在右边。
 * 旁边有照片、栏窄的时候：先在分号后面换行，一条意思自己放不下一行才在词间断开（不断成「to rest; to / take a break」）
 */
export function DefinitionBlock({ definition, characters, photo }: { definition: string; characters?: WordCharacter[]; photo?: string }) {
  const screen = useScreenClass();
  const { short, width } = screen;
  const scale = useScale();
  const big = useBigText();
  const [missing, setMissing] = useState<string | null>(null);
  const beginner = characters?.some(hasCharacterNotes) ?? false;
  const senses = definitionSenses(definition).map(({ pos, text }) => ({ pos, ...(beginner ? splitLastAside(text) : { main: text, aside: null }) }));
  if (senses.length === 0) return <Text style={styles.empty}>No definition yet.</Text>;
  const shown = photo && photo !== missing ? photo : null;
  const side = photoSize(screen);
  // 旁边那一栏放得下几号字；有一段放不下（系统字号调大）就把照片挪到意思下面
  const typed = styles.senses.map(({ fontSize, fontWeight }, i) => {
    const size = i === 0 && short ? styles.senseShort.fontSize : fontSize;
    return { size: size * Math.min(scale, textLimit(size)), weight: Number(fontWeight) };
  });
  const fits = senses.map((sense, i) => (shown && !big ? besidePhoto(loosen(sense.main), width - GUTTER * 2 - PHOTO_GAP - side, typed, senseSize(sense.main, i === 0, true)) : null));
  const beside = shown !== null && fits.every(fit => fit !== null);
  const text = (
    <View style={[beside && styles.flex, { gap: short ? 10 : 14 }]}>
      {senses.map((sense, i) => {
        const fit = beside ? fits[i] : null;
        const size = fit?.step ?? senseSize(sense.main, i === 0);
        const type = [styles.senses[size], size === 0 && short && styles.senseShort];
        const meanings = fit ? splitMeanings(fit.loose ? sense.main.replace(/\u00a0/g, ' ') : loosen(sense.main)) : [];
        return (
          <View key={i} accessible>
            {sense.pos && <Text style={styles.pos}>{sense.pos}</Text>}
            {fit ? (
              <View style={[styles.meanings, { columnGap: typed[size].size * 0.3 }]}>
                {meanings.map((meaning, n) => <Text key={n} style={type} {...tidyText}>{n < meanings.length - 1 ? `${meaning};` : meaning}</Text>)}
              </View>
            ) : <Text style={type} {...tidyText}>{sense.main}</Text>}
            {sense.aside && <Text style={styles.aside} {...tidyText}>{sense.aside}</Text>}
          </View>
        );
      })}
    </View>
  );
  if (!shown) return text;
  return (
    <View style={beside ? styles.besidePhoto : styles.abovePhoto}>
      {text}
      <WordPhoto path={shown} size={side} onMissing={() => setMissing(shown)} />
    </View>
  );
}

/** 去掉声调：字宽表里只有不带声调的字母，两种一样宽 */
const plainLetters = (pinyin: string) => pinyin.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** 一行两块时每个拼音都放得下：每块去掉两边的留白、汉字、喇叭和它们中间的空，剩下的才是拼音的，多留 1（各处取整以后，正好放得下的 kuàng 也会断开）。scale：系统字号的倍数 */
export const pinyinFitsInPairs = (pinyins: string[], width: number, scale: number): boolean =>
  17 * scale * Math.max(...pinyins.map(pinyin => longestWord(plainLetters(toneMarks(pinyin)), 600))) < (width - 2 * GUTTER - 10) / 2 - 22 - 30 * scale - 20 - 44 - 1;

/**
 * 逐字拆解：两个字、四个字一行两块，意思排在下面；三个字、窄屏、系统字号调大时一行一块，意思跟在拼音下面。
 * 一行两块时拼音那一格很窄：放不下的（375 宽上的 wàng）也一行一块，不然拼音从中间断开。
 * 一、二级的词性单独一行；叠字词只放一块，pinyin（整个词的拼音）给了的话说一句第二个字读轻声
 */
export function CharacterBreakdown({ characters, pinyin }: { characters: WordCharacter[]; pinyin?: string }) {
  const { width, narrow } = useScreenClass();
  const scale = useScale();
  if (characters.length === 0) return null;
  const tiles = onceEach(characters);
  const pairs = tiles.length % 2 === 0 && !narrow && scale <= 1.2 && pinyinFitsInPairs(characters.map(item => item.pinyin), width, scale);
  const rows = pairs ? tiles.flatMap((_, i) => (i % 2 ? [] : [tiles.slice(i, i + 2)])) : tiles.map(item => [item]);
  return (
    <View style={styles.breakdown}>
      {rows.map((row, r) => (
        <View key={r} style={styles.breakdownRow}>
          {row.map(({ item, index: i }) => {
            const audio = <AudioPlayer text={item.character} audioUrl={item.audio || undefined} language="zh-CN" label={`Play character ${i + 1}`} />;
            const character = <Text style={styles.character} maxFontSizeMultiplier={MAX_SCALE.hero} accessibilityLanguage="zh-CN">{item.character}</Text>;
            const reading = <Text style={styles.characterPinyin}>{toneMarks(item.pinyin)}</Text>;
            const meaning = hasCharacterNotes(item)
              ? <StackedSenses definition={item.definition} brief style={styles.characterMeaning} />
              : <Senses definition={item.definition} narrow style={styles.characterMeaning} />;
            return pairs ? (
              <View key={i} style={styles.block}>
                <View style={styles.blockHead}>
                  {character}
                  <View style={styles.flex}>{reading}</View>
                  {audio}
                </View>
                <View style={styles.blockMeaning}>{meaning}</View>
              </View>
            ) : (
              <View key={i} style={[styles.block, styles.blockHead]}>
                {character}
                <View style={[styles.flex, styles.blockText]}>{reading}{meaning}</View>
                {audio}
              </View>
            );
          })}
        </View>
      ))}
      <SecondIsLight characters={characters} pinyin={pinyin} small />
    </View>
  );
}

/** 单字词带出的词（一、二级）：学了「水」，「水果」就认得一半。没有的不显示 */
export function WordBuilds({ word }: { word: WordData }) {
  const { width } = useScreenClass();
  const hero = useScale(MAX_SCALE.hero);
  const noteScale = useTextScale(15);
  const builds = word.builds ?? [];
  if (builds.length === 0) return null;
  // 两个字、三个字的混在一起时，拼音那一列也对齐：第一列都按最长的词留宽（一个字宽 1 个字号）
  const column = Math.max(56, Math.max(...builds.map(item => Array.from(item.hanzi).length)) * 26 * hero + 1);
  // 右边那一栏放不下最长的单词（系统字号调大）：拼音、意思挪到词的下面
  const room = width - GUTTER * 2 - 32 - column - 16;
  const below = builds.some(item => Math.max(longestWord(item.pinyin, 600) * 17, longestWord(curly(item.definition), 400) * 15) * noteScale > room);
  return (
    <View style={styles.builds}>
      <Text style={styles.buildsTitle} accessibilityRole="header">{withZh(`Words with ${word.hanzi}`)}</Text>
      <Panel style={styles.buildsPanel}>
        {builds.map((item, i) => (
          <View
            key={item.hanzi}
            style={[below ? styles.buildBelow : styles.build, i > 0 && styles.divider]}
            accessible
            accessibilityLabel={`${item.hanzi}, ${item.pinyin}, ${curly(item.definition)}`}
          >
            <Text style={[styles.buildWord, !below && { width: column }]} maxFontSizeMultiplier={MAX_SCALE.hero}>{item.hanzi}</Text>
            <View style={!below && styles.flex}>
              <Text style={styles.characterPinyin}>{item.pinyin}</Text>
              <Text style={styles.characterMeaning} {...tidyText}>{curly(item.definition)}</Text>
            </View>
          </View>
        ))}
      </Panel>
    </View>
  );
}

/** 照片和意思之间 */
const PHOTO_GAP = 16;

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
    aside: { ...textStyle.body, color: ios.secondary, marginTop: 4 },
    besidePhoto: { flexDirection: 'row', alignItems: 'flex-start', gap: PHOTO_GAP },
    abovePhoto: { gap: PHOTO_GAP },
    photo: { borderRadius: radius.tile, backgroundColor: ios.bg },
    // 照片里面一圈很淡的边：白底的照片和白页面分得开
    photoEdge: { ...StyleSheet.absoluteFill, borderRadius: radius.tile, borderWidth: 1, borderColor: 'rgba(0, 0, 0, 0.06)' },
    // 几条意思一条一块，放得下的接着上一条往下排
    meanings: { flexDirection: 'row', flexWrap: 'wrap' },
    second: { fontWeight: '500' },
    light: { fontWeight: '600', letterSpacing: 0 },
    breakdown: { gap: 10 },
    breakdownRow: { flexDirection: 'row', gap: 10 },
    block: { flex: 1, minWidth: 0, paddingLeft: 14, paddingRight: 8, paddingVertical: 8, borderRadius: radius.tile, backgroundColor: ios.bg },
    blockHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    blockText: { paddingVertical: 4 },
    blockMeaning: { paddingRight: 6, paddingBottom: 6 },
    character: { fontSize: 30, lineHeight: 36, fontWeight: '500' },
    characterPinyin: { ...textStyle.body, lineHeight: 23, letterSpacing: 0, fontWeight: '600' },
    characterMeaning: { ...textStyle.note, lineHeight: 20 },
    builds: { gap: 10 },
    buildsTitle: { ...textStyle.lead, fontWeight: '700' },
    buildsPanel: { paddingHorizontal: 16 },
    build: { paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 16 },
    buildBelow: { paddingVertical: 12, gap: 4 },
    divider: { borderTopWidth: 1, borderTopColor: ios.line },
    buildWord: { fontSize: 26, lineHeight: 32, fontWeight: '500' },
  }),
  senses: [
    { fontSize: 30, lineHeight: 35, fontWeight: '700', letterSpacing: -0.45 },
    textStyle.headline,
    { ...textStyle.lead, fontWeight: '600' },
    { ...textStyle.body, fontWeight: '500' },
  ] as const,
};

// ---- 单字 ----

/**
 * 一个字一块画板，左边田字格写给你看，中间拼音、释义，右边发音（几块画板的喇叭在一条竖线上）。
 * 几个字依次写，写完一个再写下一个。换了词要从头播：用的地方给 key={word.id}（同网页 WordBlocks 的 CharacterCards）。
 * 一、二级的字下面还有部件和一句讲解（CharacterParts）：田字格小一点，两个字的词不用滚；单字词一页就一个字，放大。
 * pinyin：整个词的拼音，叠字词（妈妈）只放一块，第二个字读轻声的说一句。
 * foldKnown：以前的词里学过的字（item.known）收成一行，点开才是整块。复习里答错了来看讲解的不收
 */
export function CharacterCards({ characters, pinyin: wordPinyin, foldKnown = false }: { characters: WordCharacter[]; pinyin?: string; foldKnown?: boolean }) {
  const { width, usable, short, narrow } = useScreenClass();
  const scale = useScale();
  const pinyinSize = narrow ? 22 : 26;
  const pinyinWidth = pinyinSize * useTextScale(pinyinSize);
  const meaningWidth = 15 * useTextScale(15);
  const [playUpTo, setPlayUpTo] = useState(0);
  const [round, setRound] = useState(0);
  // 收起来的字里点开了哪几个。点开以后那一行没了：读屏焦点交给换上来的整块
  const [opened, setOpened] = useState<number[]>([]);
  const openedCard = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => (opened.length > 0 ? focusReader(() => openedCard.current) : undefined), [opened]);
  if (characters.length === 0) return <Text style={cardStyles.empty}>No character breakdown for this word.</Text>;
  const cards = onceEach(characters);
  const noted = characters.some(hasCharacterNotes);
  const single = cards.length === 1;
  const isKnown = (item: WordCharacter) => foldKnown && Boolean(item.known);
  // 没学过的几个字依次写；学过的不排进去，点开了马上写
  const turn = (at: number) => cards.filter(({ item, index }) => index < at && !isKnown(item)).length;
  const pad = narrow || characters.length > 2 ? 12 : 16;
  const inner = width - 2 * GUTTER - 2 * pad;
  // 田字格的边长：屏幕剩下的高度几块平分（292、272 是顶栏、标题、按钮占掉的），再给右边的文字和喇叭留出宽度
  // （词库里最长的单词放得下，不从中间断开；系统字号调大时跟着多留）
  const rowHeight = (usable - (short ? 272 : 292)) / characters.length - 12 - 2 * pad;
  const column = inner - ((narrow ? 60 : 64) + 114 * scale);
  // 带讲解的下面还有部件，高度不平分：大小固定，右边放不下时意思挪到下面
  const { size, below } = noted ? notedCard({
    inner, single, narrow, scale,
    pinyin: Math.max(...cards.map(({ item }) => lineEms(toneMarks(item.pinyin), 700))) * pinyinWidth + 1,
    word: Math.max(...cards.flatMap(({ item }) => definitionSenses(item.definition)).map(sense => Math.max(longestWord(loosen(sense.text), 400), longestWord(sense.pos ?? '', 600)))) * meaningWidth + 1,
  }) : { size: Math.round(Math.max(80, Math.min(rowHeight, column, 168))), below: false };
  return (
    <View>
      <View style={cardStyles.cards}>
        {cards.map(({ item, index: i }) => {
          const known = isKnown(item);
          if (known && !opened.includes(i)) return <KnownCharacter key={i} item={item} index={i} pad={pad} onOpen={() => setOpened(before => [...before, i])} />;
          const drawing = (
            <StrokeOrderAnimation
              character={item.character}
              size={size}
              bare
              autoPlay={known || turn(i) <= playUpTo}
              onComplete={known ? undefined : () => setPlayUpTo(prev => Math.max(prev, turn(i) + 1))}
              round={round}
            />
          );
          // 读屏时由拼音这一行读出是哪个汉字
          const pinyin = (
            <Text
              ref={known && opened[opened.length - 1] === i ? openedCard : undefined}
              style={[cardStyles.pinyin, narrow && cardStyles.pinyinNarrow, noted && single && cardStyles.shrink]}
              accessibilityLabel={`${item.character}, ${toneMarks(item.pinyin)}`}
            >
              {toneMarks(item.pinyin)}
            </Text>
          );
          // 十四个字母以上的单词（accomplishment）只有两个字的释义里有，小一号才放得下
          const meaning = <StackedSenses definition={item.definition} brief={noted} spaced={noted && single} style={/[a-z]{14}/i.test(item.definition) ? cardStyles.meaningSmall : cardStyles.meaning} />;
          const audio = <CharacterAudio item={item} index={i} />;
          if (!noted) {
            return (
              <Panel key={i} style={[cardStyles.card, { padding: pad }]}>
                {drawing}
                <View style={[cardStyles.text, narrow && cardStyles.textNarrow]}>{pinyin}{meaning}</View>
                {audio}
              </Panel>
            );
          }
          return (
            <Panel key={i} style={{ padding: pad, gap: single ? 16 : 10 }}>
              <View style={cardStyles.card}>
                {single ? (
                  // 田字格大，右边只剩一栏：喇叭放在拼音那一行，意思占满整栏，几个词性的不挤成一长条
                  <>
                    <View style={!below && cardStyles.top}>{drawing}</View>
                    <View style={[cardStyles.flex, { marginLeft: narrow ? 12 : 16 }]}>
                      <View style={cardStyles.reading}>{pinyin}<View style={short && cardStyles.audioShort}>{audio}</View></View>
                      {!below && <View style={cardStyles.under}>{meaning}</View>}
                    </View>
                  </>
                ) : (
                  <>
                    {drawing}
                    <View style={[cardStyles.text, narrow && cardStyles.textNarrow]}>{pinyin}{!below && meaning}</View>
                    {audio}
                  </>
                )}
              </View>
              {below && meaning}
              {hasCharacterNotes(item) && <CharacterParts item={item} large={single} inner={inner} />}
            </Panel>
          );
        })}
      </View>
      {lightSecond(characters, wordPinyin) !== null && <View style={cardStyles.light}><SecondIsLight characters={characters} pinyin={wordPinyin} /></View>}
      <WatchAgain style={noted ? cardStyles.againNoted : cardStyles.again} onPress={() => { setPlayUpTo(0); setRound(n => n + 1); }} />
    </View>
  );
}

const CharacterAudio = ({ item, index }: { item: WordCharacter; index: number }) => (
  <AudioPlayer text={item.character} audioUrl={item.audio || undefined} language="zh-CN" variant="soft" label={`Play character ${index + 1}`} />
);

/** 以前的词里学过的字：一行，字、这个词里的读音和意思、喇叭。点一下换成整块的讲解 */
function KnownCharacter({ item, index, pad, onOpen }: { item: WordCharacter; index: number; pad: number; onOpen: () => void }) {
  // 读屏器的点击不经过触摸事件：按下时自己告诉学习位置「用户动了」
  const noteUserActivity = useNoteUserActivity();
  return (
    <Panel style={[cardStyles.card, { paddingRight: pad }]}>
      <Pressable
        style={({ pressed }) => [cardStyles.known, { paddingLeft: pad }, pressed && cardStyles.pressed]}
        onPress={() => {
          noteUserActivity();
          onOpen();
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: false }}
        accessibilityLabel={`${item.character}, ${toneMarks(item.pinyin)}, ${spokenSenses(item.definition)}`}
      >
        <Text style={cardStyles.knownCharacter} maxFontSizeMultiplier={MAX_SCALE.hero}>{item.character}</Text>
        <View style={cardStyles.flex}>
          <Text style={cardStyles.knownPinyin}>{toneMarks(item.pinyin)}</Text>
          <Senses definition={glueWords(item.definition, [])} narrow style={textStyle.note} />
        </View>
        {/* 朝下的箭头：图标里只有朝右的，转过来 */}
        <View style={cardStyles.down}><Icon name="forward" size={18} color={ios.secondary} /></View>
      </Pressable>
      <CharacterAudio item={item} index={index} />
    </Panel>
  );
}

const cardStyles = StyleSheet.create({
  empty: { ...textStyle.body, color: ios.secondary },
  cards: { gap: 12 },
  card: { flexDirection: 'row', alignItems: 'center' },
  text: { flex: 1, minWidth: 0, marginLeft: 14, marginRight: 6 },
  textNarrow: { marginLeft: 12, marginRight: 4 },
  pinyin: { fontSize: 26, lineHeight: 33, fontWeight: '700', marginBottom: 4 },
  pinyinNarrow: { fontSize: 22, lineHeight: 28 },
  meaning: textStyle.note,
  meaningSmall: { ...textStyle.cap, lineHeight: 18 },
  again: { alignSelf: 'center', marginTop: 12 },
  againNoted: { alignSelf: 'center' },
  light: { marginTop: 12 },
  // 单字词：田字格靠上，右边的字比它高时不跟着居中
  flex: { flex: 1, minWidth: 0 },
  top: { alignSelf: 'flex-start' },
  reading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  shrink: { flexShrink: 1, marginBottom: 0 },
  under: { marginTop: 4 },
  audioShort: { marginVertical: -6 },
  known: { flex: 1, minWidth: 0, minHeight: 64, paddingRight: 8, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: radius.panel },
  pressed: { backgroundColor: ios.fill },
  knownCharacter: { fontSize: 34, lineHeight: 40, fontWeight: '500' },
  knownPinyin: { ...textStyle.body, lineHeight: 23, letterSpacing: 0, fontWeight: '600' },
  down: { transform: [{ rotate: '90deg' }] },
});

// ---- 搭配 ----

/** 四分之三的词只有一两条搭配：每条一块画板，词块放大；更多条的排成一块画板里的列表（同网页 WordBlocks 的 CollocationList） */
export function CollocationList({ word }: { word: WordData }) {
  const { short, roomy, width } = useScreenClass();
  const { collocations } = word;
  if (collocations.length === 0) return <Text style={phraseStyles.empty}>No phrases for this word.</Text>;
  const few = collocations.length <= FEW;
  const pad = short ? 16 : few && roomy ? 24 : 20;
  // 6.1 英寸的 iPhone（402 宽）上用小一号的：大的一号英文多折一行，把下面的词义挤到主按钮后面
  const line = few ? (roomy && width >= 410 ? phraseStyles.lineRoomy : phraseStyles.line) : textStyle.body;
  const items = collocations.map((item, i) => {
    const body = (
      <>
        <PhraseTiles
          text={item.collocation}
          target={word.hanzi || word.pinyin}
          beside={collocations.map(other => other.collocation)}
          size={few ? 'large' : 'small'}
          room={width - GUTTER * 2 - pad * 2}
        />
        <View style={phraseStyles.below}>
          <View style={phraseStyles.text}>
            {item.pinyin ? <Text style={[line, pinyinStyle]} {...tidyText}>{pinyinLine(item.pinyin, true)}</Text> : null}
            {item.translation ? <Text style={[line, phraseStyles.meaning]} {...tidyText}>{curly(item.translation)}</Text> : null}
          </View>
          <AudioPlayer text={cleanCollocation(item.collocation)} audioUrl={item.audio || undefined} language="zh-CN" variant="soft" label={`Play phrase ${i + 1}`} />
        </View>
      </>
    );
    return few
      ? <Panel key={i} style={{ padding: pad, gap: short ? 12 : roomy ? 24 : 20 }}>{body}</Panel>
      : <View key={i} style={[phraseStyles.row, short && phraseStyles.rowShort, i > 0 && phraseStyles.divider]}>{body}</View>;
  });
  if (!few) return <Panel style={[phraseStyles.list, { paddingHorizontal: pad }]}>{items}</Panel>;
  return (
    <>
      {items}
      {roomy && <WordReminder word={word} />}
    </>
  );
}

const phraseStyles = StyleSheet.create({
  empty: { ...textStyle.body, color: ios.secondary },
  list: { paddingVertical: 4 },
  row: { paddingVertical: 16, gap: 12 },
  rowShort: { paddingVertical: 12, gap: 8 },
  divider: { borderTopWidth: 1, borderTopColor: ios.line },
  // 喇叭在画板右边，和最后一行字对齐
  below: { flexDirection: 'row', alignItems: 'flex-end', gap: 12 },
  text: { flex: 1, minWidth: 0 },
  line: textStyle.lead,
  lineRoomy: { ...textStyle.lead, fontSize: 21, lineHeight: 29 },
  meaning: { fontWeight: '600', marginTop: 2 },
});

// ---- 例句 ----

/** 例句：每条一块画板。只有一条的撑满剩下的高度 */
export function ExampleList({ word }: { word: WordData }) {
  const { examples } = word;
  if (examples.length === 0) return <Text style={sentenceStyles.empty}>No example sentences for this word.</Text>;
  const only = examples.length === 1;
  return (
    <View style={[sentenceStyles.examples, only && sentenceStyles.only]}>
      {examples.map((item, i) => <ExamplePanel key={i} item={item} word={word} index={i} only={only} />)}
      {only && <WordReminder word={word} />}
    </View>
  );
}

// 例句的字号和标在上面的拼音（同网页 WordBlocks）：只有几个字的 44，两行排得下；短句 36，中等 32，长句和一页两条的 27，小屏各降一档
const SHORT_SENTENCE = 14;
const sentenceSize = (length: number, only: boolean, small: boolean): [size: number, pinyin: number] => {
  if (only && length <= 9) return small ? [36, 18] : [44, 20];
  if (only && length <= SHORT_SENTENCE) return small ? [32, 18] : [36, 18];
  if (only && length <= 24) return small ? [27, 17] : [32, 18];
  // 一页两条、又是长句：矮屏上再小一点，少滚一些
  if (!only && length > 24) return small ? [23, 16] : [27, 17];
  return small ? [25, 17] : [27, 17];
};

/** 一块画板：上面是例句，细线下面是译文和喇叭 */
function ExamplePanel({ item, word, index, only }: { item: WordExample; word: WordData; index: number; only: boolean }) {
  const { short, narrow } = useScreenClass();
  // 例句、译文各占多高
  const [heights, setHeights] = useState({ sentence: 0, translation: 0 });
  const length = Array.from(item.sentence).length;
  const [size, pinyinSize] = sentenceSize(length, only, short || narrow);
  const words = item.pinyin ? rubyPinyin(item.sentence, item.pinyin) : null;
  const translation = curly(item.translation ?? '');
  const padding = only ? (short ? 20 : 24) : short ? 16 : 20;
  // 只有一条的画板撑满剩下的高度，中文在中间，最多到 500；只有几个字的句子到 340，不空出一大片。字多、系统字号调大时跟着内容长
  const maxHeight = only ? Math.max(length <= SHORT_SENTENCE ? 340 : 500, heights.sentence + heights.translation + padding * 2) : undefined;
  return (
    <Panel style={[only && sentenceStyles.grow, { maxHeight }]}>
      <View style={[sentenceStyles.sentence, only && sentenceStyles.sentenceOnly, { paddingVertical: padding }]}>
        <View onLayout={({ nativeEvent: { layout } }) => setHeights(now => ({ ...now, sentence: layout.height }))}>
          {words ? (
            <RubySentence words={markTarget(words, word.hanzi, word.pinyin)} sentence={item.sentence} size={size} pinyinSize={pinyinSize} />
          ) : (
            // 汉字和拼音对不齐：退回中文一段、拼音一行
            <>
              <TextWithTarget text={item.sentence} target={word.hanzi} segmentedPinyin={item.pinyin} style={[sentenceStyles.plain, { fontSize: size, lineHeight: Math.round(size * 1.45) }]} />
              {item.pinyin ? <Text style={sentenceStyles.plainPinyin} {...tidyText}>{pinyinLine(item.pinyin)}</Text> : null}
            </>
          )}
        </View>
      </View>
      <View
        style={[sentenceStyles.translation, { paddingVertical: only ? (short ? 16 : 20) : short ? 12 : 14 }]}
        onLayout={({ nativeEvent: { layout } }) => setHeights(now => ({ ...now, translation: layout.height }))}
      >
        <Text style={[sentenceStyles.english, only && translation.length <= 90 && sentenceStyles.englishBig]} {...tidyText}>{translation}</Text>
        {/* 这一页主角的发音是蓝色实心的，一屏只有一个：第一条的 */}
        <AudioPlayer
          text={item.sentence}
          audioUrl={item.audio || undefined}
          language="zh-CN"
          variant={index === 0 ? 'circle' : 'soft'}
          label={`Play sentence ${index + 1}`}
          autoPlay={index === 0 && autoPlayOn()}
        />
      </View>
    </Panel>
  );
}

const sentenceStyles = StyleSheet.create({
  empty: { ...textStyle.body, color: ios.secondary },
  examples: { gap: 12 },
  only: { flexGrow: 1, gap: 16 },
  grow: { flexGrow: 1 },
  sentence: { paddingHorizontal: GUTTER },
  sentenceOnly: { flexGrow: 1, justifyContent: 'center' },
  plain: { fontWeight: '500' },
  plainPinyin: { fontSize: 18, lineHeight: 25, ...pinyinStyle, marginTop: 12 },
  translation: { marginHorizontal: GUTTER, borderTopWidth: 1, borderTopColor: ios.line, flexDirection: 'row', alignItems: 'center', gap: 16 },
  english: { ...textStyle.body, fontWeight: '500', flex: 1, minWidth: 0 },
  englishBig: { fontSize: 20, lineHeight: 28, letterSpacing: -0.24 },
});
