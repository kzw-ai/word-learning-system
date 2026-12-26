import React, { useEffect, useRef } from 'react';
import { NoticeLine } from '@/components/app/icons';
import HandwritingPad from '@/components/learning/HandwritingPad';
import { noteClick, useCarriedPress } from '@/src/hooks/useClickSettle';
import type { Stroke } from '@/src/lib/handwriting';
import type { FillMode } from '@/src/lib/exercise/questions';

/**
 * 画板里的小按钮（撤销、清空、换输入方式）：白色小胶囊。beside：矮屏上在手写格右边竖着排，窄一点，字可以折成两行。
 * 刚换上来的不收同一处连点的第二下：点了「Show me」它就没了，别的按钮挪到它的位置，连点两下会变成打字
 */
const ToolButton = ({ beside = false, onClick, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { beside?: boolean }) => {
  const carried = useCarriedPress();
  return <button
    type="button"
    {...props}
    onClick={(event) => {
      if (carried(event)) return;
      noteClick(event);
      onClick?.(event);
    }}
    className={`h-11 px-4 narrow:px-2.5 rounded-full bg-ios-surface text-note font-semibold text-ios-label whitespace-nowrap ${beside ? 'short:w-full short:px-1 short:whitespace-normal short:leading-[1.1] short:narrow:px-0.5 short:narrow:text-cap short:narrow:leading-[1.1] flat:w-auto flat:px-4 flat:whitespace-nowrap ' : ''}enabled:hover:bg-ios-fill enabled:active:bg-ios-fill disabled:text-ios-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint`}
  />;
};

/**
 * 填字题的作答区，放在题目画板里：手写格（撤销、清空），或者打字的输入框，两种随时能换。
 * 写了什么、打了什么由外面拿着；locked 是正在判分，这时不能再改
 */
export default function FillAnswer({ mode, strokes, onStrokes, text, onText, onSubmit, onTypeInstead, onWriteInstead, locked, needHanzi, writeUnavailable, inputRef, trace, onShowMe, beginner = false }: {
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
  /** 照着描：垫在手写格里的字 */
  trace?: string[] | null;
  /** 一、二级默写时：想不起来，按没写出来算，接着照着写一遍 */
  onShowMe?: () => void;
  /**
   * 一、二级：打了拼音时顺带说可以手写，初学者多半没装中文输入法，打不出来。写字题上面多一行英文、下面多一个「Show me」，
   * 矮屏上小按钮排到手写格右边，才都看得见
   */
  beginner?: boolean;
}) {
  // 句子和英文都折两行时，矮屏上（375×553，iPhone SE 的 Safari）格子下边和「Show me」在底栏后面：出题时滚到刚好露全。
  // 格子上手指拖不动页面，不滚的话初学者不知道下面还有按钮
  const padRef = useRef<HTMLDivElement>(null);
  const recall = Boolean(onShowMe);
  useEffect(() => {
    if (!beginner || mode !== 'write') return;
    const frame = requestAnimationFrame(() => padRef.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [beginner, mode, recall]);
  if (mode === 'write') {
    return (
      <div ref={padRef} className={`scroll-mb-2 [container-type:inline-size] flat:[container-type:normal] flex-1 pt-4 short:pt-3 flex flex-col items-center justify-center gap-3 ${beginner ? 'short:flex-row short:gap-2 flat:gap-3 ' : ''}flat:col-start-2 flat:row-start-1 flat:row-span-2 flat:pt-0 flat:flex-row`}>
        <HandwritingPad strokes={strokes} onChange={onStrokes} disabled={locked} trace={trace} toolsBeside={beginner} />
        <div key={onShowMe ? 'recall' : 'copy'} className={`flex gap-2 narrow:gap-1.5 ${onShowMe ? 'flex-wrap justify-center max-w-[260px] ' : ''}${beginner ? 'short:flex-col short:flex-nowrap short:max-w-none short:flex-1 short:gap-2 short:narrow:gap-1 flat:flex-none ' : ''}flat:flex-col`}>
          <ToolButton beside={beginner} disabled={locked || strokes.length === 0} onClick={() => onStrokes(strokes.slice(0, -1))}>Undo</ToolButton>
          <ToolButton beside={beginner} disabled={locked || strokes.length === 0} onClick={() => onStrokes([])}>Clear</ToolButton>
          <ToolButton beside={beginner} disabled={locked} onClick={onTypeInstead}>Type instead</ToolButton>
          {onShowMe && <ToolButton beside={beginner} disabled={locked} onClick={onShowMe} data-show-me="">Show me</ToolButton>}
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
      {needHanzi && <NoticeLine role="alert" data-need-hanzi="">Type a Chinese character, not pinyin{beginner && !writeUnavailable && <>, or <button type="button" onClick={event => { noteClick(event); onWriteInstead(); }} className="-my-3 py-3 font-semibold text-ios-tint underline underline-offset-2 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint">write it instead</button></>}.</NoticeLine>}
      {writeUnavailable && <NoticeLine role="alert">Couldn’t check handwriting right now. Type the character instead.</NoticeLine>}
      <div className="flex items-center gap-3">
        {/* 电脑上没装中文输入法的人打不出来，说清楚这里可以改用鼠标写 */}
        <span className="hidden mouse:inline text-note text-ios-secondary">No Chinese keyboard?</span>
        <ToolButton onClick={onWriteInstead}>Write instead</ToolButton>
      </div>
    </div>
  );
}
