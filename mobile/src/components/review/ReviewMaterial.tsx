import { StyleSheet, View } from 'react-native';
import { LoadError, Loading } from '@/components/LoadState';
import NavBar, { NavIconButton, NavNote } from '@/components/NavBar';
import PracticeBar from '@/components/PracticeBar';
import PrimaryButton from '@/components/PrimaryButton';
import RoundNoteLine from '@/components/review/RoundNoteLine';
import Screen from '@/components/Screen';
import Text from '@/components/Text';
import { CharacterBreakdown, CharacterCards, CollocationList, DefinitionBlock, ExampleList, WordHero } from '@/components/WordBlocks';
import { hasNoCharacterPage, hasNoPhrases, isSingleCharacter } from '@/hooks/useLearningNavigation';
import { useReaderFocus } from '@/hooks/useReaderFocus';
import type { UseWordDataValue, WordData } from '@/hooks/useWordData';
import type { MaterialModule, RoundView } from '@/lib/reviewRound';
import { ios, textStyle, useScreenClass } from '@/theme';

/** 这个词没有那一页的（没有讲解的单字词没有字页，有的词没有搭配、例句），看别的页，同学习页的跳法 */
const pageOf = (word: WordData, module: MaterialModule): MaterialModule => {
  if (module === 'character' && hasNoCharacterPage(word)) return 'word';
  const next = module === 'collocation' && hasNoPhrases(word) ? 'sentence' : module;
  return next === 'sentence' && !word.examples?.length ? 'word' : next;
};

/** 上次答错的词，答题前先看对应的那一步学习材料（同网页 ReviewMaterial）：内容就是学习页那一块，没有步骤条 */
export default function ReviewMaterial({ view, data, exitLabel, onExit, onContinue }: {
  view: Extract<RoundView, { phase: 'material' }>;
  data: UseWordDataValue;
  exitLabel: string;
  onExit: () => void;
  onContinue: () => void;
}) {
  const { short } = useScreenClass();
  const { word } = data;
  const page = word && pageOf(word, view.module);
  const { at, total } = view.look;
  const heading = useReaderFocus(word ? view.key : null);
  return (
    <Screen
      // 连着几个词都有材料：下一个从头看
      key={view.key}
      nav={(
        <NavBar
          left={<NavIconButton kind="close" label={exitLabel} onPress={onExit} />}
          center={<PracticeBar states={view.progress.states} label={`${view.progress.total} questions to go`} />}
          right={total > 1 ? <NavNote accessibilityLabel={`Look again: ${at} of ${total}`}>Look again · {at}/{total}</NavNote> : <NavNote>Look again</NavNote>}
        />
      )}
      // 没取到也能往下：看不了材料不耽误答题
      footer={<PrimaryButton title="Continue" onPress={onContinue} disabled={data.loading && !word} />}
    >
      {!word ? (data.loading ? <Loading>Loading the word…</Loading> : <LoadError title="Couldn’t load the word" onRetry={data.refresh} />) : (
        <>
          <Text ref={heading} style={[styles.title, short && styles.titleShort]} accessibilityRole="header">You missed this last time</Text>
          {view.note && <RoundNoteLine note={view.note} style={styles.note} />}
          <View style={[styles.body, { gap: page === 'word' ? (short ? 16 : 20) : short ? 12 : 16 }]}>
            {page === 'character' && <CharacterCards characters={word.characters} pinyin={word.pinyin} />}
            {page === 'word' && (
              <>
                <WordHero word={word} />
                <DefinitionBlock definition={word.definition} characters={word.characters} photo={word.photo} />
                {!isSingleCharacter(word) && <CharacterBreakdown characters={word.characters} pinyin={word.pinyin} />}
              </>
            )}
            {page === 'collocation' && <CollocationList word={word} />}
            {page === 'sentence' && <ExampleList word={word} />}
          </View>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { ...textStyle.lead, lineHeight: 26, fontWeight: '600', color: ios.secondary, marginBottom: 12 },
  titleShort: { fontSize: 17, lineHeight: 24 },
  note: { marginBottom: 12, paddingHorizontal: 4 },
  body: { flexGrow: 1 },
});
