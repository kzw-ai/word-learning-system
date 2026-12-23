import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ClipboardCheck, Layers, CalendarClock } from 'lucide-react';
import { NavButton } from '@/components/app/NavBar';
import { PrimaryButton } from '@/components/app/PillButton';
import { safeGetItem, safeSetItem } from '@/src/lib/guestIdentity';

/**
 * 新用户引导：第一次打开首页时说明怎么学。三步对应论文的学习流程：
 * VKS 自评定入口 → 字、词、搭配、例句、练习逐步学 → 按复习计划回来复习。
 */

const SEEN_KEY = 'learningSystem.onboardingSeen';

const STEPS = [
  {
    icon: ClipboardCheck,
    title: 'Start with a quick self\u2011check',
    body: 'Each new word begins with one question: how well do you know it? Your answer decides where you start, so you never redo what you already know.',
  },
  {
    icon: Layers,
    title: 'Learn it step by step',
    body: 'Characters\u00a0→ word\u00a0→ phrases\u00a0→ example\u00a0sentences\u00a0→ practice. You see the parts first, then use the whole word.',
  },
  {
    icon: CalendarClock,
    title: 'Come back to review',
    body: 'Each word comes back a few times over the next two weeks, then less often. Today’s review shows what\u00a0is\u00a0due.',
  },
] as const;

// localStorage 不可用（隐私模式、禁用站点数据）时写不进去：至少在这次打开期间记住已关闭
let seenInMemory = false;

/** 本设备是否已看过引导 */
export const onboardingSeen = () => seenInMemory || safeGetItem(SEEN_KEY) === '1';

const FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function Onboarding({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // 打开前焦点所在的元素（如「How it works」），关闭后把焦点还给它
  const returnFocusRef = useRef<Element | null>(null);

  // 关掉即记为看过（跳过也算），之后不再自动弹出
  const close = useCallback(() => {
    seenInMemory = true;
    safeSetItem(SEEN_KEY, '1');
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (open) {
      returnFocusRef.current = document.activeElement;
    } else if (returnFocusRef.current instanceof HTMLElement && returnFocusRef.current.isConnected) {
      returnFocusRef.current.focus();
      returnFocusRef.current = null;
    }
  }, [open]);

  // 每次打开都从第一步开始。单独成一个 effect：下面的键盘监听随 close 重挂，
  // 父组件每次渲染都会传入新的 onClose，放在一起会把用户翻到的页数重置
  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      // 别的标签页换了账号、页面被提示层盖住设成 inert（见 LearningContext）：键盘归提示层。
      // inert 拦不住挂在 window 上的监听，不判断的话 Tab 会被拦下、Escape 会关掉背后的引导并记成看过
      if (document.getElementById('__next')?.hasAttribute('inert')) return;
      if (event.key === 'Escape') {
        close();
        return;
      }
      // 焦点在弹层本身上（刚打开、刚翻页）：回车等于点主按钮
      if (event.key === 'Enter' && !(event.target instanceof Element && event.target.closest('button'))) {
        event.preventDefault();
        if (!event.repeat) primaryRef.current?.click();
        return;
      }
      // Tab 只在弹层里循环，不跳到背后的页面
      if (event.key === 'Tab' && dialogRef.current) {
        const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        const inside = dialogRef.current !== document.activeElement && dialogRef.current.contains(document.activeElement);
        if (event.shiftKey && (document.activeElement === first || !inside)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  // 打开和翻页时把焦点放到弹层上：读屏器从标题念起，回车往下走。不放在按钮上：一打开按钮就套着一圈焦点框，像被选中了
  // 横屏手机上卡片比屏幕高：不跟着焦点滚到底，从标题开始看
  useEffect(() => {
    if (open) dialogRef.current?.focus({ preventScroll: true });
  }, [open, index]);

  if (!open) return null;

  const last = index === STEPS.length - 1;

  return (
    // 能纵向滚动：横过来的手机、放大字号时卡片比屏幕高，也能滚到「Skip」和按钮
    <div className="fixed inset-0 z-50 flex flex-col items-center overflow-y-auto bg-black/40 animate-in fade-in duration-200 motion-reduce:animate-none">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        aria-describedby="onboarding-body"
        tabIndex={-1}
        // 换号提示层盖着时打开的话，焦点进不来；提示层收起时按这个标记把焦点交给它（见 LearningContext）
        data-autofocus=""
        className="mt-auto sm:my-auto shrink-0 w-full max-w-[480px] bg-ios-surface text-ios-label rounded-t-[22px] sm:rounded-[22px] px-6 desk:px-8 pt-3 desk:pt-5 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] desk:pb-8 outline-none animate-in slide-in-from-bottom-8 sm:slide-in-from-bottom-0 sm:zoom-in-95 duration-200 motion-reduce:animate-none"
      >
        <div className="flex items-center justify-between min-h-11 mb-3 desk:mb-4 -mx-1">
          {/* 第一页没有上一页；位置留着，右边的 Skip 不动 */}
          {index > 0 ? <NavButton direction="back" onClick={() => setIndex(index - 1)}>Back</NavButton> : <span />}
          <NavButton onClick={close}>Skip</NavButton>
        </div>

        {/* 三页叠在同一格里，高度按最长的一页：翻页时弹层不忽高忽低，按钮不动 */}
        <div className="grid mb-6">
          {STEPS.map(({ icon: Icon, title, body }, i) => (
            <div key={title} className={`[grid-area:1/1] ${i === index ? '' : 'invisible'}`} aria-hidden={i !== index}>
              <div className="w-14 h-14 rounded-2xl bg-ios-fill text-ios-secondary [@media(max-height:500px)]:hidden flex items-center justify-center mb-4">
                <Icon size={28} aria-hidden="true" />
              </div>
              <h2 id={i === index ? 'onboarding-title' : undefined} className="text-2xl font-bold leading-tight text-balance mb-2">{title}</h2>
              <p id={i === index ? 'onboarding-body' : undefined} className="text-[17px] text-ios-secondary leading-relaxed text-tidy">{body}</p>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-center gap-2 mb-6" role="img" aria-label={`${index + 1} of ${STEPS.length}`}>
          {STEPS.map((s, i) => (
            <span
              key={s.title}
              className={`h-2 rounded-full transition-[width,background-color] ${i === index ? 'w-6 bg-ios-label' : 'w-2 bg-ios-separator'}`}
            />
          ))}
        </div>

        <PrimaryButton ref={primaryRef} onClick={() => (last ? close() : setIndex(index + 1))}>
          {last ? 'Get started' : 'Next'}
        </PrimaryButton>
      </div>
    </div>
  );
}
