import { useEffect, useRef, type RefObject } from 'react';

interface AnswerKeys {
  /** 现在能选的选项有几个；填字题、答完以后是 0 */
  optionCount: number;
  onChoose: (index: number) => void;
  /** 连词成句：退格键拿回最后放上去的那块 */
  onBack?: () => void;
  /** 这一刻的主按钮（Check、Continue、Write it again）：回车等于点它，禁用时点不动 */
  primary: RefObject<HTMLButtonElement | null>;
  /** 答完以后正确答案的发音按钮外面那层；没有发音时为空，空格照常滚动页面 */
  audio: RefObject<HTMLElement | null>;
}

// 单选框不算打字的地方：选完接着按回车就是要继续
const TYPING = 'input:not([type="radio"]), textarea, select, [contenteditable="true"]';

/** 选项上标的是字母，数字键也认：1 和 A 都是第一项 */
const optionIndex = ({ key, code, shiftKey }: KeyboardEvent): number => {
  if (/^[1-9]$/.test(key)) return Number(key) - 1;
  if (/^[a-z]$/i.test(key)) return key.toLowerCase().charCodeAt(0) - 97;
  // 泰文、俄文这类键盘布局按出来的不是拉丁字母，法文键盘不按 Shift 时数字键打出的是符号：按键的位置认
  const position = shiftKey ? null : /^(?:Digit([1-9])|Key([A-Z]))$/.exec(code);
  if (position?.[1]) return Number(position[1]) - 1;
  if (position?.[2]) return position[2].charCodeAt(0) - 65;
  return -1;
};

/**
 * 做题的快捷键：1 到 4（或 A 到 D）选答案，回车提交、继续，空格听发音。
 * 都是替学习者点页面上的按钮，点按钮时的检查（禁用、正在判分、正在离开）和埋点照旧。
 */
export const useAnswerKeys = (keys: AnswerKeys) => {
  const latest = useRef(keys);
  latest.current = keys;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      // 拼音输入法正在选字（Safari 上确认候选词的那次回车 keyCode 是 229）
      if (event.isComposing || event.keyCode === 229) return;
      // 别的标签页换了账号、页面被提示层盖住（见 LearningContext）：键盘归提示层
      if (document.getElementById('__next')?.hasAttribute('inert')) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(TYPING)) return;
      const { optionCount, onChoose, onBack, primary, audio } = latest.current;

      if (event.key === 'Backspace' && onBack) {
        event.preventDefault();
        onBack();
        return;
      }

      const index = optionIndex(event);
      if (index >= 0 && index < optionCount) {
        event.preventDefault();
        // 按住不放只算一次
        if (event.repeat) return;
        onChoose(index);
        // 焦点还留在刚才用鼠标点的选项、用 Tab 移到的按钮上时，接着按回车是点那个按钮（选回旧答案、离开页面）：
        // 用按键选了答案，回车就该是提交
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.closest('button, a[href], [role="button"], input[type="radio"]')) active.blur();
        return;
      }
      // Shift+空格是往上翻页，别的组合键也归浏览器
      if ((event.key !== 'Enter' && event.key !== ' ') || event.shiftKey) return;
      // 焦点在别的按钮上（用 Tab 移过去的）：回车、空格归那个按钮。选好的选项除外：再点一次它没有意义，
      // 鼠标点完选项接着按回车就是要提交
      const button = target?.closest('button, a[href], [role="button"]');
      if (button && button.getAttribute('aria-pressed') !== 'true') return;
      if (event.key === 'Enter') {
        event.preventDefault();
        // 按住不放不算：提交后会接着点掉刚出来的 Continue，看不到反馈
        if (!event.repeat) primary.current?.click();
        return;
      }
      const play = audio.current?.querySelector('button');
      if (!play) return;
      event.preventDefault();
      if (!event.repeat) play.click();
    };
    // 用鼠标点过的按钮（发音、撤销、重播）不留住焦点：不然接着按回车是再点它一次，提交、继续就没反应。
    // 用键盘按的（detail 为 0）照常留在按钮上
    const onClick = (event: MouseEvent) => {
      if (event.detail === 0) return;
      const button = document.activeElement?.closest<HTMLElement>('button');
      // 只管点的那个：点开菜单后焦点已经移到菜单第一项上，不能把它也撤掉。
      // 看点击经过了哪些元素，不看 event.target 现在在哪：点喇叭时图标马上换成转圈，点到的那个图标已经不在页面上了
      if (button && event.composedPath().includes(button) && button.getAttribute('aria-pressed') === null) button.blur();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onClick);
    };
  }, []);
};
