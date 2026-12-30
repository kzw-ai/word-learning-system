import React, { useCallback, useEffect, useRef, useState } from 'react';
import NavBar, { NavButton, NavIconButton } from '@/components/app/NavBar';
import { PrimaryButton } from '@/components/app/PillButton';
import { OptionTile } from '@/components/learning/OptionTile';
import Tones from '@/components/learning/Tones';
import { ReviewArt, SelfCheckArt, StepsArt } from '@/components/OnboardingArt';
import type { Level, LevelStats } from '@/src/hooks/useHskLevel';
import { safeGetItem, safeSetItem } from '@/src/lib/guestIdentity';
import { offeredLevels } from '@/src/lib/levels';

/**
 * 新用户引导：第一次打开首页时先问会多少中文（定从几级学起），再说明怎么学。说明的三步对应论文的学习流程：
 * VKS 自评定入口 → 字、词、搭配、例句、练习逐步学 → 按复习计划回来复习。
 * 问题放在最前面：答案决定后面看什么（零基础的多看一页声调）；放在最后的话，中途点 Skip 的人就没被问到。
 * 从「How it works」再打开时不问（等级在首页、设置页换），声调那页放在最后
 */

const SEEN_KEY = 'learningSystem.onboardingSeen';

type Page = { title: string; body: string } & (
  { art: React.ComponentType } | { shows: 'levels' | 'tones' }
);

const HOW_MUCH: Page = {
  shows: 'levels',
  title: 'How much Chinese do you know?',
  body: 'This sets your first words. You can change it\u00a0any\u00a0time.',
};

/** 按会做什么选，不按词数：多数人不知道自己认识几个词。知道自己是 HSK 几的看下面那行小字。五级起词库里有才列出来 */
const ANSWERS: { level: Level; text: string }[] = [
  { level: 1, text: 'I’m new to Chinese' },
  { level: 2, text: 'I know the basics' },
  { level: 3, text: 'I can have a simple chat' },
  { level: 4, text: 'I can talk about daily life' },
  { level: 5, text: 'I can read simple articles' },
  { level: 6, text: 'I can read novels' },
];

const TONES: Page = {
  shows: 'tones',
  title: 'The tone changes the word',
  body: 'This is pinyin: Chinese sounds in letters. The mark is the tone, how your voice moves. Tap each one to hear\u00a0it.',
};

const STEPS: Page[] = [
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
];

// localStorage 不可用（隐私模式、禁用站点数据）时写不进去：至少在这次打开期间记住已关闭
let seenInMemory = false;

/** 本设备是否已看过引导 */
export const onboardingSeen = () => seenInMemory || safeGetItem(SEEN_KEY) === '1';

const FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function Onboarding({ open, ask, onClose }: {
  open: boolean;
  /** 第一次来的人：先问会多少中文。levels 是各级有几个词；一选就交给 onAnswer，不等翻页 */
  ask?: { levels: LevelStats['levels']; onAnswer: (level: Level) => void };
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState<Level | null>(null);
  const pages = !ask ? [...STEPS, TONES] : answer === 1 ? [HOW_MUCH, TONES, ...STEPS] : [HOW_MUCH, ...STEPS];
  const asking = Boolean(ask) && index === 0;
  const offered = offeredLevels(ask?.levels, answer);
  const answers = ANSWERS.filter(option => offered.includes(option.level));
  const latestAnswers = useRef(answers);
  latestAnswers.current = answers;
  const choose = (next: Level) => {
    setAnswer(next);
    ask?.onAnswer(next);
  };
  const latestChoose = useRef(choose);
  latestChoose.current = choose;
  const primaryRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 打开前焦点所在的元素（如「How it works」），关闭后把焦点还给它
  const returnFocusRef = useRef<Element | null>(null);

  // 刚收起：同一处露出来的是标签栏、列表。连点 Get started 的第二下会把人带去别的页面，先垫一层透明的接住（同 useCarriedClickGuard 的半秒）
  const [justClosed, setJustClosed] = useState(false);
  useEffect(() => {
    if (!justClosed) return;
    const timer = setTimeout(() => setJustClosed(false), 500);
    return () => clearTimeout(timer);
  }, [justClosed]);

  // 问过会多少中文的，关掉即记为看过（跳过也算），之后不再自动弹出。从「How it works」自己点开的不算：
  // 网慢时可能还没认出是第一次来的，记了就再也不问，停在四级
  const asks = Boolean(ask);
  const close = useCallback(() => {
    if (asks) {
      seenInMemory = true;
      safeSetItem(SEEN_KEY, '1');
    }
    setJustClosed(true);
    onClose();
  }, [asks, onClose]);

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
    if (!open) return;
    setIndex(0);
    setAnswer(null);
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
      // 数字键选会多少中文，同自评页、练习题
      const option = asking && !event.ctrlKey && !event.metaKey && !event.altKey ? latestAnswers.current[Number(event.key) - 1] : undefined;
      if (option) {
        event.preventDefault();
        latestChoose.current(option.level);
        dialogRef.current?.focus({ preventScroll: true });
        return;
      }
      // 焦点在弹层本身上（刚打开、刚翻页）、在已经选好的那一项上：回车等于点主按钮
      if (event.key === 'Enter' && !(event.target instanceof Element && event.target.closest('button:not([aria-checked="true"])'))) {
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
  }, [open, close, asking]);

  // 打开和翻页时把焦点放到弹层上：读屏器从标题念起，回车往下走。不放在按钮上：一打开按钮就套着一圈焦点框，像被选中了
  // 横屏手机上面板比屏幕高：不跟着焦点滚到底，每一页都从标题开始看
  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus({ preventScroll: true });
    scrollRef.current?.scrollTo(0, 0);
  }, [open, index]);

  if (!open) return justClosed ? <div className="fixed inset-0 z-50" aria-hidden="true" /> : null;

  const last = index === pages.length - 1;

  return (
    // 能纵向滚动：横过来的手机、放大字号时面板比屏幕高，也能滚到「Skip」和按钮。电脑上 fixed 以手机面板为界（见 styles/globals.css 的 .app-shell）
    <div ref={scrollRef} className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-ios-label/40 animate-in fade-in duration-200 motion-reduce:animate-none">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        aria-describedby="onboarding-body"
        tabIndex={-1}
        // 换号提示层盖着时打开的话，焦点进不来；提示层收起时按这个标记把焦点交给它（见 LearningContext）
        data-autofocus=""
        className="sheet-up mt-auto mx-auto shrink-0 w-full max-w-[480px] flat:max-w-[620px] bg-ios-surface text-ios-label rounded-t-[28px] pt-2 pb-[calc(var(--safe-b)+0.5rem)] outline-none"
      >
        <NavBar
          // 第一页没有上一页；右边的 Skip 不动
          left={index > 0 && <NavIconButton kind="back" label="Back" onClick={() => setIndex(index - 1)} />}
          right={<NavButton onClick={close}>Skip</NavButton>}
        />

        <div className="px-5 narrow:px-3">
          {/* 几页叠在同一格里，高度按最长的一页：翻页时面板不忽高忽低，按钮不动 */}
          <div className="mt-1 grid grid-cols-[minmax(0,1fr)]">
            {pages.map((page, i) => {
              const Art = 'art' in page ? page.art : null;
              const shows = 'shows' in page ? page.shows : null;
              return (
                <div key={page.title} className={`[grid-area:1/1] ${i === index ? '' : 'invisible'}`} aria-hidden={i !== index}>
                  {/* 横过来的手机、上下分屏放不下图 */}
                  {Art && <div className="[@media(max-height:499px)]:hidden" aria-hidden="true"><Art /></div>}
                  <h2 id={i === index ? 'onboarding-title' : undefined} className="text-headline text-balance">{page.title}</h2>
                  <p id={i === index ? 'onboarding-body' : undefined} className="mt-1.5 text-body text-ios-secondary text-tidy">{page.body}</p>
                  {shows === 'tones' && <div className="mt-4 short:mt-3"><Tones /></div>}
                  {shows === 'levels' && (
                    <div role="radiogroup" aria-label={page.title} className={`mt-4 short:mt-3 mb-1 flex flex-col gap-2.5 ${answers.length > 4 ? 'short:gap-1.5' : 'short:gap-2'} flat:grid flat:grid-cols-2`}>
                      {answers.map((option, n) => {
                        const words = ask?.levels[String(option.level)]?.words;
                        return (
                          <OptionTile
                            key={option.level}
                            long
                            role="radio"
                            aria-checked={answer === option.level}
                            state={answer === option.level ? 'picked' : 'idle'}
                            hotkey={n + 1}
                            onClick={() => choose(option.level)}
                            className={`!pr-4 !py-2 narrow:!px-2.5 narrow:[&>span[aria-hidden]]:hidden leading-tight ${answers.length > 4 ? 'short:!py-1' : ''}`}
                          >
                            <span>
                              <span className="block leading-snug flat:text-body narrow:text-note">{option.text}</span>
                              <span className="block text-note font-normal text-ios-secondary">HSK {option.level}{words ? ` · ${words} words` : ''}</span>
                            </span>
                          </OptionTile>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="my-5 short:my-3 flat:my-2.5 flex items-center justify-center gap-2" role="img" aria-label={`${index + 1} of ${pages.length}`}>
            {pages.map((s, i) => (
              <span
                key={s.title}
                className={`h-2 rounded-full transition-[width,background-color] motion-reduce:transition-none ${i === index ? 'w-6 bg-ios-label' : 'w-2 bg-ios-separator'}`}
              />
            ))}
          </div>

          <PrimaryButton ref={primaryRef} disabled={asking && answer === null} onClick={() => (last ? close() : setIndex(index + 1))}>
            {last ? 'Get started' : 'Next'}
          </PrimaryButton>
        </div>
      </div>
    </div>
  );
}
