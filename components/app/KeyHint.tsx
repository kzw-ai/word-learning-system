import React from 'react';

/** 快捷键说明：只在用鼠标的电脑上显示，跟在主按钮下面 */
export const KeyHint = ({ children, off = false, onCard = false }: {
  children: React.ReactNode;
  /** 这会儿按键没用（内容还没到）：占着位置，不显示 */
  off?: boolean;
  /** 放在白卡片里：键帽改用浅灰底，白底看不出是个键 */
  onCard?: boolean;
}) => (
  <p className={`${off ? 'invisible ' : ''}${onCard ? '[&_kbd]:bg-ios-bg ' : ''}hidden desk:mouse:block mt-3 laptop:mt-2 text-center text-[15px] text-ios-secondary`}>{children}</p>
);

export const Key = ({ children }: { children: React.ReactNode }) => (
  <kbd className="inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-md bg-ios-surface font-sans text-sm font-semibold text-ios-label">{children}</kbd>
);
