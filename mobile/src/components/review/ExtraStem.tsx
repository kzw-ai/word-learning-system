import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import AudioPlayer from '@/components/AudioPlayer';
import Text from '@/components/Text';
import WordTiles from '@/components/WordTiles';
import { autoPlayOn } from '@/lib/autoPlay';
import { ios, textStyle, useScreenClass } from '@/theme';

/** 录音这么久还没出声就算放不出来，换一道题 */
const AUDIO_TIMEOUT_MS = 5_000;

/**
 * 听音选词的题干（同网页 ExtraStem）：只有一个大的播放钮，出来时自动播一遍（尊重设置里的「Play words automatically」）。
 * 一次都没出过声就放不出来的，由外面换题（onFailed）；听到过以后再放不出来，按钮变成出错的样子，照常可以答
 */
export function ListenStem({ id, audio, onPlay, onFailed }: {
  /** 题号 */
  id: string;
  audio: string;
  onPlay: () => void;
  onFailed: () => void;
}) {
  const [autoPlay] = useState(autoPlayOn);
  // 自动播的那一下还没有结果时不写字，免得「Tap to listen」闪一下
  const [state, setState] = useState<'starting' | 'waiting' | 'heard'>(autoPlay ? 'starting' : 'waiting');
  return (
    <View style={styles.listen}>
      <AudioPlayer
        text={id}
        audioUrl={audio}
        variant="hero"
        label="Play the word"
        autoPlay={autoPlay}
        recordedOnly
        timeoutMs={AUDIO_TIMEOUT_MS}
        onPlay={() => {
          setState('heard');
          onPlay();
        }}
        onBlocked={() => setState(now => (now === 'starting' ? 'waiting' : now))}
        onError={() => {
          if (state !== 'heard') onFailed();
        }}
      />
      <Text style={[styles.tip, state === 'starting' && styles.hidden]}>{state === 'heard' ? 'Tap to hear it again' : 'Tap to listen'}</Text>
    </View>
  );
}

/** 看词选意思的题干：田字格里的词。有几个读音的字带上拼音，说清问的是哪一个 */
export function MeaningStem({ word, pinyin }: { word: string; pinyin?: string | null }) {
  const { short } = useScreenClass();
  return (
    <View style={styles.meaning}>
      {/* 多一行拼音时字小一号，答完四个选项和结果面板才同时放得下 */}
      <WordTiles word={word} max={short ? 72 : pinyin ? 80 : 96} />
      {pinyin ? <Text style={styles.pinyin}>{pinyin}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  listen: { alignItems: 'center', gap: 10 },
  tip: { ...textStyle.note, fontWeight: '600', color: ios.secondary, textAlign: 'center' },
  hidden: { opacity: 0 },
  meaning: { alignItems: 'center', gap: 8 },
  pinyin: { ...textStyle.headline, letterSpacing: 0, fontWeight: '600', color: ios.pinyin, textAlign: 'center' },
});
