import React from 'react';
import { NoticeLine } from '@/components/app/icons';
import HandwritingPad from '@/components/learning/HandwritingPad';
import type { Stroke } from '@/src/lib/handwriting';
import type { FillMode } from '@/src/lib/exercise/questions';

/** 画板里的小按钮（撤销、清空、换输入方式）：白色小胶囊 */
const ToolButton = (props: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button
    type="button"
    {...props}
    className="h-11 px-4 narrow:px-2.5 rounded-full bg-ios-surface text-note font-semibold text-ios-label whitespace-nowrap enabled:hover:bg-ios-fill enabled:active:bg-ios-fill disabled:text-ios-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
  />
);

/**
 * 填字题的作答区，放在题目画板里：手写格（撤销、清空），或者打字的输入框，两种随时能换。
 * 写了什么、打了什么由外面拿着；locked 是正在判分，这时不能再改
 */
export default function FillAnswer({ mode, strokes, onStrokes, text, onText, onSubmit, onTypeInstead, onWriteInstead, locked, needHanzi, writeUnavailable, inputRef }: {
  mode: FillMode;
  strokes: Stroke[];
  onStrokes: (strokes: Stroke[]) => void;
  text: string;
  onText: (text: string) => void;
  /** 打字时按回车 */
  onSubmit: () => void;
  onTypeInstead: () => void;
  onWriteInstead: () => void;
  locked: boolean;
  /** 只打了拼音：提示要打汉字 */
  needHanzi: boolean;
  /** 笔画数据取不到、判不了手写：说明为什么改成打字 */
  writeUnavailable: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  if (mode === 'write') {
    return (
      <div className="[container-type:inline-size] flat:[container-type:normal] flex-1 pt-4 short:pt-3 flex flex-col items-center justify-center gap-3 flat:col-start-2 flat:row-start-1 flat:row-span-2 flat:pt-0 flat:flex-row">
        <HandwritingPad strokes={strokes} onChange={onStrokes} disabled={locked} />
        <div className="flex flat:flex-col gap-2 narrow:gap-1.5">
          <ToolButton disabled={locked || strokes.length === 0} onClick={() => onStrokes(strokes.slice(0, -1))}>Undo</ToolButton>
          <ToolButton disabled={locked || strokes.length === 0} onClick={() => onStrokes([])}>Clear</ToolButton>
          <ToolButton disabled={locked} onClick={onTypeInstead}>Type instead</ToolButton>
        </div>
      </div>
    );
  }
  return (
    <div className="flex-1 pt-6 short:pt-4 flex flex-col items-center justify-center gap-3 flat:col-start-2 flat:row-start-1 flat:row-span-2 flat:pt-0">
      {/* 打字作答：可用系统输入法（拼音或手写输入） */}
      <div className="relative w-full max-w-[272px] flat:w-[272px]">
        <input
          ref={inputRef}
          type="text"
          value={text}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            // 拼音输入法用回车确认候选词时不算提交（Safari 上这次回车 isComposing 为真，或 keyCode 是 229）
            if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
            if (e.key === 'Enter' && text.trim() && !locked) onSubmit();
          }}
          disabled={locked}
          autoComplete="off"
          // iPad 的英文键盘会把打的拼音「更正」成英文词，提示随即被清掉；再自动切成大写，回车就带着 Shift，按了没反应
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="go"
          aria-label="Type the missing character"
          lang="zh-CN"
          data-fill-input
          className="peer w-full h-[88px] short:h-[72px] px-4 text-center text-[40px] rounded-tile bg-ios-surface text-ios-label outline-none focus:ring-2 focus:ring-ios-tint"
        />
        {/* 不用 placeholder：它按输入文字的大字号对齐，小字会偏低。光标进了框就收起：居中的光标会压在这行字上 */}
        {!text && <span className="absolute inset-0 flex peer-focus:hidden items-center justify-center pointer-events-none text-body text-ios-secondary" aria-hidden="true">Type here</span>}
      </div>
      {needHanzi && <NoticeLine role="alert" data-need-hanzi="">Type a Chinese character, not pinyin.</NoticeLine>}
      {writeUnavailable && <NoticeLine role="alert">Couldn’t check handwriting right now. Type the character instead.</NoticeLine>}
      <div className="flex items-center gap-3">
        {/* 电脑上没装中文输入法的人打不出来，说清楚这里可以改用鼠标写 */}
        <span className="hidden mouse:inline text-note text-ios-secondary">No Chinese keyboard?</span>
        <ToolButton onClick={onWriteInstead}>Write instead</ToolButton>
      </div>
    </div>
  );
}
