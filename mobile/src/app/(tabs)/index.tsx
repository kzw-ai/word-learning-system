import { router, useFocusEffect } from 'expo-router';
import { Image } from 'expo-image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Calendar from '@/components/Calendar';
import { useExpiredPromptVisible } from '@/components/ExpiredSignInAlert';
import HowItWorks from '@/components/HowItWorks';
import Icon from '@/components/Icon';
import { Late, LoadError } from '@/components/LoadState';
import Meter from '@/components/Meter';
import NavBar, { NavButton } from '@/components/NavBar';
import NoticeLine from '@/components/NoticeLine';
import PageTitle from '@/components/PageTitle';
import Panel from '@/components/Panel';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import Segmented from '@/components/Segmented';
import TabPage from '@/components/TabPage';
import Text from '@/components/Text';
import WordTiles from '@/components/WordTiles';
import Zh from '@/components/Zh';
import { fetchWord } from '@/lib/apiClient';
import { acknowledgeLevelFailure, levelSaved, type Level } from '@/lib/levelStore';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import { finishedTitle, LEVEL_NOT_SAVED, levelNote, levelOptions, startLevelLabel, useHskLevel } from '@/hooks/useHskLevel';
import { useIntro } from '@/hooks/useIntro';
import { moduleRouteMap } from '@/hooks/useLearningNavigation';
import { useRoundProgress } from '@/hooks/useRoundProgress';
import { useStartLevel } from '@/hooks/useStartLevel';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';
import { authenticatedFetch } from '@/lib/authClient';
import { briefMeaning, definitionPlain } from '@/lib/definition';
import { atPosition, atStudyStep, partwayWord, resumePosition, type UnfinishedWord } from '@/lib/resume';
import { formatReviewTime, laterToday } from '@/lib/reviewTime';
import { useSignInNoticeVisible } from '@/lib/signInNotice';
import { calendarDates, weekLabel, type StudyCalendar } from '@/lib/studyCalendar';
import type { FinishedLevel } from '@/lib/types';
import { useLearningContext } from '@/context/LearningContext';
import { todayReviewKey, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { GUTTER, ios, MAX_SCALE, radius, textStyle, tidyText, useBigText, useScreenClass, warm } from '@/theme';

// 首页分两版（同网页）：第一次来的人看到要学的第一个词和每个词的五步学法，选好等级就开始；
// 学过的人看到今天该做什么、这一周的日历、主按钮要做的那个词和本级学了多少，一个按钮开始。换等级、账号在设置页

/** 示例词（学习页上的真实内容）：下一个新词取不到时顶上。二级的是二级学的第一个词：一级学完了，首页摆的就是它 */
const EXAMPLES: Record<Level, { word: string; pinyin: string; meaning: string }> = {
  1: { word: '学生', pinyin: 'xuésheng', meaning: 'student' },
  2: { word: '一起', pinyin: 'yìqǐ', meaning: 'together' },
  3: { word: '礼物', pinyin: 'lǐwù', meaning: 'gift; present' },
  4: { word: '师傅', pinyin: 'shīfu', meaning: 'master; qualified worker' },
};

/** 一级的第一个词是「一」：单独一格里一道横，像减号、像没加载出来。第一次来的人把前三个词一起摆出来，一眼看得出是数字 */
const FIRST_WORDS = '一二三';

const NOT_CONNECTED = 'Couldn’t connect. Check your connection and try again.';

/** 每个词的学习步骤，名称同学习页（grow：长的名字格子宽一点） */
const STEPS = [
  { label: 'Characters', grow: 1.25 },
  { label: 'Word', grow: 1 },
  { label: 'Phrases', grow: 1 },
  { label: 'Sentences', grow: 1.25 },
  { label: 'Practice', grow: 1 },
];

/**
 * 深蓝画板的内容：田字格里的词，字是白的。caption 说明这是哪个词，在左上角；下面跟拼音和意思，或者一行 note（还有几个要复习）。
 * 画板高度跟着内容走，词上下留的空一样多：有 caption 时，它占掉的那一截下面也补上
 */
function WordFace({ word, caption, pinyin, meaning, note }: { word: string; caption?: string; pinyin?: string; meaning?: string; note?: string }) {
  const { short, roomy, width } = useScreenClass();
  // 系统字号调得很大时意思不截断
  const big = useBigText();
  const one = Array.from(word).length === 1;
  // 一格最大多少：按屏幕高度分几档，下面的进度、五步学法才露得出来。三四个字的由 WordTiles 按宽度缩
  const tile = roomy ? (one ? 150 : 126) : short ? (pinyin === undefined ? 100 : 92) : one ? 118 : 108;
  const side = short ? 16 : 20;
  const pad = roomy ? 28 : short ? 14 : 20;
  const captioned = roomy ? 16 : 12;
  const captionHeight = textStyle.note.lineHeight + (roomy ? 12 : 6);
  const top = caption ? captioned : pad;
  const bottom = note ? captioned : caption && pinyin === undefined ? captioned + captionHeight : pad;
  return (
    <View style={[styles.wordFace, { paddingHorizontal: side, paddingTop: top, paddingBottom: bottom }]}>
      {caption && <Text style={[styles.caption, { marginBottom: roomy ? 12 : 6 }]}>{caption}</Text>}
      <WordTiles word={word} max={tile} room={width - GUTTER * 2 - side * 2} />
      {pinyin !== undefined && <Text style={[styles.facePinyin, { marginTop: roomy ? 14 : short ? 4 : 8 }]}>{pinyin}</Text>}
      {meaning !== undefined && <Text style={[styles.faceMeaning, roomy && styles.faceMeaningRoomy]} numberOfLines={big ? undefined : 3} {...tidyText}>{meaning}</Text>}
      {note && <Text style={[styles.faceMeaning, { marginTop: roomy ? 10 : 6 }]}>{note}</Text>}
    </View>
  );
}

function Home() {
  // 取数的几处依赖里 refreshKey、reloadKey 只用来触发重取，编译器会把它们去掉，回到前台、点 Try again 就不重取了
  // （现在碰巧因为有 try finally 编不了，不靠这个）
  'use no memo';
  const { userId } = useLearningContext();
  const { hydrated, restored, serverStateLoaded, session, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  // Start、进度行每点一次加一：等保存的时候又点了另一个，只按最后点的那个跳
  const navIntent = useRef(0);
  const [saving, setSaving] = useState(false);
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // 失焦、卸载时加一：Start、进度行等保存期间学习者点了别的标签、去了别处、退出、换号，都不再跳
  const focusSeq = useRef(0);
  useFocusEffect(
    useCallback(
      () => () => {
        focusSeq.current += 1;
      },
      []
    )
  );
  const [error, setError] = useState(false);
  // 连同是哪个词一起记：学习位置换了词（服务器上的晚到）、新词的详情还没取到或取失败时，不能把新词配上旧词的拼音和释义
  const [lastWordData, setLastWord] = useState<{ wordId: number; pinyin: string; definition: string } | null>(null);
  // 连同是谁的一起记：换了身份的那一下，上一个人的到期词不能让新来的人被当成学过的（见 returning）
  const [dueData, setDue] = useState<{ userId: string; items: { word_id: number; word?: string }[] } | null>(null);
  const due = dueData?.userId === userId ? dueData.items : null;
  const dueIds = due && due.map(item => item.word_id);
  const [dueFailed, setDueFailed] = useState(false);
  // 到期列表正在重取（回前台、回到首页）：显示的还是上次的。学过的人这时点主按钮先去复习页（那里重新取），
  // 不按上次的「没有到期」去学新词（第二天回来，上次取的是昨天的）
  const [dueStale, setDueStale] = useState(false);
  // 到期列表是哪天取到的：一直停在前台过了午夜（没有回前台的重取），点主按钮时按「不知道今天的到期」处理
  const dueDayRef = useRef<string | null>(null);
  // 上次取到期列表失败了：只在真正取到时清掉（发起重取时界面上的 dueFailed 会先清掉，重取还没回来时再切回前台也要接着试）
  const dueRefreshFailedRef = useRef(false);
  // 还没到期的词里最早的那个什么时候到（UTC 字符串）：没有到期词时告诉学习者今天晚些时候还有没有
  const [nextReviewAt, setNextReviewAt] = useState<string | null>(null);
  // 日历上要标的日子（哪天学过、哪天要复习），和到期列表一起回来；旧接口没有
  const [calendar, setCalendar] = useState<StudyCalendar | null>(null);
  // 上次学的词第一轮练习做完了没有（服务器按作答记录判断；旧接口没有）
  const [currentWord, setCurrentWord] = useState<{ wordId: number; practiced: boolean } | null>(null);
  // 服务器从学习记录里推出来的、学到一半的词（中间去复习了别的词、换了设备，学习位置就不在它上面了）
  const [unfinished, setUnfinished] = useState<UnfinishedWord | null>(null);
  // 下一个新词（和自评页问的是同一个），和到期列表一起回来；旧接口没有。version：取它的时候等级存过几次，之后又存过的就是上一级的词了
  const [nextWord, setNextWord] = useState<{ wordId: number; word: string; version: number } | null>(null);
  const partway = partwayWord(session, currentWord, unfinished);
  // 首页要显示的词：学到一半的那个；没有就是上次学的（选好了、还停在自评的不算学过）
  const shownWord = partway ?? (atStudyStep(session) ? { wordId: session.wordId as number, word: session.word as string } : null);
  const shownWordId = shownWord?.wordId ?? null;
  const lastWord = lastWordData && lastWordData.wordId === shownWordId ? lastWordData : null;
  // 上次没取到统计：回到前台时要接着取。等级和统计在下面的 useHskLevel 里取，它要用这里的 refreshKey，只能用 ref 传回来
  const overviewFailedRef = useRef(false);
  // 常驻后台久了再回来：到期数、本级进度重取（第二天回来不能还是昨天的）
  // 按到期列表是哪天取的判断（同复习页）；到期列表或统计上次没取到，下次回来接着重取
  const refreshKey = useForegroundRefresh(undefined, () =>
    dueRefreshFailedRef.current || overviewFailedRef.current ? null : dueDayRef.current);
  // 点「Try again」时加一：到期列表和统计都重取
  const [reloadKey, setReloadKey] = useState(0);
  // 切换等级立刻保存（同网页版）：只改本地的话，点进进度页读到的还是服务器上的旧等级。等它存完再跳转
  const hsk = useHskLevel(userId, `${refreshKey}-${reloadKey}`);
  const { levelKnown: levelLoaded, levelState, levelUnsaved, pickLevel, overview, overviewFailed } = hsk;
  const stats = overview?.overallProgress;
  overviewFailedRef.current = overviewFailed;
  // 到期列表上次是按第几次等级保存取的：只因为换了等级重取时，到期的词不变（只是学到一半的词按新等级算），
  // 点主按钮不用先去复习页
  const dueLevelRef = useRef(levelState.version);
  // 正在去下一级：等它存上的时候等级已经变了，标题、画板先照学完这一级的样子不动
  const [movingOn, setMovingOn] = useState<{ userId: string; finished: FinishedLevel } | null>(null);
  // 不知道是不是第一次来就点了开始、重取了一次（见 handleStart）：还是连不上的话在按钮上面说一声
  const [retriedFor, setRetriedFor] = useState<string | null>(null);

  // 切换账号 / 退回访客时立刻清掉上一个用户的首页缓存
  useEffect(() => {
    // 上一个身份的 Start 还在等也一并作废（它等完核对身份就不跳了，转圈要在这里收起）。等级按身份分开存，不用清
    setSaving(false);
    setLastWord(null);
    setDue(null);
    setDueFailed(false);
    setDueStale(false);
    setNextReviewAt(null);
    setCalendar(null);
    setCurrentWord(null);
    setUnfinished(null);
    setNextWord(null);
    setMovingOn(null);
    setRetriedFor(null);
    dueDayRef.current = null;
    dueRefreshFailedRef.current = false;
    setError(false);
  }, [userId]);

  // 今天已经复习过的词不算到期，没做完的那一轮里剩下的也算，与复习页一致
  const { openRound, reviewed, stillDue } = useRoundProgress(userId, session);
  const dueCount = dueIds === null ? null : stillDue(dueIds).length;

  // 学过的人（同网页）：有学习位置，或有到期复习，或服务器上学过词，或本机有没做完的复习。只看学习位置的话，新设备上（服务器没有位置、
  // 或位置 3 秒内没回来）老用户会被当成新用户，主按钮直接去学新词，到期复习被跳过。
  // 认出来以后不再变回去：重取失败时到期列表会先清空，只靠它认出来的人会闪回新用户页
  const [returningFor, setReturningFor] = useState('');
  const studied = Boolean(session.wordId) || openRound !== null || (dueIds?.length ?? 0) > 0 || (stats?.studiedWords ?? 0) > 0;
  if (userId && studied && returningFor !== userId) setReturningFor(userId);
  const returning = studied || (Boolean(userId) && returningFor === userId);

  // 第一次来的人从几级学起、要不要先问他会多少中文（规则见 lib/startLevel、hooks/useIntro）。
  // isNewLearner：学习位置、到期列表、统计都取到了，什么都没学过；老用户换了设备，本机是空的，要从服务器取回才知道
  const isNewLearner = serverStateLoaded && !returning && !unfinished && dueIds?.length === 0 && stats?.studiedWords === 0;
  // 没全取到、但也看得出没学过：统计没取到时，学习位置、到期的、以后要复习的都是空的也算。都不知道时不替他定等级
  const provenNew = !returning && !unfinished && (stats !== undefined || (serverStateLoaded && dueIds !== null && !nextReviewAt));
  // 到期列表和统计都有了结果（取到或明确失败）才知道是不是学过的人：之前 returning 为假只是还不知道
  const historyKnown = (dueIds !== null || dueFailed) && (overview !== null || overviewFailed);
  const start = useStartLevel(userId, hsk, { returning, isNewLearner, provenNew, looked: historyKnown && restored });
  const { level } = start;
  // 登录没读出来、登录失效这些提示层开着：先让他看完，不盖在上面
  const expiredPrompt = useExpiredPromptVisible();
  const signInNotice = useSignInNoticeVisible();
  const intro = useIntro(userId, start, { returning, busy: saving || expiredPrompt || signInNotice });

  // 学过的人在统计取回来以前（或取不到时）还不知道是哪一级：不先显示成四级再跳到三级
  const levelKnown = !returning || levelLoaded;

  // 首页那个词的拼音和释义
  useFocusEffect(
    useCallback(() => {
      if (!userId || !shownWordId) return;
      let alive = true;
      fetchWord(shownWordId)
        .then(w => alive && setLastWord({ wordId: shownWordId, pinyin: w.pinyin, definition: w.definition }))
        .catch(() => alive && setLastWord({ wordId: shownWordId, pinyin: '', definition: '' }));
      return () => {
        alive = false;
      };
    }, [userId, shownWordId, refreshKey, reloadKey])
  );

  // 回到首页即结束复习：复习到一半离开（返回键、关掉 App 再打开）以后，接着学、学新词不能还带着复习模式（同网页）
  useFocusEffect(
    useCallback(() => {
      if (hydrated && session.reviewMode) updateSession({ reviewMode: null });
    }, [hydrated, session.reviewMode, updateSession])
  );

  // 到期复习和统计（本级进度、服务端已存的 HSK 等级）对每个身份都取：是不是学过的人要靠它们判断（见 returning）。
  // 等级存完也重取：学到一半的词按等级算，不重取的话主按钮还接着上一级的词
  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let alive = true;
      const lastWordId = session.wordId;
      const forLevel = dueLevelRef.current !== levelState.version;
      dueLevelRef.current = levelState.version;
      setDueFailed(false);
      if (!forLevel) setDueStale(true);
      // 列表算哪天的按发请求这一刻：午夜前查、午夜后才回来的空列表是昨天的
      const requestedDay = todayReviewKey();
      // 带上正在学的词：服务器告诉它第一轮练完了没有。next=1：顺便要下一个新词
      authenticatedFetch(`/api/review/user/${userId}/due?limit=200&next=1${lastWordId ? `&current=${lastWordId}` : ''}`)
        .then(r => r.json())
        .then(result => {
          if (!alive) return;
          setDueStale(false);
          if (result?.success && Array.isArray(result.data)) {
            dueDayRef.current = requestedDay;
            dueRefreshFailedRef.current = false;
            setDueFailed(false);
            setDue({ userId, items: result.data });
            setNextReviewAt(result.nextReviewAt ?? null);
            setCalendar(result.calendar ?? null);
            setCurrentWord(result.current ?? null);
            setUnfinished(result.unfinished ?? null);
            setNextWord(result.nextWord ? { ...result.nextWord, version: levelState.version } : null);
          } else {
            dueRefreshFailedRef.current = true;
            setDueFailed(true);
            setDue(null);
          }
        })
        .catch(() => {
          if (!alive) return;
          setDueStale(false);
          dueRefreshFailedRef.current = true;
          setDueFailed(true);
          setDue(null);
        });
      return () => {
        alive = false;
      };
    }, [userId, session.wordId, refreshKey, reloadKey, levelState.version])
  );

  /**
   * 点下时记下身份、第几次进入这一页、第几次点跳转：等完以后学习者已经去了别处、换了号，
   * 或者又点了另一个跳转（Start 和进度行），就不再跳
   */
  const stayingHere = () => {
    const owner = userId;
    const focus = focusSeq.current;
    const intent = ++navIntent.current;
    return () => userIdRef.current === owner && focusSeq.current === focus && navIntent.current === intent;
  };

  // 学到一半就走了（没练完）的词：给「接着学」，直接回到那一步。只有「Learn a new word」的话，点下去又是同一个词，从自评重来。
  // 学到一半的词自己也到期了：复习的时候就练到它，不说「复习完再回到它」
  const partwayDue = partway !== null && Boolean(dueIds?.includes(partway.wordId));
  // 到期的只有这个词自己（第一轮只练了一部分的词马上就算到期）：接着学就是在练它，不另外说「先复习」
  const onlyCurrentDue = partway !== null && dueIds !== null && dueIds.every(id => id === partway.wordId || reviewed.includes(id));
  // 本机有没做完的一轮：不用等到期列表，断网也能接着做
  const hasDue = openRound !== null || ((dueCount ?? 0) > 0 && !onlyCurrentDue);
  // Start 等保存时这些可能变了（到期列表、统计晚到）：等完读最新的
  const latest = useRef({ returning, hasDue, dueFailed, dueStale, dueCount, overview, overviewFailed, partway });
  latest.current = { returning, hasDue, dueFailed, dueStale, dueCount, overview, overviewFailed, partway };
  // 到期列表和统计都没取到、也没有学习位置：不知道是不是学过的人。主按钮先去复习页（那里重取），不直接学新词
  const historyUnknown = !returning && dueFailed && overviewFailed;

  /** 回到学到一半的那个词、那一步。学习位置就停在它上面时不用再写一遍 */
  const continueWord = (word: UnfinishedWord) => {
    if (!atPosition(session, word)) updateSession(resumePosition(word));
    router.replace(moduleRouteMap[word.module] as any);
  };

  /**
   * 主按钮（同网页版）：有到期复习先复习，没有就学新词。Start 进行中等级分段锁住（saving）：不会和等待期间新选的并发。
   * next：一、二级学完了，换到下一级学新词。skipReviews：他自己点了「start HSK 2」，有到期的也先不去复习
   */
  const handleStart = async (next?: FinishedLevel, skipReviews = false) => {
    if (!userId) return;
    // 打开时断网，又没在这台设备上选过等级：不知道是不是第一次来。替他定成一级，可能改掉学过的人的；就这么开始，连上以后
    // 零基础的人学的是四级的词。先重取：取到了，第一次来的会弹出说明问他；还是连不上就停在首页说一声
    if (start.unsure && historyUnknown) {
      setRetriedFor(userId);
      setReloadKey(k => k + 1);
      return;
    }
    const owner = userId;
    const here = stayingHere();
    setSaving(true);
    setError(false);
    acknowledgeLevelFailure(owner);
    if (next) {
      setMovingOn({ userId, finished: next });
      pickLevel(next.next);
      // 第一次来的：没答会多少中文的按一级存，以前没存上的再存一次
    } else if (!returning) start.settle();
    try {
      // 等级没存上：提示由 levelStore 管（重取统计读到其实存上了会清掉），这里不另记一份
      if (!(await levelSaved(owner))) return;
      if (!here()) return;
      const now = latest.current;
      // 学过的人：到期列表没取到（或还在取）时先去复习页，那里会重新取；不能按「没有到期」直接去学新词，
      // 那会跳过到期的复习（同网页）。新用户只在确实有到期时才去；到期列表和统计都没取到的，不知道是不是新用户，也先去复习页
      const dueFromAnotherDay = dueDayRef.current !== null && dueDayRef.current !== todayReviewKey();
      // 统计没取到（不知道是不是学过的人），到期列表也说不准（没取到、正在重取、或是别的日子取的）：先去复习页
      const unsure = !now.returning && now.overviewFailed && (now.dueFailed || now.dueStale || dueFromAnotherDay);
      // 到期列表正在重取的（显示的是上次的）、别的日子取的也先去复习页。确知的新用户不这样：上次取到的没学过、没到期，
      // 去复习页只会看到「复习完了」
      // 学到一半的词（没有别的到期）直接接着学：重取的这一会儿不把人岔到复习页去
      const reviewFirst = skipReviews ? false : now.partway ? now.hasDue
        : now.returning ? now.hasDue || now.dueFailed || now.dueCount === null || now.dueStale || dueFromAnotherDay
          : now.hasDue || unsure;
      if (reviewFirst) router.replace(now.hasDue ? '/review' : '/today-review');
      else if (now.partway) continueWord(now.partway);
      else router.replace('/word-learning-entrance');
    } catch {
      if (here()) setError(true);
    } finally {
      // 收起转圈只看页面还在、身份没变（又点了进度行也要收起：进度行没跳成时不能一直转）
      if (mountedRef.current && userIdRef.current === owner) {
        setSaving(false);
        setMovingOn(null);
      }
    }
  };

  const progress = stats?.levels?.[String(level)];
  // 这一级的词都学过了：不再说「该学个新词了」
  const levelDone = levelKnown && progress !== undefined && progress.words > 0 && progress.studied >= progress.words;
  const otherLevel = (level === 4 ? 3 : level + 1) as Level;
  const other = stats?.levels?.[String(otherLevel)];
  // 一、二级学完了、没有新词了：带到下一级，不让人点进「Learn a new word」却什么都没有。刚换了等级、统计还是旧的时不算
  const finished = movingOn?.userId === userId ? movingOn.finished
    : levelKnown && !partway && stats?.finishedLevel?.level === level ? stats.finishedLevel : null;
  // 没有别的要先做的，主按钮就是去下一级。正在重取到期的（换标签回来）也这样显示，点下去照旧先去复习页看一眼（见 handleStart）
  const startsNextLevel = returning && !hasDue && !partway && !dueFailed && dueCount !== null ? finished : null;
  // 这一级学满了、又没有别的新词可学：一、二级学满了还有没学过的（这一级的词换过一批）就照常学新词
  const nothingNew = levelDone && (level > 2 || !nextWord);

  const levelFailed = error || levelState.failed;
  // 画板连点的第二下会落到下一页的按钮上：也要记（同主次按钮）
  const guard = useCarriedTapGuard();
  const goProgress = async () => {
    // 进度页读服务器上的等级：刚切换的要先存上；等的时候去了别处、换了号就不再跳
    if (!userId) return;
    const here = stayingHere();
    if ((await levelSaved(userId)) && here()) router.replace('/learning-dashboard');
  };

  const { short, roomy, narrow, width } = useScreenClass();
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

  const wordAfterReviews = returning && (openRound || !dueFailed) && hasDue && partway !== null && !partwayDue ? partway : null;
  const questionsLeft = openRound && `${openRound.questionsLeft} ${openRound.questionsLeft === 1 ? 'question' : 'questions'} left`;
  // 学完了这一级、还有到期的：先说学完了，下面一行给两个去处
  const finishedFirst = returning && hasDue && !openRound && !wordAfterReviews ? finished : null;
  const title = !returning ? `Learn HSK\u00a0${level} words`
    : openRound ? 'Pick up your review'
      : hasDue ? `${dueCount} ${dueCount === 1 ? 'word' : 'words'} to review`
        : partway ? 'Pick up where you left off'
          : dueFailed || dueCount === null ? 'Welcome back'
            : finished ? finishedTitle(finished)
              : nothingNew ? `You’ve studied every HSK\u00a0${level} word`
                : 'Ready for a new word?';
  const sub = !returning ? 'A few minutes a day. Each word comes back just before you forget it.'
    : wordAfterReviews ? null // 见 subLink
      : questionsLeft ? `${questionsLeft}.`
        : dueFailed ? 'Couldn’t load your reviews.'
          : dueCount === null ? 'Checking what’s due…'
            : hasDue ? (finished ? `${finishedTitle(finished)}.` : nothingNew ? `You’ve studied every HSK\u00a0${level} word. Reviews keep them fresh.` : 'Reviews first, then a new word.')
              : !partway && !finished && levelDone && other && other.studied < other.words
                ? `${reviewsNow} ${nextLine} For more new words, switch to HSK\u00a0${otherLevel} in Settings.`
                // 一行放不下：第二句整句换行，不从句子中间断开
                : [reviewsNow, nextLine].filter(Boolean).join('\n');

  const subLink = wordAfterReviews
    ? { before: questionsLeft ? `${questionsLeft}, then` : 'Reviews first, then', link: <>back to <Zh>{wordAfterReviews.word}</Zh></>, after: '.', label: `Continue ${wordAfterReviews.word}`, onPress: guard(() => continueWord(wordAfterReviews)) }
    : finishedFirst ? { before: 'Review these first, or', link: `start HSK\u00a0${finishedFirst.next}`, after: '.', label: `Start HSK ${finishedFirst.next}`, onPress: guard(() => void handleStart(finishedFirst, true)) }
    : returning && dueFailed && !openRound ? { before: 'Check your connection.', link: 'Try again', label: 'Try again', onPress: () => setReloadKey(k => k + 1) } : null;

  // 画板里放主按钮要做的那个词：第一个到期的 → 没学完的那个 → 下一个新词；
  // 到期列表取不到、都学完了时退回上次学的词，第一次来的退回所选等级里的一个示例词。
  // 到期的词、下一个新词只摆汉字：拼音和意思正是接下来要考、要自评的，先写出来就等于给了答案
  // 有没做完的一轮时主按钮接着做它：放它剩下的第一个词。里面答过题的词已经不在到期列表上，只看列表的话会放成下一个新词
  const firstDue = hasDue ? openRound?.words[0]?.word ?? due?.find(item => !reviewed.includes(item.word_id))?.word : undefined;
  const lastFace = shownWord && {
    word: shownWord.word,
    // 还在取的时候占着这一行，取到了大字不跳
    pinyin: lastWord?.pinyin || '\u00a0',
    meaning: lastWord ? briefMeaning(definitionPlain(lastWord.definition)) || 'You studied this word last time.' : '\u00a0',
  };
  const example = EXAMPLES[level];
  // 换了等级、列表还没重取回来，或者等级还没定、还没存上：里面「下一个新词」是上一级的，画板先空着
  const nextWordHidden = (nextWord !== null && nextWord.version !== levelState.version)
    || (!returning && (start.undecided || start.pending || levelUnsaved || levelState.pending));
  const gap = short ? 12 : 20;
  const face = [styles.face, { marginTop: gap }];
  const wordOnly = (word: string, caption: string, note?: string) => (
    <Panel tone="brand" style={face}><WordFace word={word} caption={caption} note={note} /></Panel>
  );
  // 到期列表没取到（断网）时，这一轮里剩下的几个也数得出来
  const dueOnBoard = dueCount ?? openRound?.words.length ?? 0;
  const wordPanel = firstDue ? wordOnly(firstDue, 'Due today', dueOnBoard > 1 ? `and ${dueOnBoard - 1} more` : undefined)
    : partway && lastFace ? (
      // 没学完的词：整块能点，接着学。标题已经说了「接着上次的学」，不再另写一行
      <Pressable
        style={({ pressed }) => [styles.panel, face, pressed && styles.facePressed]}
        onPress={guard(() => continueWord(partway))}
        accessibilityRole="button"
        accessibilityLabel={`Continue ${partway.word}`}
      >
        <WordFace {...lastFace} />
      </Pressable>
    )
      // 下一个新词：和自评页问的是同一个
      : nextWord && levelKnown && !nextWordHidden ? (returning ? wordOnly(nextWord.word, 'Up next')
        : level === 1 && nextWord.word === FIRST_WORDS[0] ? wordOnly(FIRST_WORDS, 'Your first words') : wordOnly(nextWord.word, 'Your first word'))
        // 一、二级学完了，主按钮是去下一级：摆下一级的词，不摆刚学过的
        : startsNextLevel ? wordOnly(EXAMPLES[startsNextLevel.next].word, startsNextLevel.next === 2 && stats?.levels?.['2']?.studied === 0 ? 'First word in HSK\u00a02' : `A word from HSK\u00a0${startsNextLevel.next}`)
          // 还没取回来：先占住位置，不拿别的词顶替
          : (dueIds === null || (nextWordHidden && !levelFailed)) && !dueFailed ? <Panel tone="brand" style={[face, { minHeight: roomy ? 216 : short ? 158 : 186 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
            : returning && lastFace ? <Panel tone="brand" style={face}><WordFace {...lastFace} caption="Last studied" /></Panel>
              : levelKnown ? <Panel tone="brand" style={face}><WordFace {...example} caption={`A word from HSK\u00a0${level}`} /></Panel>
                // 学过、但还不知道是哪一级：不拿默认的四级冒充
                : null;

  return (
    <>
      <Screen
        nav={
          <NavBar
            left={
              <View style={styles.brand}>
                <Image source={require('../../../assets/images/app-icon.png')} style={styles.logo} accessible={false} />
                {/* 窄屏加大字号时这一行放不下：缩名字，不把右边的按钮挤出边距 */}
                <Text style={styles.brandName} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} maxFontSizeMultiplier={MAX_SCALE.nav}>Word Learning</Text>
              </View>
            }
            right={<NavButton label="How it works" onPress={intro.show} />}
          />
        }
        style={short && styles.short}
        footer={hydrated && (
          <>
            {/* 等级没存上时点开始会停在首页：原因写在按钮上面，不用往下滚才看得到 */}
            {levelFailed ? <NoticeLine style={styles.notice}>{LEVEL_NOT_SAVED}</NoticeLine>
              : retriedFor === userId && historyUnknown && start.unsure ? <NoticeLine style={styles.notice}>{NOT_CONNECTED}</NoticeLine> : null}
            <PrimaryButton
              // key：说明弹层收起时算新出现的，连点「Get started」的第二下不会接着点中它（弹层盖着的时候它就在同一处）
              key={intro.open ? 'covered' : 'open'}
              title={
                historyUnknown
                  ? 'Start'
                  : !returning
                    ? 'Start my first word'
                    : openRound
                      ? 'Continue your review'
                      : hasDue
                        ? `Review ${dueCount} ${dueCount === 1 ? 'word' : 'words'}`
                        // 到期的没取到时也一样：有学到一半的词就直接接着学，写的和去的是同一个地方
                        : partway
                          ? `Continue ${partway.word}`
                          : dueFailed ? 'Go to today’s review' : startsNextLevel ? startLevelLabel(startsNextLevel) : 'Learn a new word'
              }
              onPress={() => void handleStart(startsNextLevel ?? undefined)}
              // 等本地与服务端状态恢复完毕再放开主按钮；复习接口失败（dueFailed）时放开按钮避免卡死。
              // 等的时候转圈，不是灰的：灰的看着像不能用
              loading={saving || !restored || (openRound ? false : returning ? dueIds === null && !dueFailed : !historyKnown)}
            />
          </>
        )}
      >
        {/* 本机的学习位置读出来才知道是不是学过的人（同网页）：先按新访客画，会闪一下。
            第一次来的人还要等选过几级读出来（start.loaded），不闪一下四级；本机存储卡住、一直读不出的不等 */}
        {hydrated && (returning || start.loaded || restored) && (
          <>
            {/* 到期的还没回来、又不知道学到哪：过一会儿才显示，网快的时候标题不闪一下 */}
            <Late active={returning && dueCount === null && !dueFailed && !partway && !openRound}>
              {startsNextLevel ? (
                // 学完了一级：是成就，和看板、自评页一样放徽章。矮屏上放在标题旁边，不把画板挤下去
                <View style={[styles.finished, short && styles.finishedShort]}>
                  <Icon name="done" size={short ? 40 : 48} maxScale={1.3} color={warm.icon} />
                  <PageTitle sub={sub} style={short && styles.finishedTitle}>{title}</PageTitle>
                </View>
              ) : <PageTitle sub={sub}>{title}</PageTitle>}
            </Late>
            {/* 标题下面这句带着一个去处：没取到的重取；画板和主按钮都是复习时，想先接着学那个词的从这里去。
                单独一个按钮，不嵌在句子里：嵌着的话安卓读屏器选不中 */}
            {subLink && (
              <View style={[styles.sub, short && styles.subShort, sub !== null && styles.subNext]}>
                <Text style={styles.subText}>{subLink.before} </Text>
                <Pressable
                  onPress={subLink.onPress}
                  hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel={subLink.label}
                  style={({ pressed }) => pressed && styles.dim}
                >
                  <Text style={styles.subLink}>{subLink.link}</Text>
                </Pressable>
                {/* 只有一个句点：单独念出来是「Period」，读屏时跳过 */}
                {subLink.after ? <Text style={styles.subText} accessibilityElementsHidden importantForAccessibility="no">{subLink.after}</Text> : null}
              </View>
            )}

            {returning ? (
              <View style={{ marginTop: gap }}>
                <Calendar today={today} studied={days.studied} next={days.next} label={weekLabel(days, today)} />
              </View>
            ) : (
              // 第一次来的人先选等级，下面的示例词跟着变
              <View style={{ marginTop: gap }}>
                <Segmented label="Your level" options={levelOptions(stats)} value={level} disabled={saving} onChange={next => { setError(false); pickLevel(next); }} />
                <Text style={[styles.levelNote, short && styles.levelNoteShort]}>{levelNote(level, stats, overviewFailed)}</Text>
              </View>
            )}

            {wordPanel}

            {returning ? (levelKnown && progress && progress.words > 0 ? (
              <Pressable
                style={({ pressed }) => [styles.progress, short && styles.progressShort, pressed && styles.progressPressed]}
                onPress={guard(() => void goProgress())}
                accessibilityRole="button"
                accessibilityLabel={`Progress: ${progress.studied} of ${progress.words} HSK ${level} words studied`}
              >
                <View style={styles.progressRow}>
                  <Text style={styles.progressLevel}>HSK {level}</Text>
                  <Text style={styles.progressCount}>{progress.studied} of {progress.words} words</Text>
                </View>
                <Meter value={progress.studied} max={progress.words} />
              </Pressable>
            ) : overviewFailed ? (
              // 到期的也没取到时标题下面已经说了连不上，不再说一遍。画板空着（学过，但不知道是哪一级）时说得大一点
              !dueFailed && (
                <View style={{ marginTop: gap }}>
                  {wordPanel ? <NoticeLine onRetry={() => setReloadKey(k => k + 1)}>Couldn’t load your progress.</NoticeLine>
                    : <LoadError title="Couldn’t load your progress" onRetry={() => setReloadKey(k => k + 1)} />}
                </View>
              )
            ) : <View style={[styles.progress, short && styles.progressShort, styles.progressBlank]} />) : (
              // 每个词按这五步学（同学习页顶部的步骤条）
              <View style={{ marginTop: short ? 10 : 20 }} accessible accessibilityLabel={`Five short steps for each word: ${STEPS.map(step => step.label).join(', ')}`}>
                <Text style={styles.stepsTitle}>Five short steps for each word</Text>
                <View style={[styles.steps, short && styles.stepsShort]}>
                  {STEPS.map(({ label, grow }, i) => (
                    <View key={label} style={{ flexGrow: grow, flexBasis: 0 }}>
                      <View style={styles.stepBar} />
                      {/* 五个名字同一个大小，放大的上限按屏宽取刚好放得下的；窄屏上第一个用短的，字小一点 */}
                      <Text style={[styles.stepName, narrow && styles.stepNameNarrow]} numberOfLines={1} maxFontSizeMultiplier={width >= 430 ? 1.15 : width >= 390 ? 1.05 : 1}>{i === 0 && width < 375 ? 'Chars' : label}</Text>
                    </View>
                  ))}
                </View>
              </View>
            )}
          </>
        )}
      </Screen>
      <HowItWorks open={intro.open} ask={intro.asking ? { levels: stats?.levels, onAnswer: pickLevel } : undefined} onClose={intro.close} />
    </>
  );
}

export default function LearnTab() {
  // keep：换到别的标签再回来不重新加载，到期数、进度按焦点在背后重取
  return <TabPage name="index" keep><Home /></TabPage>;
}

const styles = StyleSheet.create({
  // 矮屏上一屏刚好放得下
  short: { paddingTop: 4, paddingBottom: 10 },
  brand: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 8 },
  logo: { width: 28, height: 28, borderRadius: 7 },
  brandName: { flexShrink: 1, ...textStyle.note, fontWeight: '700' },
  notice: { marginBottom: 12 },
  finished: { gap: 12 },
  finishedShort: { flexDirection: 'row', gap: 10 },
  finishedTitle: { flex: 1 },
  levelNote: { ...textStyle.note, color: ios.secondary, marginTop: 8 },
  levelNoteShort: { marginTop: 6 },
  dim: { opacity: 0.6 },
  sub: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 },
  subShort: { marginTop: 4 },
  subNext: { marginTop: 0 }, // 接在标题下的灰字后面
  subText: { ...textStyle.body, color: ios.secondary },
  subLink: { ...textStyle.body, fontWeight: '600', color: ios.tint },
  panel: { borderRadius: radius.panel, backgroundColor: ios.tint },
  face: { justifyContent: 'center' },
  facePressed: { backgroundColor: ios.tintPressed, transform: [{ scale: 0.985 }] },
  wordFace: { alignItems: 'center' },
  caption: { ...textStyle.note, fontWeight: '600', color: 'rgba(255, 255, 255, 0.9)', alignSelf: 'flex-start' },
  facePinyin: { fontSize: 24, lineHeight: 30, fontWeight: '600', color: ios.surface, textAlign: 'center' },
  faceMeaning: { ...textStyle.body, lineHeight: 23, color: 'rgba(255, 255, 255, 0.9)', textAlign: 'center', marginTop: 2 },
  faceMeaningRoomy: { marginTop: 4 },
  // 整行能点：上下多占一点，按下去的底色也好看
  progress: { marginTop: 12, marginHorizontal: -8, marginBottom: -8, paddingHorizontal: 8, paddingVertical: 8, gap: 8, borderRadius: 12 },
  progressShort: { marginTop: 4 },
  progressPressed: { backgroundColor: ios.bg },
  progressBlank: { height: 55 },
  progressRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12 },
  progressLevel: { ...textStyle.note, fontWeight: '600' },
  progressCount: { ...textStyle.note, color: ios.secondary },
  stepsTitle: { ...textStyle.note, fontWeight: '600' },
  steps: { flexDirection: 'row', gap: 6, marginTop: 12 },
  stepsShort: { marginTop: 6 },
  stepBar: { height: 8, borderRadius: 4, backgroundColor: ios.tintSoft, marginBottom: 6 },
  stepName: { ...textStyle.cap, color: ios.secondary, textAlign: 'center' },
  stepNameNarrow: { fontSize: 11, lineHeight: 15 },
});
