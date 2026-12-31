import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Calendar from '@/components/app/Calendar';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError } from '@/components/app/LoadState';
import { Meter } from '@/components/app/Meter';
import NavBar, { NavButton } from '@/components/app/NavBar';
import { PageTitle, Zh } from '@/components/app/PageTitle';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { Panel } from '@/components/app/Section';
import LevelPicker from '@/components/app/LevelPicker';
import { DoneIcon, NoticeLine } from '@/components/app/icons';
import WordTiles from '@/components/learning/WordTiles';
import { fetchJson, fetchWord } from '@/src/lib/apiClient';
import { isIdentityCurrent, useLearningContext } from '@/src/context/LearningContext';
import { definitionPlain } from '@/src/lib/definition';
import { isGuestIdPersisted } from '@/src/lib/guestIdentity';
import { todayReviewKey, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { useForegroundRefresh, type ShownDay } from '@/src/hooks/useForegroundRefresh';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';
import { finishedTitle, LEVEL_NOT_SAVED, levelNote, levelSaved, startLevel, useHskLevel, type Level } from '@/src/hooks/useHskLevel';
import { moduleRouteMap } from '@/src/hooks/useLearningNavigation';
import { useRoundProgress } from '@/src/hooks/useRoundProgress';
import { useStartLevel } from '@/src/hooks/useStartLevel';
import { levelAfter } from '@/src/lib/levels';
import { atPosition, atStudyStep, partwayWord, resumePosition, type UnfinishedWord } from '@/src/lib/resume';
import { formatReviewTime, laterToday } from '@/src/lib/reviewTime';
import { calendarDates, weekLabel, type StudyCalendar } from '@/src/lib/studyCalendar';
import { Onboarding, onboardingSeen } from '@/components/Onboarding';

// 首页分两版（界面同 App 的首页）：第一次来的人看到一个示例词和每个词的五步学法，选好等级就开始；
// 学过的人看到今天该做什么、这一周的日历、上次学的词和本级学了多少，一个按钮开始。换等级、账号在设置页。
// 不在首页取推荐的下一个词：推荐接口每调一次就记一条推荐，首页打开得多，会堆出大量没有反馈的记录

/** 每个词的学习步骤，名称同学习页顶部的步骤条 */
const STEPS = ['Characters', 'Word', 'Phrases', 'Sentences', 'Practice'];

/** 给新访客看的示例词（学习页上的真实内容） */
const EXAMPLES: Record<Level, { chars: string; pinyin: string; meaning: string }> = {
  1: { chars: '学生', pinyin: 'xuésheng', meaning: 'student' },
  // 二级学的第一个词：一级学完了，首页摆的就是它（和词库对不对得上，tests/web/beginner.py 会查）
  2: { chars: '一起', pinyin: 'yìqǐ', meaning: 'together' },
  3: { chars: '礼物', pinyin: 'lǐwù', meaning: 'gift; present' },
  4: { chars: '师傅', pinyin: 'shīfu', meaning: 'master; qualified worker' },
  5: { chars: '传统', pinyin: 'chuántǒng', meaning: 'tradition; traditional' },
  6: { chars: '狮子', pinyin: 'shīzi', meaning: 'lion' },
};

/** 一级的第一个词是「一」：单独一格里一道横，像减号、像没加载出来。第一次来的人把前三个词一起摆出来，一眼看得出是数字 */
const FIRST_WORDS = '一二三';

/** 画板里的释义只要认得出是哪个词：长的去掉括号里的说明，留开头几条完整的意思，不从半句话中间截断（全的在单词页） */
const briefMeaning = (meaning: string): string => {
  if (meaning.length <= 60) return meaning;
  // 名词、动词两段里重复的意思（standard; …; standard）只留一次；「one(s)」这种连着写的括号不去掉
  const senses = Array.from(new Set(meaning.replace(/(^|\s+)\((?:[^()]|\([^()]*\))*\)/g, '').split('; ').map(sense => sense.trim()).filter(Boolean)));
  // 整条都写在括号里的：照原样
  if (senses.length === 0) return meaning;
  let brief = senses[0];
  for (const sense of senses.slice(1)) {
    // 第一条太短（up）时，下一条再长也带上，不然认不出
    if (brief.length > 12 && brief.length + sense.length > 58) break;
    brief += `; ${sense}`;
  }
  return brief;
};

/**
 * 深蓝画板的内容：田字格里的词，字是白的。caption 说明这是哪个词，在左上角；下面跟拼音和意思，或者一行 note（还有几个要复习）。
 * 画板高度跟着内容走，词上下留的空一样多：有 caption 时，它占掉的那一截下面也补上。
 * 格子按屏幕高度分几档（TILE_SIZES，--one、--two 是一个字、两个字时一格多大），三四个字的由 WordTiles 按宽度缩
 */
const WordFace = ({ caption, word, pinyin, meaning, note }: { caption?: React.ReactNode; word: string; pinyin?: string; meaning?: string; note?: string }) => {
  const count = Array.from(word).length;
  return (
    <span className={`w-full flex flex-col items-center text-center ${TILE_SIZES} ${caption ? 'pt-3 roomy:pt-4' : PAD_TOP} ${note ? 'pb-3 roomy:pb-4' : caption && pinyin === undefined ? 'pb-[39px] roomy:pb-[49px]' : PAD_BOTTOM}`}>
      {caption && <span className="self-start mb-1.5 roomy:mb-3 text-note font-semibold text-white/90">{caption}</span>}
      <span className="block w-full" style={{ maxWidth: `calc(${count} * (var(${count === 1 ? '--one' : '--two'}) + 8px) - 8px)` }}><WordTiles word={word} max={150} /></span>
      {pinyin !== undefined && <span className="mt-2 roomy:mt-3.5 [@media(max-height:600px)]:mt-1 text-[24px] leading-tight font-semibold">{pinyin}</span>}
      {meaning !== undefined && <span className="mt-0.5 roomy:mt-1 text-body leading-snug text-tidy text-white/90 line-clamp-3">{meaning}</span>}
      {note && <span className="mt-1.5 roomy:mt-2.5 text-body leading-snug text-white/90">{note}</span>}
    </span>
  );
};
const TILE_SIZES = '[--one:118px] [--two:108px] roomy:[--one:150px] roomy:[--two:126px] short:shell:[--one:92px] short:shell:[--two:92px] [@media(max-height:600px)]:[--one:84px] [@media(max-height:600px)]:[--two:80px]';
const PAD_TOP = 'pt-5 roomy:pt-7 short:shell:pt-3.5 [@media(max-height:600px)]:pt-3.5';
const PAD_BOTTOM = 'pb-5 roomy:pb-7 short:shell:pb-3.5 [@media(max-height:600px)]:pb-3';
// 横过来的手机：标题和日历在左，画板在右
const FACE = 'mt-5 short:mt-3 flat:mt-0 shrink-0 px-5 short:px-4 flex flex-col justify-center';

const HomeBody = () => {
  const router = useRouter();
  const { userId } = useLearningContext();
  const { session, hydrated, restored: sessionRestored, serverStateLoaded, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  // null = 加载中，加载失败按 0 处理（不阻塞主流程）
  const [due, setDue] = useState<{ word_id: number; word?: string }[] | null>(null);
  const dueIds = due && due.map(item => item.word_id);
  // 到期列表是为哪个身份成功取回的（失败也会把 due 置为空，不能据此判断是新用户；
  // 记身份而不是布尔，切换身份后不会沿用上一个身份的结果）
  const [dueLoadedFor, setDueLoadedFor] = useState<string | null>(null);
  const dueLoaded = Boolean(userId) && dueLoadedFor === userId;
  // 到期列表没取到（断网、服务器出错）：和「确实没有到期」分开，不能说成复习都做完了
  const [dueFailed, setDueFailed] = useState(false);
  const [dueReload, setDueReload] = useState(0);
  // 屏幕上的到期列表是哪天（本机日期）发的请求取到的；正在取时是 undefined，没取到是 null
  const dueDayRef = useRef<ShownDay>(undefined);
  // 还没到期的词里最早的那个什么时候到（UTC 字符串）：没有到期词时告诉学习者今天晚些时候还有没有
  const [nextReviewAt, setNextReviewAt] = useState<string | null>(null);
  // 日历上要标的日子（哪天学过、哪天要复习），和到期列表一起回来
  const [calendar, setCalendar] = useState<StudyCalendar | null>(null);
  // 上次学的词第一轮练习做完了没有（服务器按作答记录判断；旧接口没有）
  const [currentWord, setCurrentWord] = useState<{ wordId: number; practiced: boolean } | null>(null);
  // 服务器从学习记录里推出来的、学到一半的词（见 src/lib/resume.ts）
  const [unfinished, setUnfinished] = useState<UnfinishedWord | null>(null);
  const [nextWord, setNextWord] = useState<{ wordId: number; word: string } | null>(null);
  // 正在重取（离开久了回来）：显示的还是上次的，点主按钮先去复习页，不按上次的「没有到期」去学新词
  const [dueStale, setDueStale] = useState(false);
  // 这次重取只因为换了等级：到期的词不变（只是学到一半的词按新等级算），点主按钮不用先去复习页
  const levelRefetchRef = useRef(false);
  // 换了等级、到期列表还没重取回来：里面「下一个新词」还是上一级的
  const [firstWordStale, setFirstWordStale] = useState(false);
  // 离开久了再回来、页面开着过了夜：重取（本级进度在 useHskLevel 里另取，各看各的：一样没取到时，回来只补那一样）
  const dueRefresh = useForegroundRefresh(() => dueDayRef.current, nextReviewAt);
  const hsk = useHskLevel(userId, () => {
    // 学到一半的词按等级算：不重取的话，主按钮还接着上一级的词
    levelRefetchRef.current = true;
    setDueReload(n => n + 1);
    setFirstWordStale(true);
  });
  const { levels, levelKnown: levelLoaded, levelError, levelUnsaved, chooseLevel, stats, statsFailed, reloadStats } = hsk;
  // 开始按钮要等等级存完：每次点记一个编号，等的时候开始了别的跳转（点了看板、登录）、离开了首页就作废，等完不再跳
  const startRef = useRef(0);
  useEffect(() => {
    const leave = () => {
      startRef.current += 1;
    };
    router.events.on('routeChangeStart', leave);
    return () => {
      router.events.off('routeChangeStart', leave);
      leave();
    };
  }, [router.events]);

  // 学到一半就走了的词（没练完）：给「接着学」，直接回到那一步。以前只有「Learn a new word」，点下去又是同一个词，从自评重来
  const partway = partwayWord(session, currentWord, unfinished);
  // 卡片上的词：学到一半的那个；没有时是上次学的。选好了、还停在自评的不算学过
  const shownWord = partway ?? (atStudyStep(session) ? { wordId: session.wordId as number, word: session.word as string } : null);
  const shownWordId = shownWord?.wordId ?? null;
  // 它的拼音和释义（学习位置里只存了词形）；取不到就只显示词
  const [lastWord, setLastWord] = useState<{ id: number; pinyin?: string; definition?: string } | null>(null);
  useEffect(() => {
    const id = shownWordId;
    if (!id) return;
    let cancelled = false;
    fetchWord(id)
      .then(word => ({ id, pinyin: word.pinyin, definition: briefMeaning(definitionPlain(word.definition)) }))
      .catch(() => ({ id }))
      .then(word => {
        if (!cancelled) setLastWord(word);
      });
    return () => {
      cancelled = true;
    };
  }, [shownWordId]);
  // 今天已复习过的词不算到期，没做完的那一轮里剩下的也算，与复习列表的口径一致
  const { openRound, reviewed, stillDue } = useRoundProgress(userId, session);
  const dueCount = dueIds === null ? null : stillDue(dueIds).length;
  // 学到一半的词自己也到期了：复习的时候就练到它，不说「复习完再回到它」
  const partwayDue = partway !== null && Boolean(dueIds?.includes(partway.wordId));
  // 到期的只有这个词自己（第一轮只练了一部分的词马上就算到期）：接着学就是在练它，不另外说「先复习」
  const onlyCurrentDue = partway !== null && dueIds !== null && dueIds.every(id => id === partway.wordId || reviewed.includes(id));

  // 新用户引导：既没看过引导、也还没有学习记录时自动弹出一次。要等服务器上的学习状态
  // 和到期列表都成功取回：老用户换设备登录时本地是空的，学习位置要从服务器取回才知道
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [autoOpened, setAutoOpened] = useState(false);
  // 也要看学过几个词：在别的设备上把到期的都复习完了、这里又没有学习位置的老用户，到期列表也是空的
  const isNewLearner = serverStateLoaded && dueLoaded && !session.wordId && !unfinished && (dueIds?.length ?? 0) === 0 && stats?.studiedWords === 0;
  // 学过的人：本机或服务器上有学习位置、有到期复习、或学过词。认出来以后不再变回去：过夜重取、重取失败时到期列表会先清空，
  // 只靠它认出来的人（换了设备、统计又没取到）会闪回新用户页。换身份时整个首页重建，从头判断
  const returningRef = useRef(false);
  if (session.wordId || openRound || (dueIds?.length ?? 0) > 0 || (stats?.studiedWords ?? 0) > 0) returningRef.current = true;
  const returning = returningRef.current;
  // 新访客默认从一级学起，先问他会多少（见 useStartLevel）
  // 统计没取到时，看学习位置、到期的词、以后要复习的都是空的，也算没学过；都不知道时不替他定等级
  const provenNew = !returning && !unfinished && (stats?.studiedWords !== undefined || (serverStateLoaded && dueLoaded && !nextReviewAt));
  // 三样都有结果了：取到了，或者取不到
  const looked = (stats?.studiedWords !== undefined || statsFailed) && (dueLoaded || dueFailed) && sessionRestored;
  const { level, undecided, unsure, pending: levelPending, settle } = useStartLevel(userId, hsk, { returning, isNewLearner, provenNew, looked });
  // 还在查他是不是第一次来。这时点了开始，记着
  const checkingNew = unsure && !looked;
  const [startWaiting, setStartWaiting] = useState(false);
  // 网站数据被浏览器禁用时不自动弹开头说明：看没看过记不住，每次打开都会弹，还会和「Your progress may not be kept」叠在一起
  const introduces = isNewLearner && !onboardingSeen() && isGuestIdPersisted();
  useEffect(() => {
    // 认出是新用户的那一刻弹。他正看着自己点开的说明时，等他关掉再问，不把正看的那页换掉
    if (introduces && !showOnboarding) {
      setShowOnboarding(true);
      setAutoOpened(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNewLearner, showOnboarding]);
  // 自动弹出后才发现有学习记录（服务器状态稍后才合并进来）：收起，不记为看过
  useEffect(() => {
    if (autoOpened && session.wordId) {
      setShowOnboarding(false);
      setAutoOpened(false);
    }
  }, [autoOpened, session.wordId]);

  // 回到首页即结束复习：中途离开复习（浏览器返回、看板「返回主页」等）后，
  // 之后再开始的普通学习不能还带着复习模式
  useEffect(() => {
    if (hydrated && session.reviewMode) {
      updateSession({ reviewMode: null });
    }
  }, [hydrated, session.reviewMode, updateSession]);

  const currentWordId = session.wordId ?? null;
  useEffect(() => {
    // 本机的学习位置读出来以后再问：要带上正在学的词
    if (!userId || !hydrated) return;
    let cancelled = false;
    setDueFailed(false);
    // 列表算哪天的按发请求这一刻：午夜前查、午夜后才回来的空列表是昨天的
    const requestedDay = todayReviewKey();
    const forLevel = levelRefetchRef.current;
    levelRefetchRef.current = false;
    if (dueDayRef.current === requestedDay) {
      // 今天取到过，静默重取：先照常显示上次的
      if (!forLevel) setDueStale(true);
    } else {
      // 重试、或者屏幕上的是昨天取的：回到「加载中」。上次失败留下的空列表会被当成没有到期，等待期间显示「No reviews due」
      dueDayRef.current = undefined;
      setDue(null);
      // 取回来以前不知道有没有到期的：不能按「没有到期」当成新用户弹引导
      setDueLoadedFor(null);
    }
    const current = currentWordId === null ? '' : `&current=${currentWordId}`;
    fetchJson<{
      success: boolean;
      data: { word_id: number; word?: string }[];
      nextReviewAt?: string | null;
      calendar?: StudyCalendar;
      current?: { wordId: number; practiced: boolean };
      unfinished?: UnfinishedWord | null;
      nextWord?: { wordId: number; word: string } | null;
    }>(`/api/review/user/${userId}/due?limit=200&next=1${current}`)
      .then(result => {
        if (cancelled) return;
        const ok = result.success && Array.isArray(result.data);
        // 午夜前查、午夜后才回来：是昨天的列表，不用，重新取
        if (ok && requestedDay !== todayReviewKey()) {
          dueDayRef.current = undefined;
          setDueReload(n => n + 1);
          return;
        }
        dueDayRef.current = ok ? requestedDay : null;
        setDueStale(false);
        setDue(ok ? result.data : []);
        if (ok) {
          setNextReviewAt(result.nextReviewAt ?? null);
          setCalendar(result.calendar ?? null);
          setCurrentWord(result.current ?? null);
          setUnfinished(result.unfinished ?? null);
          setNextWord(result.nextWord ?? null);
        }
        setDueLoadedFor(ok ? userId : null);
        setDueFailed(!ok);
        setFirstWordStale(false);
      })
      .catch(() => {
        if (cancelled) return;
        dueDayRef.current = null;
        setDueStale(false);
        setDue([]);
        setDueLoadedFor(null);
        setDueFailed(true);
        setFirstWordStale(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, hydrated, currentWordId, dueReload, dueRefresh]);

  // 学过的人在统计取回来以前（或取不到时）还不知道是哪一级：不先显示成四级再跳到三级
  const levelKnown = !returning || levelLoaded;
  const progress = stats?.levels?.[String(level)];

  /** 回到学到一半的那个词、那一步。学习位置就停在它上面时不用再写一遍 */
  const continueWord = (word: UnfinishedWord) => {
    if (!atPosition(session, word)) updateSession(resumePosition(word));
    router.push(moduleRouteMap[word.module]).catch(() => false);
  };
  // 点画板、标题下的字、进度条这类不是主次按钮的地方也要记一笔，连点的第二下才不会落到下一页的按钮上
  const continueFromCard = useCarriedClickGuard(() => {
    if (partway) continueWord(partway);
  });
  const goProgress = useCarriedClickGuard(() => {
    router.push('/learning-dashboard').catch(() => false);
  });

  // 主入口的智能路由：有到期复习先复习（记忆曲线优先），其次是学到一半的词，否则直接学新词
  // 本机有没做完的一轮：不用等到期列表，断网也能接着做
  const hasDue = openRound !== null || ((dueCount ?? 0) > 0 && !onlyCurrentDue);
  // firstWord：新用户页的「Start my first word」。到期列表还没回来或没取到时也直接去自评页（自评页会再查一遍，
  // 有到期的先提示复习），不送去复习页看「复习都做完了」
  // toLevel：这一级学完了，换到下一级学新词
  const handleStartLearning = async (firstWord = false, toLevel?: Level) => {
    const start = ++startRef.current;
    if (toLevel) chooseLevel(toLevel);
    if (firstWord) {
      // 网慢、手快：还不知道他是不是第一次来。等知道了再说（多半是弹出开头说明问他），不能就这么按四级开始
      if (checkingNew) {
        setStartWaiting(true);
        return;
      }
      settle();
    }
    // 没存上：留在首页，提示已经显示出来
    if (!await levelSaved(userId)) return;
    // 等的时候开始了别的跳转、离开了首页，或者换了身份（别的标签页换了号）：不再跳
    if (startRef.current !== start || !isIdentityCurrent(userId)) return;
    if (toLevel) {
      router.push('/word-learning-entrance').catch(() => false);
      return;
    }
    // 没取到（或还在取）到期列表时先去复习页：那里会重新取，有到期的先复习，没有再学新词。
    // 还在取的时候不能按「没有到期」直接去学新词，那会跳过到期的复习。正在重取的、昨天取的（页面开着过了午夜）也一样
    // 学到一半的词（没有别的到期）直接接着学：重取的这一会儿不把人岔到复习页去
    const reviewFirst = firstWord || partway ? hasDue
      : hasDue || dueFailed || dueCount === null || dueStale || dueDayRef.current !== todayReviewKey();
    if (!reviewFirst && partway) {
      continueWord(partway);
      return;
    }
    router.push(!reviewFirst ? '/word-learning-entrance' : hasDue ? '/review' : '/today-review');
  };
  // 等到了：弹出了开头说明、认出是学过的人，就不接着开始；不弹说明的（网站数据被禁用）、有一样没取到的，照样开始
  useEffect(() => {
    if (!startWaiting || checkingNew) return;
    setStartWaiting(false);
    if (!returning && !introduces) void handleStartLearning(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startWaiting, checkingNew]);
  // 没有别的要先做的，主按钮就是去下一级。正在重取到期的（dueStale）照旧先去复习页看一眼
  const startsNextLevel = returning && !hasDue && !partway && !dueFailed && dueCount !== null && !dueStale;
  const startButton = useRef<HTMLButtonElement>(null);
  const nothing = useRef<HTMLButtonElement>(null);
  // 电脑上回车等于点主按钮（引导弹层开着时回车归它）
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: showOnboarding ? nothing : startButton, audio: nothing });

  // 画板里放主按钮要做的那个词：第一个到期的（复习页也从它开始）→ 没学完的那个 → 下一个新词；
  // 到期列表取不到、都学完了时退回上次学的词，第一次来的退回所选等级里的一个示例词
  const lastWordInfo = lastWord && lastWord.id === shownWordId ? lastWord : null;
  const example = EXAMPLES[level];
  // 这一级的词都学过了：不再说「该学个新词了」
  const levelDone = levelKnown && progress !== undefined && progress.words > 0 && progress.studied >= progress.words;
  // 学完了去哪一级：上一级；最高的上面没有了，回下一级
  const otherLevel = levelAfter(level, levels);
  const other = stats?.levels?.[String(otherLevel)];

  // 这一级学完了、没有新词了：带到下一级，不让人点进「Learn a new word」却什么都没有。刚换了等级、统计还是旧的时不算
  const finished = levelKnown && !partway && stats?.finishedLevel?.level === level ? stats.finishedLevel : null;
  const toNextLevel = useCarriedClickGuard(() => {
    if (finished) void handleStartLearning(false, finished.next);
  });

  const progressLabel = progress && `Progress: ${progress.studied} of ${progress.words} HSK ${level} words studied`;

  const today = new Date();
  const days = calendarDates(calendar);

  // 没有到期的时候说下一次什么时候：今天晚些才到期的写几点；今天真复习过才说做完了
  const later = laterToday(nextReviewAt) !== null;
  const nextTime = nextReviewAt ? formatReviewTime(nextReviewAt) : 'now';
  const reviewsNow = partwayDue ? `No other reviews due ${later ? 'right now' : 'today'}.`
    : reviewed.length > 0 ? (later ? 'Reviews done for now.' : 'Today’s reviews are done.')
      : `No reviews due ${later ? 'right now' : 'today'}.`;
  // 'now'：刚刚到期，马上会重取
  const nextLine = nextTime === 'now' ? '' : `The next one is ${nextTime}.`;

  const title = !returning ? `Learn HSK\u00a0${level} words`
    : openRound ? 'Pick up your review'
      : hasDue ? `${dueCount} ${dueCount === 1 ? 'word' : 'words'} to review`
        : partway ? 'Pick up where you left off'
          : dueFailed || dueCount === null ? 'Welcome back'
            : finished ? finishedTitle(finished)
              : levelDone && (level > 2 || !nextWord) ? `You’ve studied every HSK\u00a0${level} word`
                : 'Ready for a new word?';
  // 画板和主按钮都是复习：想先接着学那个词的从这里去
  const backToPartway = partway && !partwayDue ? (
    <button type="button" onClick={continueFromCard} aria-label={`Continue ${partway.word}`} className="inline-block whitespace-nowrap py-2.5 -my-2.5 rounded-lg font-semibold text-ios-tint hover:text-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint">
      back to <Zh>{partway.word}</Zh>
    </button>
  ) : null;
  const sub = !returning ? 'A few minutes a day. Each word comes back just before you forget it.'
    : openRound ? (
      <>{openRound.questionsLeft} {openRound.questionsLeft === 1 ? 'question' : 'questions'} left{backToPartway && <>, then {backToPartway}</>}.</>
    )
      : dueFailed ? (
        <>
          Couldn’t load your reviews. Check your connection.{' '}
          <button type="button" onClick={() => setDueReload(n => n + 1)} className="inline-block py-2.5 -my-2.5 rounded-lg font-semibold text-ios-tint hover:text-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint">
            Try again
          </button>
        </>
      )
        : dueCount === null ? 'Checking what’s due…'
          : hasDue ? (backToPartway ? <>Reviews first, then {backToPartway}.</>
            : finished ? (
              <>
                {finishedTitle(finished)}. Review these first, or{' '}
                <button type="button" onClick={toNextLevel} className="inline-block whitespace-nowrap py-2.5 -my-2.5 rounded-lg font-semibold text-ios-tint hover:text-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint">
                  start HSK{'\u00a0'}{finished.next}
                </button>.
              </>
            )
            : levelDone && (level > 2 || !nextWord) ? `You’ve studied every HSK\u00a0${level} word. Reviews keep them fresh.` : 'Reviews first, then a new word.')
            : !partway && !finished && levelDone && other && other.studied < other.words
              ? `${reviewsNow} ${nextLine} For more new words, switch to HSK\u00a0${otherLevel} in Settings.`
              // 一行放不下时从句子中间断开不好看：第二句整句换行
              : <><span className="inline-block">{reviewsNow}</span> {nextLine && <span className="inline-block">{nextLine}</span>}</>;

  // 到期的词、下一个新词只摆汉字：拼音和意思正是接下来要考、要自评的，先写出来就等于给了答案
  const wordOnly = (word: string, caption: string, note?: string) => (
    <Panel tone="brand" className={FACE}><WordFace word={word} caption={caption} note={note} /></Panel>
  );
  // 有没做完的一轮时主按钮接着做它：放它剩下的第一个词。里面答过题的词已经不在到期列表上，只看列表的话会放成下一个新词
  const firstDue = hasDue ? openRound?.words[0]?.word ?? due?.find(item => !reviewed.includes(item.word_id))?.word : undefined;
  // 还没取回来：先占住位置，不拿别的词顶替
  const waiting = !partway && dueLoadedFor === null && !dueFailed;
  const firstWordHidden = !returning && (undecided || levelPending || levelUnsaved || firstWordStale);
  const lastFace = shownWord && {
    word: shownWord.word,
    // 还在取的时候占着这一行，取到了大字不跳
    pinyin: lastWordInfo?.pinyin ?? '\u00a0',
    meaning: lastWordInfo?.definition ?? (lastWordInfo ? 'You studied this word last time.' : '\u00a0')
  };
  const wordPanel = firstDue ? wordOnly(firstDue, 'Due today', (dueCount ?? 0) > 1 ? `and ${(dueCount ?? 0) - 1} more` : undefined)
    : partway && lastFace ? (
      // 没学完的词：整块能点，接着学。标题已经说了「接着上次的学」，不再另写一行
      <button
        type="button"
        onClick={continueFromCard}
        aria-label={`Continue ${partway.word}`}
        className={`${FACE} rounded-panel bg-ios-tint text-white transition-transform motion-safe:active:scale-[0.985] hover:bg-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint focus-visible:ring-offset-2`}
      >
        <WordFace {...lastFace} />
      </button>
    )
      // 下一个新词：和自评页问的是同一个。第一次来的人换了等级、还没重取回来时不拿上一级的
      : nextWord && levelKnown && !firstWordHidden ? (returning ? wordOnly(nextWord.word, 'Up next')
        : level === 1 && nextWord.word === FIRST_WORDS[0] ? wordOnly(FIRST_WORDS, 'Your first words') : wordOnly(nextWord.word, 'Your first word'))
        // 这一级学完了，主按钮是去下一级：摆下一级的词，不摆刚学过的
        : startsNextLevel && finished ? wordOnly(EXAMPLES[finished.next].chars, finished.next === 2 && stats?.levels['2']?.studied === 0 ? 'First word in HSK\u00a02' : `A word from HSK\u00a0${finished.next}`)
        : waiting || (firstWordHidden && !levelError) ? <Panel tone="brand" className={`${FACE} min-h-[186px] roomy:min-h-[216px] [@media(max-height:600px)]:min-h-[158px]`} aria-hidden="true" />
          : returning && lastFace ? <Panel tone="brand" className={FACE}><WordFace {...lastFace} caption="Last studied" /></Panel>
            : levelKnown ? <Panel tone="brand" className={FACE}><WordFace word={example.chars} pinyin={example.pinyin} meaning={example.meaning} caption={`A word from HSK\u00a0${level}`} /></Panel>
              // 学过、但还不知道是哪一级：不拿默认的四级冒充
              : null;

  return (
    <>
      <Screen
        tab="learn"
        wide
        nav={
          <NavBar
            // 网页没有桌面图标，第一次点进来的人先要知道这是什么：顶栏左边放 App 的图标和名字
            left={
              <span className="pl-2 flex items-center gap-2 text-note font-bold text-ios-label whitespace-nowrap">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/app-icon.png" alt="" width={28} height={28} className="rounded-[7px]" />
                Zici
              </span>
            }
            right={hydrated && <NavButton onClick={() => setShowOnboarding(true)}>How it works</NavButton>}
          />
        }
        footer={hydrated && (
          <>
            {/* 等级没存上时点开始会停在首页：原因写在按钮上面，不用往下滚才看得到 */}
            {levelError && <NoticeLine role="alert" className="mb-3">{LEVEL_NOT_SAVED}</NoticeLine>}
            {/* key：新手引导收起时算新出现的，连点 Get started 的第二下不会接着点中它 */}
            <PrimaryButton key={showOnboarding ? 'covered' : 'open'} ref={startButton} loading={startWaiting} onClick={() => handleStartLearning(!returning, startsNextLevel ? finished?.next : undefined)}>
              {!returning
                ? 'Start my first word'
                : openRound ? 'Continue your review'
                  : hasDue ? `Review ${dueCount} ${dueCount === 1 ? 'word' : 'words'}`
                    // 到期的没取到、正在取的时候也一样：有学到一半的词就直接接着学，写的和去的是同一个地方
                    : partway ? <>Continue <Zh>{partway.word}</Zh></>
                      : dueFailed ? 'Go to today’s review'
                        : dueCount === null ? 'Start studying' : startsNextLevel && finished ? startLevel(finished) : 'Learn a new word'}
            </PrimaryButton>
            {/* 窗口不够高的电脑上，新人页先让五步学法露全 */}
            <div className={returning ? '' : 'hidden roomy:block'}><KeyHint><Key>Enter</Key> to {openRound || (returning && !hasDue && partway) ? 'continue' : 'start'}</KeyHint></div>
          </>
        )}
      >
        {hydrated && (
          // 横过来的手机：左边标题和日历（或等级），右边画板，进度和五步学法在下面占满一行
          <main className="flex-1 flex flex-col flat:grid flat:grid-cols-2 flat:gap-x-6 flat:content-start">
            <div>
              {/* 到期的还没回来、又不知道学到哪：过一会儿才显示，网快的时候标题不闪一下 */}
              {startsNextLevel && finished ? (
                // 学完了一级：是成就，和看板、自评页一样放徽章。矮屏、横屏上放在标题旁边，不把画板挤下去
                <div className="flex flex-col gap-3 short:flex-row short:gap-2.5 short:[&>svg]:w-10 short:[&>svg]:h-10">
                  <DoneIcon />
                  <PageTitle sub={sub}>{title}</PageTitle>
                </div>
              ) : <PageTitle sub={sub} className={returning && dueCount === null && !partway ? 'loading-late' : ''}>{title}</PageTitle>}
              {returning
                ? <div className="mt-5 short:mt-3 px-1 narrow:px-0"><Calendar today={today} studied={days.studied} next={days.next} label={weekLabel(days, today)} /></div>
                // 第一次来的人先选等级，画板里的词跟着变
                : (
                  <div className="mt-5 short:mt-3">
                    <LevelPicker levels={levels} value={level} onChange={chooseLevel} />
                    <p className="mt-2 short:mt-1.5 text-note whitespace-pre-line text-ios-secondary">{levelNote(level, stats, statsFailed)}</p>
                  </div>
                )}
            </div>
            {wordPanel}
            {returning ? (progress && progressLabel && progress.words > 0 ? (
              <button
                type="button"
                onClick={goProgress}
                aria-label={progressLabel}
                className="mt-3 short:mt-1 flat:mt-3 flat:col-span-2 -mb-2 -mx-2 px-2 py-2 rounded-xl text-left hover:bg-ios-bg focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
              >
                <span className="flex items-baseline justify-between text-note text-ios-label">
                  <span className="font-semibold">HSK {level}</span>
                  <span className="text-ios-secondary tabular-nums">{progress.studied} of {progress.words} words</span>
                </span>
                <Meter className="mt-2" value={progress.studied} max={progress.words} label={progressLabel} />
              </button>
            ) : statsFailed ? (
              // 到期的也没取到时标题下面已经说了连不上，不再说一遍。画板空着（学过，但不知道是哪一级，不拿默认的四级冒充）时说得大一点
              !dueFailed && (wordPanel ? (
                <NoticeLine role="alert" className="mt-5 short:mt-3 flat:col-span-2">
                  Couldn’t load your progress.{' '}
                  <button type="button" onClick={reloadStats} className="inline-block py-3 -my-3 rounded-lg text-ios-tint hover:text-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint">
                    Try again
                  </button>
                </NoticeLine>
              ) : <div className="mt-5 short:mt-3 flat:mt-0"><LoadError title="Couldn’t load your progress" onRetry={reloadStats} /></div>)
            ) : <div className="mt-3 short:mt-1 -mb-2 h-[55px]" aria-hidden="true" />) : (
              // 每个词按这五步学（同学习页顶部的步骤条）
              <section aria-label="How you learn a word" className="mt-5 short:mt-2.5 flat:mt-4 flat:col-span-2">
                <h2 className="text-note font-semibold text-ios-label">Five short steps for each word</h2>
                <ol className="mt-3 short:mt-1.5 flex gap-1.5">
                  {STEPS.map((step, i) => (
                    <li key={step} className={`${i === 0 || i === 3 ? 'flex-[1.25]' : 'flex-1'} min-w-0 text-center text-cap narrow:text-[11.5px] text-ios-secondary`}>
                      <span className="block h-2 rounded-full bg-ios-tint-soft mb-1.5" aria-hidden="true" />
                      {/* 320 宽的手机上五个名字放不下，第一个用短的，字也小一点 */}
                      {i === 0 ? <><span className="narrow:hidden">{step}</span><span className="hidden narrow:inline" aria-hidden="true">Chars</span></> : step}
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </main>
        )}
      </Screen>

      <Onboarding
        open={showOnboarding}
        ask={autoOpened ? { levels: stats?.levels ?? {}, onAnswer: chooseLevel } : undefined}
        onClose={() => {
          settle();
          setShowOnboarding(false);
          setAutoOpened(false);
        }}
      />
    </>
  );
};

/** 身份一变（登录、退出、登录过期）就按新身份重建首页：等级选择、到期数、统计这些状态都属于旧身份 */
const Home = () => {
  const { userId } = useLearningContext();
  return <HomeBody key={userId || 'pending'} />;
};

export default Home;
