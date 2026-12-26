import React, { useRef } from 'react';
import AudioPlayer from '@/components/AudioPlayer';
import { NoticeLine } from '@/components/app/icons';
import { useGlossFit } from '@/components/exercise/Gloss';
import { OptionNote, type WrongOption } from '@/components/exercise/OptionNote';
import { OptionTile, type OptionState } from '@/components/learning/OptionTile';
import { hasLongOptions, isHanzi } from '@/src/lib/exercise/questions';

const SPOKEN: Partial<Record<OptionState, string>> = { right: '(correct answer)', wrong: '(your answer)', tried: '(not this one)' };

/**
 * 选择题的选项：两列大方块，有英文或四个字以上的排成一列。第一次选错先不揭晓，划掉那一项（eliminated）再选一次；
 * 揭晓（revealed）以后几个选项都留着，标出正确的和选错的
 */
export default function OptionGrid({ options, answer, selected, eliminated, revealed, optionAudio, wrongOf, onChoose, onPlay, gridRef, noticeRef, answerAudioRef, draw, waiting = false }: {
  options: string[];
  answer: string;
  selected: string;
  eliminated: string[];
  revealed: boolean;
  optionAudio?: Record<string, string>;
  /** 选错的那一项是什么词、什么意思，写在「再选一个」下面 */
  wrongOf: (option: string) => WrongOption | null;
  onChoose: (option: string) => void;
  onPlay?: (index: number) => void;
  gridRef?: React.Ref<HTMLDivElement>;
  /** 「再选一个」那句提示：刚点的那一项划掉后就禁用了，焦点移到这里 */
  noticeRef?: React.Ref<HTMLDivElement>;
  /** 正确答案的发音按钮外面那层：按空格就放它 */
  answerAudioRef?: React.Ref<HTMLDivElement>;
  /** 选项照笔画画，不写字（补部件）：没有发音 */
  draw?: (option: string) => React.ReactNode;
  /** 选项还没画出来：不能选，也不像能按的 */
  waiting?: boolean;
}) {
  const long = !draw && hasLongOptions(options);
  const wrong = eliminated.length > 0 && !revealed ? wrongOf(eliminated[eliminated.length - 1]) : null;
  const wrongRef = useRef<HTMLDivElement>(null);
  useGlossFit(wrongRef);
  // 三个字的词：字小一号，答完以后喇叭、勾叉不压在字上
  const tight = !long && options.some(option => Array.from(option).length > 2);
  const stateOf = (option: string): OptionState => {
    if (revealed && option === answer) return 'right';
    if (revealed && option === selected) return 'wrong';
    if (eliminated.includes(option)) return 'tried';
    if (revealed || waiting) return 'dimmed';
    return option === selected ? 'picked' : 'idle';
  };
  return (
    <>
      <div ref={gridRef} className={`scroll-my-3 grid gap-3 ${long ? 'short:gap-2.5 flat:gap-1.5' : 'grid-cols-2'}`}>
        {options.map((option, index) => {
          const state = stateOf(option);
          const letter = String.fromCharCode(65 + index);
          const hanzi = isHanzi(option);
          // 答完才给发音（正确答案和自己选的那项）：答题前能听，释义题就能凭读音选、绕过认字，
          // 第一次作答的正确率偏高，复习次数跟着变少。先凭字形作答，答完再把音和形连起来
          const withAudio = hanzi && !draw && (state === 'right' || state === 'wrong');
          return (
            <div key={index} className="relative">
              <OptionTile
                state={state}
                long={long}
                tight={tight}
                hotkey={revealed || waiting ? undefined : index + 1}
                disabled={revealed || waiting || state === 'tried'}
                onClick={() => onChoose(option)}
                aria-pressed={option === selected}
                className={long ? '!min-h-[54px] short:!min-h-[48px] flat:!min-h-[40px] !py-1.5 flat:!py-1' : undefined}
              >
                {/* 选项的中文要用中文语音读，所以不用 aria-label（它整条按英文读） */}
                <span className="sr-only">{letter}. </span>
                {draw ? <><span lang="zh-CN" className="sr-only">{option}</span>{draw(option)}</> : hanzi ? <span lang="zh-CN">{option}</span> : option}
                {SPOKEN[state] && <span className="sr-only">{SPOKEN[state]}</span>}
              </OptionTile>
              {/* 与选项按钮并列而非嵌套：<button> 里不能再放 <button> */}
              {withAudio && (
                <div ref={state === 'right' ? answerAudioRef : undefined} className={`absolute top-1/2 -translate-y-1/2 ${long ? 'right-12' : tight ? 'left-0' : 'left-1 narrow:left-0'}`}>
                  <AudioPlayer
                    text={option.replace(/（[^）]*）/g, '')}
                    audioUrl={optionAudio?.[option]}
                    language="zh-CN"
                    label={state === 'right' ? 'Play the correct answer' : 'Play your answer'}
                    onPlay={() => onPlay?.(index)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {eliminated.length > 0 && !revealed && (
        <div ref={noticeRef} tabIndex={-1} className="mt-4 outline-none scroll-mb-5">
          <div ref={wrongRef}>
            <NoticeLine role="status" className="px-1">
              Not quite. Try another one.
              {wrong && <span className="block mt-0.5 font-normal text-ios-secondary" data-wrong-option=""><OptionNote option={wrong} /></span>}
            </NoticeLine>
          </div>
        </div>
      )}
    </>
  );
}
