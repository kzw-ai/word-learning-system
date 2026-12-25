import React, { useCallback, useEffect, useRef, useState } from 'react';
import NavBar, { NavButton, NavIconButton } from '@/components/app/NavBar';
import { PrimaryButton } from '@/components/app/PillButton';
import { ReviewArt, SelfCheckArt, StepsArt } from '@/components/OnboardingArt';
import { safeGetItem, safeSetItem } from '@/src/lib/guestIdentity';

/**
 * 新用户引导：第一次打开首页时说明怎么学。三步对应论文的学习流程：
 * VKS 自评定入口 → 字、词、搭配、例句、练习逐步学 → 按复习计划回来复习。
 */

const SEEN_KEY = 'learningSystem.onboardingSeen';

const STEPS = [
  {
    art: SelfCheckArt,
    title: 'Start with a quick self\u2011check',
    body: 'Each new word begins with one question: how well do you know it? Your answer decides where you start, so you never redo what you already know.',
  },
  {
    art: StepsArt,
    title: 'Learn it step by step',
    body: 'Characters\u00a0→ word\u00a0→ phrases\u00a0→ example\u00a0sentences\u00a0→ practice. You see the parts first, then use the whole word.',
  },
  {
    art: ReviewArt,
    title: 'Come back to review',
    body: 'Each word comes back a few times over the next two weeks, then less often. The Review tab shows what’s\u00a0due.',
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

  // 刚收起：同一处露出来的是标签栏、列表。连点 Get started 的第二下会把人带去别的页面，先垫一层透明的接住（同 useCarriedClickGuard 的半秒）
  const [justClosed, setJustClosed] = useState(false);
  useEffect(() => {
    if (!justClosed) return;
    const timer = setTimeout(() => setJustClosed(false), 500);
    return () => clearTimeout(timer);
  }, [justClosed]);

  // 关掉即记为看过（跳过也算），之后不再自动弹出
  const close = useCallback(() => {
    seenInMemory = true;
    safeSetItem(SEEN_KEY, '1');
    setJustClosed(true);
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
  // 横屏手机上面板比屏幕高：不跟着焦点滚到底，从标题开始看
  useEffect(() => {
    if (open) dialogRef.current?.focus({ preventScroll: true });
  }, [open, index]);

  if (!open) return justClosed ? <div className="fixed inset-0 z-50" aria-hidden="true" /> : null;

  const last = index === STEPS.length - 1;

  return (
    // 能纵向滚动：横过来的手机、放大字号时面板比屏幕高，也能滚到「Skip」和按钮。电脑上 fixed 以手机面板为界（见 styles/globals.css 的 .app-shell）
    <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-ios-label/40 animate-in fade-in duration-200 motion-reduce:animate-none">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        aria-describedby="onboarding-body"
        tabIndex={-1}
        // 换号提示层盖着时打开的话，焦点进不来；提示层收起时按这个标记把焦点交给它（见 LearningContext）
        data-autofocus=""
        className="sheet-up mt-auto mx-auto shrink-0 w-full max-w-[480px] bg-ios-surface text-ios-label rounded-t-[28px] pt-2 pb-[calc(var(--safe-b)+0.5rem)] outline-none"
      >
        <NavBar
          // 第一页没有上一页；右边的 Skip 不动
          left={index > 0 && <NavIconButton kind="back" label="Back" onClick={() => setIndex(index - 1)} />}
          right={<NavButton onClick={close}>Skip</NavButton>}
        />

        <div className="px-5">
          {/* 三页叠在同一格里，高度按最长的一页：翻页时面板不忽高忽低，按钮不动 */}
          <div className="mt-1 grid grid-cols-[minmax(0,1fr)]">
            {STEPS.map(({ art: Art, title, body }, i) => (
              <div key={title} className={`[grid-area:1/1] ${i === index ? '' : 'invisible'}`} aria-hidden={i !== index}>
                {/* 横过来的手机、上下分屏放不下图 */}
                <div className="[@media(max-height:499px)]:hidden" aria-hidden="true"><Art /></div>
                <h2 id={i === index ? 'onboarding-title' : undefined} className="text-headline text-balance">{title}</h2>
                <p id={i === index ? 'onboarding-body' : undefined} className="mt-1.5 text-body text-ios-secondary text-tidy">{body}</p>
              </div>
            ))}
          </div>

          <div className="my-5 short:my-4 flex items-center justify-center gap-2" role="img" aria-label={`${index + 1} of ${STEPS.length}`}>
            {STEPS.map((s, i) => (
              <span
                key={s.title}
                className={`h-2 rounded-full transition-[width,background-color] motion-reduce:transition-none ${i === index ? 'w-6 bg-ios-label' : 'w-2 bg-ios-separator'}`}
              />
            ))}
          </div>

          <PrimaryButton ref={primaryRef} onClick={() => (last ? close() : setIndex(index + 1))}>
            {last ? 'Get started' : 'Next'}
          </PrimaryButton>
        </div>
      </div>
    </div>
  );
}
