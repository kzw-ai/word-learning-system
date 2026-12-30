import React from 'react';

/**
 * 打字作答的输入框：用系统输入法（拼音或手写输入），回车提交。填字题打一个字，五级的打整词（word）打几个字，字小一号。
 * placeholder 自己画：真的那个按输入文字的大字号对齐，小字会偏低；光标进了框就收起，居中的光标会压在这行字上
 */
export default function HanziInput({ value, onChange, onSubmit, locked, label, word = false, inputRef }: {
  value: string;
  onChange: (value: string) => void;
  /** 按回车。正在选候选词时的回车不算 */
  onSubmit: () => void;
  locked: boolean;
  label: string;
  word?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  return (
    <div className="relative w-full max-w-[272px] flat:w-[272px]">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // 拼音输入法用回车确认候选词时不算提交（Safari 上这次回车 isComposing 为真，或 keyCode 是 229）
          if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
          if (e.key === 'Enter' && value.trim() && !locked) onSubmit();
        }}
        disabled={locked}
        autoComplete="off"
        // iPad 的英文键盘会把打的拼音「更正」成英文词，提示随即被清掉；再自动切成大写，回车就带着 Shift，按了没反应
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="go"
        aria-label={label}
        lang="zh-CN"
        data-fill-input
        className={`peer w-full ${word ? 'h-[72px] short:h-[64px] text-[32px]' : 'h-[88px] short:h-[72px] text-[40px]'} px-4 text-center rounded-tile bg-ios-surface text-ios-label outline-none focus:ring-2 focus:ring-ios-tint`}
      />
      {!value && <span className="absolute inset-0 flex peer-focus:hidden items-center justify-center pointer-events-none text-body text-ios-secondary" aria-hidden="true">Type here</span>}
    </div>
  );
}
