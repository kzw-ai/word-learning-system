import React from 'react';

/** 快捷键说明：只在用鼠标的电脑上显示，跟在主按钮下面 */
export const KeyHint = ({ children, off = false, onCard = false }: {
  children: React.ReactNode;
  /** 这会儿按键没用（内容还没到）：占着位置，不显示 */
  off?: boolean;
  /** 放在画板（浅灰底）里：键帽改用白底，不然看不出是个键 */
  onCard?: boolean;
}) => (
  <p className={`${off ? 'invisible ' : ''}${onCard ? '[&_kbd]:bg-ios-surface ' : ''}hidden mouse:block mt-2.5 text-center text-cap text-ios-secondary`}>{children}</p>
);

export const Key = ({ children }: { children: React.ReactNode }) => (
  <kbd className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded-md bg-ios-bg font-sans text-cap font-semibold text-ios-label">{children}</kbd>
);
