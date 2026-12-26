import React from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import { Panel } from '@/components/app/Section';

/**
 * 四个声调各一个能点听的例子（开头说明里用）。录音的文件名都在这里；取不到时浏览器朗读 text 这个字。
 * 没有符号的（吗 ma、的 de）一开始学就会碰到，不说像漏印了，下面补一句。
 * 声音怎么走用英语里现成的语气说：没学过语音学的人也知道「Huh?」是往上、「No!」是往下
 */
const TONES = [
  { pinyin: 'mā', text: '妈', meaning: 'mom', voice: 'High and flat', audio: '/api/audio/f9278f7082333a24.mp3' },
  { pinyin: 'má', text: '麻', meaning: 'hemp', voice: 'Rises, like “Huh?”', audio: '/api/audio/3905f4285167e4ac.mp3' },
  { pinyin: 'mǎ', text: '马', meaning: 'horse', voice: 'Dips low, then up', audio: '/api/audio/1efefd2bed9e9da3.mp3' },
  { pinyin: 'mà', text: '骂', meaning: 'to scold', voice: 'Drops, like “No!”', audio: '/api/audio/a22b608b4e3e805e.mp3' },
];

export default function Tones() {
  return (
    <>
      <Panel className="pl-4 pr-2.5">
        {/* 横过来的手机：一行两个，不然整页要滚 */}
        <ul aria-label="The four tones" className="flat:grid flat:grid-cols-2 flat:gap-x-6">
          {TONES.map(({ pinyin, text, meaning, voice, audio }) => (
            <li key={pinyin} className="py-1.5 short:py-1 flex items-center border-t border-[#d9e0f0] first:border-t-0 flat:[&:nth-child(2)]:border-t-0">
              <span className="w-[68px] narrow:w-[60px] shrink-0 text-[30px] short:text-[27px] leading-tight font-semibold tracking-normal text-ios-label">{pinyin}</span>
              <p className="flex-1 min-w-0 text-note leading-snug">
                <span className="block font-semibold text-ios-label">{meaning}</span>
                <span className="block text-ios-secondary">{voice}</span>
              </p>
              <AudioPlayer text={text} audioUrl={audio} variant="soft" label={`Play ${pinyin}`} />
            </li>
          ))}
        </ul>
      </Panel>
      <p className="mt-3 short:mt-2 flat:mt-1 text-note text-tidy text-ios-secondary">No mark (<span className="font-semibold tracking-normal text-ios-label">ma</span>)? Say it short and light.</p>
    </>
  );
}
