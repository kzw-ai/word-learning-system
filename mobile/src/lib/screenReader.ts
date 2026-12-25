import { AccessibilityInfo } from 'react-native';

let on = false;
AccessibilityInfo.isScreenReaderEnabled().then(value => { on = value; }, () => undefined);
AccessibilityInfo.addEventListener('screenReaderChanged', value => { on = value; });

/** 读屏器（VoiceOver、TalkBack）现在开着没有。在事件、effect 里问，渲染里不要读 */
export const screenReaderOn = () => on;

/** 焦点什么时候移完：在这以前开口的会被打断（useReaderFocus 记，announce 看） */
let settledAt = 0;

/** 换了内容，过 wait 毫秒要移焦点。系统收到以后自己还要拖差不多一秒才移过去 */
export const focusMovesIn = (wait: number): void => { settledAt = Date.now() + wait + 1000; };

/** 焦点正要移的话等它移完再念。先让出一拍：同一次更新里，提示的 effect 可能比移焦点的先跑。返回的函数取消还没念的 */
export const afterFocusMoves = (speak: () => void): (() => void) => {
  let timer = setTimeout(() => {
    timer = setTimeout(speak, Math.max(0, settledAt - Date.now()));
  });
  return () => clearTimeout(timer);
};
