import React, { useState } from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import WordTiles from '@/components/learning/WordTiles';
import { autoPlayOn } from '@/src/lib/autoPlay';

/** 录音这么久还没出声就算放不出来，换一道题 */
const AUDIO_TIMEOUT_MS = 5_000;

/**
 * 听音选词的题干：只有一个大的播放钮，出来时自动播一遍（尊重设置里的「Play words automatically」）。
 * 一次都没出过声就放不出来的，由外面换题（onFailed）；听到过以后再放不出来，按钮变成出错的样子，照常可以答
 */
export const ListenStem = ({ id, audio, buttonRef, onPlay, onFailed }: {
  /** 题号 */
  id: string;
  audio: string;
  /** 播放钮外面那层：按空格就放它 */
  buttonRef?: React.Ref<HTMLSpanElement>;
  onPlay: () => void;
  onFailed: () => void;
}) => {
  const [autoPlay] = useState(autoPlayOn);
  // 自动播的那一下还没有结果时不写字，免得「Tap to listen」闪一下
  const [state, setState] = useState<'starting' | 'waiting' | 'heard'>(autoPlay ? 'starting' : 'waiting');
  return (
    <div className="flex flex-col items-center gap-2.5">
      <span ref={buttonRef} className="inline-flex">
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
          onBlocked={() => setState('waiting')}
          onError={() => {
            if (state !== 'heard') onFailed();
          }}
        />
      </span>
      <p className={`text-note font-semibold text-ios-secondary ${state === 'starting' ? 'invisible' : ''}`}>{state === 'heard' ? 'Tap to hear it again' : 'Tap to listen'}</p>
    </div>
  );
};

/** 看词选意思的题干：田字格里的词。有几个读音的字带上拼音，说清问的是哪一个 */
export const MeaningStem = ({ word, pinyin }: { word: string; pinyin?: string | null }) => {
  const count = Array.from(word).length;
  const width = (size: number) => `${count * size + (count - 1) * 8}px`;
  // 多一行拼音时字小一号，答完四个选项和结果面板才同时放得下
  const size = pinyin ? 80 : 96;
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="w-[var(--tiles)] short:w-[var(--tiles-short)] max-w-full" style={{ '--tiles': width(size), '--tiles-short': width(72) } as React.CSSProperties}>
        <WordTiles word={word} max={size} />
      </div>
      {pinyin && <p className="text-headline font-semibold tracking-normal text-ios-pinyin">{pinyin}</p>}
    </div>
  );
};
