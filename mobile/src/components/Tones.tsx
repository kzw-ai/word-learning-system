import { StyleSheet, View } from 'react-native';
import AudioPlayer from './AudioPlayer';
import Panel from './Panel';
import Text from './Text';
import { ios, proseText, textStyle, useBigText, useScreenClass, useTextScale } from '@/theme';

/**
 * 四个声调各一个能点听的例子（开头说明里用，同网页 components/learning/Tones.tsx）。录音的文件名都在这里；
 * 断网、取不到时 AudioPlayer 改用系统朗读念 text 这个字（四个都只有一个读音，念出来就是这个声调）；手机上没有中文语音的，
 * 喇叭变成感叹号，旁边写着的「High and flat」还在。
 * 没有符号的（吗 ma、的 de）一开始学就会碰到，不说像漏印了，下面补一句。
 * 声音怎么走用英语里现成的语气说：没学过语音学的人也知道「Huh?」是往上、「No!」是往下
 */
export const TONES = [
  { pinyin: 'mā', text: '妈', meaning: 'mom', voice: 'High and flat', audio: '/api/audio/f9278f7082333a24.mp3' },
  { pinyin: 'má', text: '麻', meaning: 'hemp', voice: 'Rises, like “Huh?”', audio: '/api/audio/3905f4285167e4ac.mp3' },
  { pinyin: 'mǎ', text: '马', meaning: 'horse', voice: 'Dips low, then up', audio: '/api/audio/1efefd2bed9e9da3.mp3' },
  { pinyin: 'mà', text: '骂', meaning: 'to scold', voice: 'Drops, like “No!”', audio: '/api/audio/a22b608b4e3e805e.mp3' },
];

export default function Tones() {
  const { short, narrow } = useScreenClass();
  // 系统字号调得很大时拼音、意思、喇叭一行放不下：意思换到拼音下面
  const big = useBigText();
  const scale = useTextScale(styles.pinyin.fontSize);
  return (
    <>
      <Panel style={styles.panel} accessibilityLabel="The four tones">
        {TONES.map(({ pinyin, text, meaning, voice, audio }, i) => (
          <View key={pinyin} style={[styles.row, short && styles.rowShort, i > 0 && styles.line]}>
            {/* 读屏器先念拼音、意思、声音怎么走，再到喇叭 */}
            <View style={[styles.tone, big && styles.stacked]} accessible accessibilityLabel={`${pinyin}, ${meaning}. ${voice}`}>
              <Text style={[styles.pinyin, short && styles.pinyinShort, !big && { width: (narrow ? 60 : 68) * scale }]}>{pinyin}</Text>
              <View style={!big && styles.words}>
                <Text style={styles.meaning}>{meaning}</Text>
                <Text style={styles.voice}>{voice}</Text>
              </View>
            </View>
            <AudioPlayer text={text} audioUrl={audio} variant="soft" label={`Play ${pinyin}`} />
          </View>
        ))}
      </Panel>
      <Text style={[styles.note, short && styles.noteShort]} {...proseText}>
        No mark (<Text style={styles.bare}>ma</Text>)? Say it short and light.
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  panel: { paddingLeft: 16, paddingRight: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  rowShort: { paddingVertical: 4 },
  line: { borderTopWidth: 1, borderTopColor: ios.line },
  tone: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  pinyin: { fontSize: 30, lineHeight: 38, fontWeight: '600', letterSpacing: 0 },
  pinyinShort: { fontSize: 27, lineHeight: 34 },
  words: { flex: 1 },
  meaning: { ...textStyle.note, fontWeight: '600' },
  voice: { ...textStyle.note, color: ios.secondary },
  note: { ...textStyle.note, color: ios.secondary, marginTop: 12 },
  noteShort: { marginTop: 8 },
  bare: { fontWeight: '600', color: ios.label },
});
