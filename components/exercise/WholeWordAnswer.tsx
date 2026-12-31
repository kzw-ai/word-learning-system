import React from 'react';
import { InfoLine, NoticeLine } from '@/components/app/icons';
import { ToolButton } from '@/components/exercise/FillAnswer';
import HanziInput from '@/components/exercise/HanziInput';

/** 打整词时还没交上去的那句话：also 打的词也说得通，请他换一个（不算错）；pinyin 只打了拼音 */
export type TypedNotice = 'also' | 'pinyin' | null;

/**
 * 五级「打出整个词」的作答区：系统输入法的输入框，想不起来可以要第一个字。没有手写：要的是整个词。
 * 打了什么、给没给第一个字由外面拿着；判的办法见 src/lib/exercise/upper.ts 的 gradeWholeWord
 */
export default function WholeWordAnswer({ text, onText, onSubmit, notice, hint, onShowHint, inputRef }: {
  text: string;
  onText: (text: string) => void;
  onSubmit: () => void;
  notice: TypedNotice;
  /** 给出来的第一个字；还没给是 null */
  hint: string | null;
  /** 要第一个字。照着再打的时候答案就在上面，不给这个按钮 */
  onShowHint?: () => void;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  return (
    <div className="pt-5 short:pt-4 flex flex-col items-center gap-3 flat:col-start-2 flat:row-start-1 flat:row-span-2 flat:pt-0 flat:max-w-[272px] flat:justify-center">
      <HanziInput word value={text} onChange={onText} onSubmit={onSubmit} locked={false} label="Type the missing word" inputRef={inputRef} />
      {notice === 'also' && <InfoLine role="status" data-also="">That works too. We’re looking for another word.</InfoLine>}
      {notice === 'pinyin' && <NoticeLine role="alert" data-need-hanzi="">Type Chinese characters, not pinyin.</NoticeLine>}
      {/* 提示换在按钮原来的地方，上面的输入框不动 */}
      {hint ? (
        <p role="status" className="min-h-[44px] flex items-center gap-2 text-body text-ios-secondary" data-first-character="">
          It starts with
          <b className="px-2.5 py-0.5 rounded-lg bg-ios-surface font-zh font-medium text-[24px] leading-tight text-ios-label" lang="zh-CN">{hint}</b>
        </p>
      ) : onShowHint && <ToolButton onClick={onShowHint} data-show-hint="">Show the first character</ToolButton>}
    </div>
  );
}
