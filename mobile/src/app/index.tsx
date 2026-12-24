import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { FormSwitch } from '@/components/Form';
import HowItWorks from '@/components/HowItWorks';
import Icon from '@/components/Icon';
import ListRow, { ListCard } from '@/components/ListRow';
import { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import NoticeLine from '@/components/NoticeLine';
import Screen from '@/components/Screen';
import ScrollArea from '@/components/ScrollArea';
import SectionHeader from '@/components/SectionHeader';
import WordTile from '@/components/WordTile';
import { fetchWord } from '@/lib/apiClient';
import { autoPlaySetting, setAutoPlay, subscribeAutoPlay } from '@/lib/autoPlay';
import {
  acknowledgeLevelFailure,
  beginLevelRead,
  chooseLevel,
  getLevelState,
  levelIsKnown,
  levelSaved,
  noteServerLevel,
  shownLevel,
  subscribeLevel,
  type Level,
} from '@/lib/levelStore';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import { moduleRouteMap } from '@/hooks/useLearningNavigation';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';
import { authenticatedFetch } from '@/lib/authClient';
import { definitionPlain } from '@/lib/definition';
import { atPosition, atStudyStep, partwayWord, resumePosition, type UnfinishedWord } from '@/lib/resume';
import { laterToday } from '@/lib/reviewTime';
import type { DashboardData } from '@/lib/types';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { ios, MAX_SCALE, pinyinColor, spacing, textStyle, tidyText, useScale } from '@/theme';
import { hapticSelection } from '@/lib/haptics';

const LEVELS: { level: Level; words: number; example: { chars: string; pinyin: string; meaning: string } }[] = [
  { level: 3, words: 300, example: { chars: '礼物', pinyin: 'lǐwù', meaning: 'gift; present' } },
  { level: 4, words: 600, example: { chars: '师傅', pinyin: 'shīfu', meaning: 'master; qualified worker' } },
];

const LEVEL_NOT_SAVED = 'Couldn’t save your level. Check your connection and try again.';

/** 每个词的学习步骤，名称同学习页顶部的步骤条 */
const STEPS = ['Characters', 'Word', 'Phrases', 'Sentences', 'Practice'];

export default function HomeScreen() {
  const { userId } = useLearningContext();
  const { hydrated, restored, session, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  // 切换等级立刻保存（同网页版）：只改本地的话，点进看板读到的还是服务器上的旧等级。等它存完再跳转。
  // 选择、保存、服务器上的等级都在 levelStore（模块级、按身份分开）：离开首页再回来，新首页接着用
  const levelState = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeLevel(userId, listener), [userId]),
    () => getLevelState(userId)
  );
  const level = shownLevel(levelState);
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
  // 失焦、卸载时加一：Start、进度行等保存期间学习者点了别处（App 全用 replace，首页会卸载）、退出、换号，都不再跳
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
  const [overview, setOverview] = useState<DashboardData | null>(null);
  const [dueIds, setDueIds] = useState<number[] | null>(null);
  const [dueFailed, setDueFailed] = useState(false);
  // 到期列表正在重取（回前台、回到首页）：显示的还是上次的。学过的人这时点主按钮先去复习页（那里重新取），
  // 不按上次的「没有到期」去学新词（第二天回来，上次取的是昨天的）
  const [dueStale, setDueStale] = useState(false);
  // 到期列表上次是按第几次等级保存取的：只因为换了等级重取时，到期的词不变（只是学到一半的词按新等级算），
  // 点主按钮不用先去复习页
  const dueLevelRef = useRef(levelState.version);
  // 到期列表是哪天取到的：一直停在前台过了午夜（没有回前台的重取），点主按钮时按「不知道今天的到期」处理
  const dueDayRef = useRef<string | null>(null);
  // 上次取到期列表失败了：只在真正取到时清掉（发起重取时界面上的 dueFailed 会先清掉，重取还没回来时再切回前台也要接着试）
  const dueRefreshFailedRef = useRef(false);
  // 还没到期的词里最早的那个什么时候到（UTC 字符串）：没有到期词时告诉学习者今天晚些时候还有没有
  const [nextReviewAt, setNextReviewAt] = useState<string | null>(null);
  // 上次学的词第一轮练习做完了没有（服务器按作答记录判断；旧接口没有）
  const [currentWord, setCurrentWord] = useState<{ wordId: number; practiced: boolean } | null>(null);
  // 服务器从学习记录里推出来的、学到一半的词（中间去复习了别的词、换了设备，学习位置就不在它上面了）
  const [unfinished, setUnfinished] = useState<UnfinishedWord | null>(null);
  const partway = partwayWord(session, currentWord, unfinished);
  // 首页要显示的词：学到一半的那个；没有就是上次学的（选好了、还停在自评的不算学过）
  const shownWord = partway ?? (atStudyStep(session) ? { wordId: session.wordId as number, word: session.word as string } : null);
  const shownWordId = shownWord?.wordId ?? null;
  const lastWord = lastWordData && lastWordData.wordId === shownWordId ? lastWordData : null;
  const [overviewFailed, setOverviewFailed] = useState(false);
  const [showHow, setShowHow] = useState(false);
  const { width, height, fontScale } = useWindowDimensions();
  const compact = height < 700;
  const bigText = fontScale > 1.3;
  const badge = 28 * useScale(MAX_SCALE.badge);
  // 五个步骤名同一个大小：各自缩字的话，安卓上缩小的那个不居中，对不齐上面的圆圈。放大的上限按屏宽取刚好放得下的
  const stepScale = width >= 430 ? 1.25 : width >= 390 ? 1.1 : 1;

  // 切换账号 / 退回访客时立刻清掉上一个用户的首页缓存
  useEffect(() => {
    // 上一个身份的 Start 还在等也一并作废（它等完核对身份就不跳了，转圈要在这里收起）。等级按身份分开存，不用清
    setSaving(false);
    setLastWord(null);
    setOverview(null);
    setOverviewFailed(false);
    setDueIds(null);
    setDueFailed(false);
    setDueStale(false);
    setNextReviewAt(null);
    setCurrentWord(null);
    setUnfinished(null);
    dueDayRef.current = null;
    dueRefreshFailedRef.current = false;
    setError(false);
  }, [userId]);

  const levelInfo = LEVELS.find(l => l.level === level)!;
  // 学过的人（同网页）：有学习位置，或有到期复习，或服务器上学过词。只看学习位置的话，新设备上（服务器没有位置、
  // 或位置 3 秒内没回来）老用户会被当成新用户，主按钮直接去学新词，到期复习被跳过
  const returning =
    Boolean(session.wordId) || (dueIds?.length ?? 0) > 0 || (overview?.overallProgress?.studiedWords ?? 0) > 0;
  // 学过的人在统计取回来以前（或取不到时）还不知道是哪一级：两个都不选中，不先显示成四级再跳到三级
  const levelKnown = !returning || levelIsKnown(levelState);
  const isGuest = !userId || userId.startsWith('guest_');

  // 常驻后台久了再回来：到期数、本级进度重取（第二天回来不能还是昨天的）
  // 按到期列表是哪天取的判断（同复习页）；到期列表或统计上次没取到，下次回来接着重取
  const refreshKey = useForegroundRefresh(undefined, () =>
    dueRefreshFailedRef.current || overviewFailed ? null : dueDayRef.current);
  // 点「Try again」时加一：到期列表和统计都重取
  const [reloadKey, setReloadKey] = useState(0);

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
      // 带上正在学的词：服务器告诉它第一轮练完了没有
      authenticatedFetch(`/api/review/user/${userId}/due?limit=200${lastWordId ? `&current=${lastWordId}` : ''}`)
        .then(r => r.json())
        .then(result => {
          if (!alive) return;
          setDueStale(false);
          if (result?.success && Array.isArray(result.data)) {
            dueDayRef.current = requestedDay;
            dueRefreshFailedRef.current = false;
            setDueFailed(false);
            setDueIds((result.data as { word_id: number }[]).map(r => r.word_id));
            setNextReviewAt(result.nextReviewAt ?? null);
            setCurrentWord(result.current ?? null);
            setUnfinished(result.unfinished ?? null);
          } else {
            dueRefreshFailedRef.current = true;
            setDueFailed(true);
            setDueIds(null);
          }
        })
        .catch(() => {
          if (!alive) return;
          setDueStale(false);
          dueRefreshFailedRef.current = true;
          setDueFailed(true);
          setDueIds(null);
        });
      return () => {
        alive = false;
      };
    }, [userId, session.wordId, refreshKey, reloadKey, levelState.version])
  );

  // 统计（本级进度、服务器上存的等级）。等级保存每完成一次（成没成）也重取：发出时有保存在路上的，
  // 读到的等级可能是存之前的，不用（见 noteServerLevel）；没存上时服务器其实可能已经改了，重取才知道
  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let alive = true;
      const read = beginLevelRead(userId);
      authenticatedFetch(`/api/analytics/user/${userId}/dashboard`)
        .then(r => r.json())
        .then(result => {
          if (!alive) return;
          if (!result?.success) {
            setOverviewFailed(true);
            return;
          }
          const data = result.data as DashboardData;
          setOverviewFailed(false);
          setOverview(data);
          // 分段控件显示用户存过的等级（正在存的选择优先；后端没存过的按 4 返回）。不认识的值不当成确认过
          const saved = data.overallProgress?.hskLevel;
          if (saved === 3 || saved === 4) noteServerLevel(userId, read, saved);
        })
        .catch(() => {
          if (alive) setOverviewFailed(true);
        });
      return () => {
        alive = false;
      };
    }, [userId, refreshKey, reloadKey, levelState.version])
  );

  const pickLevel = (next: Level) => {
    // 点的就是现在选中的：正在存它，或者服务器上就是它（没存过时服务器按 4 返回）。
    // 还没从服务器读到等级时点哪个就存哪个：统计和到期都取不到的老用户按新访客画、4 级是默认选中的，点它也要存；
    // 正提示没存上时也一样（重试）
    if (!userId || (next === level && levelIsKnown(levelState) && !levelState.failed)) return;
    setError(false);
    // 排队保存，没存上时 levelStore 会退回显示、记下没存上（下面的提示）
    void chooseLevel(userId, next);
  };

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

  // 今天已经复习过的词不算到期，和复习页的过滤一致
  const reviewed = reviewedToday(session);
  const due = dueIds === null ? null : dueIds.filter(id => !reviewed.includes(id)).length;
  // 学到一半就走了（没练完）的词：给「接着学」，直接回到那一步。只有「Learn a new word」的话，点下去又是同一个词，从自评重来。
  // 学到一半的词自己也到期了：复习的时候就练到它，不说「复习完再回到它」
  const partwayDue = partway !== null && Boolean(dueIds?.includes(partway.wordId));
  // 到期的只有这个词自己（第一轮只练了一部分的词马上就算到期）：接着学就是在练它，不另外说「先复习」
  const onlyCurrentDue = partway !== null && dueIds !== null && dueIds.every(id => id === partway.wordId || reviewed.includes(id));
  const hasDue = (due ?? 0) > 0 && !onlyCurrentDue;
  // 到期列表和统计都有了结果（取到或明确失败）才知道是不是学过的人：之前 returning 为假只是还不知道
  const historyKnown = (dueIds !== null || dueFailed) && (overview !== null || overviewFailed);
  // Start 等保存时这些可能变了（到期列表、统计晚到）：等完读最新的
  const latest = useRef({ returning, hasDue, dueFailed, dueStale, due, overview, overviewFailed, partway });
  latest.current = { returning, hasDue, dueFailed, dueStale, due, overview, overviewFailed, partway };
  // 到期列表和统计都没取到、也没有学习位置：不知道是不是学过的人。主按钮先去复习页（那里重取），不直接学新词
  const historyUnknown = !returning && dueFailed && overviewFailed;

  /** 回到学到一半的那个词、那一步。学习位置就停在它上面时不用再写一遍 */
  const continueWord = (word: UnfinishedWord) => {
    if (!atPosition(session, word)) updateSession(resumePosition(word));
    router.replace(moduleRouteMap[word.module] as any);
  };

  // 主按钮（同网页版）：有到期复习先复习，没有就学新词。新访客先把所选等级存上
  // Start 进行中等级分段锁住（saving）：新访客那次保存用的就是这时显示的等级，不会和等待期间新选的并发
  const handleStart = async () => {
    if (!userId) return;
    const owner = userId;
    const here = stayingHere();
    setSaving(true);
    setError(false);
    acknowledgeLevelFailure(owner);
    try {
      // 等级没存上：提示由 levelStore 管（重取统计读到其实存上了会清掉），这里不另记一份
      if (!(await levelSaved(owner))) return;
      if (!here()) return;
      const now = latest.current;
      // 等级在选择时就存了（上面等它存完）。没选过的新访客不用存：服务器没存过等级时按 4 算，和默认显示的一样
      // 学过的人：到期列表没取到（或还在取）时先去复习页，那里会重新取；不能按「没有到期」直接去学新词，
      // 那会跳过到期的复习（同网页）。新用户只在确实有到期时才去；到期列表和统计都没取到的，不知道是不是新用户，也先去复习页
      const dueFromAnotherDay = dueDayRef.current !== null && dueDayRef.current !== todayReviewKey();
      // 统计没取到（不知道是不是学过的人），到期列表也说不准（没取到、正在重取、或是别的日子取的）：先去复习页
      const unsure = !now.returning && now.overviewFailed && (now.dueFailed || now.dueStale || dueFromAnotherDay);
      // 到期列表正在重取的（显示的是上次的）、别的日子取的也先去复习页。确知的新用户不这样：上次取到的没学过、没到期，
      // 去复习页只会看到「复习完了」
      // 学到一半的词（没有别的到期）直接接着学：重取的这一会儿不把人岔到复习页去
      const reviewFirst = now.partway ? now.hasDue
        : now.returning ? now.hasDue || now.dueFailed || now.due === null || now.dueStale || dueFromAnotherDay
          : now.hasDue || unsure;
      // next=1：复习页取到列表后直接开始第一个，不用再点一次
      if (reviewFirst) router.replace(now.hasDue ? { pathname: '/today-review', params: { next: '1' } } : '/today-review');
      else if (now.partway) continueWord(now.partway);
      else router.replace('/word-learning-entrance');
    } catch {
      if (here()) setError(true);
    } finally {
      // 收起转圈只看页面还在、身份没变（又点了进度行也要收起：进度行没跳成时不能一直转）
      if (mountedRef.current && userIdRef.current === owner) setSaving(false);
    }
  };

  const example = levelInfo.example;
  const showLast = returning && shownWord !== null;
  const levelProgress = overview?.overallProgress?.levels?.[String(level)];
  const levelWords = levelProgress?.words ?? levelInfo.words;
  const levelStudied = levelProgress?.studied ?? 0;

  // 这一级的词都学过了：不再说「该学个新词了」
  const levelDone = levelKnown && levelProgress !== undefined && levelWords > 0 && levelStudied >= levelWords;

  const levelFailed = error || levelState.failed;
  // 词卡连点的第二下会落到下一页的按钮上：也要记（同主次按钮）
  const guard = useCarriedTapGuard();
  // 分段控件（同 iOS UISegmentedControl）：灰色底槽里白色滑块表示选中，不用颜色
  const autoPlay = useSyncExternalStore(subscribeAutoPlay, autoPlaySetting, autoPlaySetting);
  const levelSection = (
    <View style={styles.section}>
      {/* 学过的人：这一组也放自动发音的开关（同网页） */}
      <SectionHeader title={returning ? 'Settings' : 'Your level'} icon={returning ? 'settings' : 'level'} />
      <View style={styles.segments} accessibilityRole="radiogroup">
        {LEVELS.map(({ level: l, words }) => {
          const active = levelKnown && level === l;
          return (
            <Pressable
              key={l}
              style={[styles.segment, active && styles.segmentActive]}
              disabled={saving}
              onPress={() => {
                hapticSelection();
                pickLevel(l);
              }}
              accessibilityRole="radio"
              accessibilityState={{ selected: active, disabled: saving }}
              accessibilityLabel={`HSK ${l}, ${words} words`}
            >
              <Text style={[styles.segmentTitle, !active && styles.segmentTitleIdle]}>HSK {l}</Text>
              <Text style={styles.segmentWords}>{words} words</Text>
            </Pressable>
          );
        })}
      </View>
      {/* 新版 HSK（3.0）已经开考，词表不同：备考的人要知道这里是哪一版 */}
      <Text style={styles.levelNote} {...tidyText}>New words at each level, from the HSK{'\u00a0'}2.0 list</Text>
      {returning && <FormSwitch label="Play words automatically" value={autoPlay} onValueChange={setAutoPlay} />}
    </View>
  );
  // 学过的人：今天要复习几个、本级学了多少，点进去是复习页和看板
  const later = laterToday(nextReviewAt);
  const reviewDetail = dueFailed ? 'Not loaded'
    : due === null ? undefined
      : due > 0 ? `${due} due`
        // 没有到期的：今天晚些才到期的写几点；今天真复习过才说 All done
        : later ? `Next at ${later}` : reviewed.length > 0 ? 'All done' : 'None due';
  const progressDetail = levelKnown && overview && levelWords > 0 ? `${levelStudied} of ${levelWords}` : undefined;
  const todaySection = (
    <View style={styles.section}>
      <SectionHeader title="Today" icon="today" />
      <ListCard>
        <ListRow icon="review" label="Today’s review" detail={reviewDetail} onPress={() => router.replace('/today-review')} />
        <ListRow
          icon="progress"
          label="Progress"
          detail={progressDetail}
          accessibilityLabel={progressDetail ? `Progress: ${levelStudied} of ${levelWords} HSK ${level} words studied` : undefined}
          onPress={async () => {
            // 看板读服务器上的等级：刚切换的要先存上；等的时候去了别处、换了号就不再跳
            if (!userId) return;
            const here = stayingHere();
            if ((await levelSaved(userId)) && here()) router.replace('/learning-dashboard');
          }}
          divider
        />
      </ListCard>
    </View>
  );
  const meaning = showLast ? lastWord && definitionPlain(lastWord.definition) : example.meaning;
  const wordCard = (
    <>
      <WordTile word={showLast ? shownWord?.word ?? '' : example.chars} />
      <View style={styles.wordInfo}>
        {/* 拼音和释义还没取到时先空着，不闪一下别的话 */}
        {showLast && lastWord && !lastWord.pinyin && !meaning ? (
          <Text style={styles.wordMeaning}>You studied this word last time.</Text>
        ) : (
          <>
            <Text style={styles.wordPinyin}>{showLast ? lastWord?.pinyin : example.pinyin}</Text>
            <Text style={styles.wordMeaning} numberOfLines={bigText ? undefined : 2} {...tidyText}>{meaning}</Text>
          </>
        )}
      </View>
    </>
  );

  return (
    <Screen>
      {/* 右上角账号入口（单色，同 iOS 导航栏）；隐私政策放在账号页和登录页，不抢首页视觉 */}
      <View style={styles.toolbar}>
        {/* 身份还没读出来（启动的头几十毫秒）时不显示：按访客显示 Sign in，已登录的人点了会进登录页 */}
        {!userId ? null : isGuest ? (
          <NavButton label="Sign in" onPress={() => router.replace('/login')} />
        ) : (
          <NavButton label="Account" onPress={() => router.replace('/account')} />
        )}
      </View>

      <ScrollArea contentContainerStyle={[styles.content, compact && styles.contentCompact]}>
        {/* 本机的学习位置读出来才知道是不是学过的人（同网页）：先按新访客画，等级会从上面跳到最下面 */}
        {hydrated && (
          <>
            <View style={styles.hero}>
              <Text style={[styles.title, compact && styles.titleCompact]} accessibilityRole="header">
                {returning ? 'Welcome back' : `Learn HSK\u00a0${level} words`}
              </Text>
              <Text style={styles.subtitle} {...tidyText}>
                {!returning
                  ? `${levelInfo.words} words, a few minutes a day. Each one comes back before you forget it.`
                  : dueFailed
                    ? 'Couldn’t load your reviews. Check your connection.'
                    : due === null
                      ? 'Checking what’s due…'
                      : hasDue
                        ? partway && !partwayDue ? `Reviews first, then back to ${partway.word}.` : 'Reviews first, then a new word.'
                        : partway ? `You’re partway through ${partway.word}.`
                          : levelDone ? `You’ve studied every HSK\u00a0${level} word.` : 'Time for a new word.'}
              </Text>
              {/* 单独一个按钮：嵌在句子里的可点文字，安卓读屏器选不中，也只有一行字高 */}
              {returning && dueFailed && (
                <Pressable
                  onPress={() => setReloadKey(k => k + 1)}
                  hitSlop={{ top: 4, bottom: 4, left: 16, right: 16 }}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.retryRow, pressed && styles.retryPressed]}
                >
                  <Text style={styles.retry}>Try again</Text>
                </Pressable>
              )}
            </View>

            {/* 第一次来的人先选等级，下面的示例词跟着变：放在最后的话，小屏上被底栏挡住，不知道能选 */}
            {!returning && levelSection}

            {returning && todaySection}

            {/* 学过的人：上次学的词；新访客：所选等级里的一个示例词，先看看要学的是什么样子。
                学过、但还不知道是哪一级：不拿默认的四级冒充 */}
            {(showLast || levelKnown) && (
              <View style={styles.section}>
                <SectionHeader title={showLast ? (partway ? 'Where you left off' : 'Last studied') : `A word from HSK ${level}`} icon="learn" />
                {showLast && partway ? (
                  // 没学完的词：点卡片也能接着学（有到期复习时主按钮是复习，从这里回到这个词）
                  <Pressable
                    style={({ pressed }) => [styles.wordCard, pressed && styles.wordCardPressed]}
                    onPress={guard(() => continueWord(partway))}
                    accessibilityRole="button"
                    accessibilityLabel={`Continue ${partway.word}`}
                  >
                    {wordCard}
                    <Icon name="forward" size={16} color={ios.tertiaryLabel} />
                  </Pressable>
                ) : (
                  <View style={styles.wordCard}>{wordCard}</View>
                )}
              </View>
            )}

            {!returning && (
              // 新访客：每个词按这五步学（同学习页顶部的步骤条）
              <View style={styles.section}>
                <SectionHeader title="How you learn a word" icon="steps" />
                <View style={styles.steps} accessible accessibilityLabel={`Five steps: ${STEPS.join(', ')}`}>
                  {STEPS.map((s, i) => (
                    <View key={s} style={styles.step}>
                      <View style={[styles.stepBadge, { width: badge, height: badge, borderRadius: badge / 2 }]}>
                        <Text style={styles.stepNumber} maxFontSizeMultiplier={MAX_SCALE.badge}>{i + 1}</Text>
                      </View>
                      {/* 360 宽以下的手机五个名字放不下，第一个用短的 */}
                      <Text style={styles.stepLabel} numberOfLines={1} maxFontSizeMultiplier={stepScale}>
                        {i === 0 && width < 360 ? 'Chars' : s}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {returning && levelSection}

            <Pressable
              onPress={() => setShowHow(true)}
              hitSlop={8}
              accessibilityRole="button"
              style={({ pressed }) => [styles.how, pressed && styles.retryPressed]}
            >
              <Text style={styles.howText}>How it works</Text>
            </Pressable>
          </>
        )}
      </ScrollArea>

      {hydrated && (
        <View style={styles.footer}>
          {/* 等级没存上时点开始会停在首页：原因写在按钮上面，不用往下滚才看得到 */}
          {levelFailed && <NoticeLine>{LEVEL_NOT_SAVED}</NoticeLine>}
          <PrimaryButton
            // key：说明弹层收起时算新出现的，连点「Got it」的第二下不会接着点中它（弹层盖着的时候它就在同一处）
            key={showHow ? 'covered' : 'open'}
            title={
              historyUnknown
                ? 'Start'
                : !returning
                ? 'Start my first word'
                : hasDue
                  ? `Review ${due} ${due === 1 ? 'word' : 'words'}`
                  // 到期的没取到时也一样：有学到一半的词就直接接着学，写的和去的是同一个地方
                  : partway
                    ? `Continue ${partway.word}`
                    : dueFailed ? 'Go to today’s review' : 'Learn a new word'
            }
            onPress={handleStart}
            // 等本地与服务端状态恢复完毕再放开主按钮；复习接口失败（dueFailed）时放开按钮避免卡死。
            // 等的时候转圈，不是灰的：灰的看着像不能用
            loading={saving || !restored || (returning ? dueIds === null && !dueFailed : !historyKnown)}
          />
        </View>
      )}
      <HowItWorks open={showHow} onClose={() => setShowHow(false)} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  toolbar: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: spacing.md, minHeight: 44 },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.lg, gap: spacing['2xl'] },
  // iPhone SE：分组之间的间距收一档，一屏放得下
  contentCompact: { paddingTop: 0, gap: spacing.lg },
  hero: { gap: spacing.sm },
  // iOS 大标题（Large Title）
  title: { ...textStyle.largeTitle, color: ios.label, lineHeight: 41 },
  titleCompact: { fontSize: 28, lineHeight: 34 },
  subtitle: { ...textStyle.body, color: ios.secondaryLabel },
  section: { gap: spacing.sm },
  wordCard: {
    backgroundColor: ios.surface,
    borderRadius: 16,
    padding: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
  },
  wordCardPressed: { backgroundColor: ios.fill },
  wordInfo: { flex: 1, gap: 2 },
  wordPinyin: { fontSize: 20, fontWeight: '500', color: pinyinColor },
  wordMeaning: { ...textStyle.subheadline, color: ios.secondaryLabel },
  steps: {
    backgroundColor: ios.surface,
    borderRadius: 16,
    flexDirection: 'row',
    // 按字长分宽度：五等分时 Characters、Sentences 和两边挤在一起
    justifyContent: 'space-between',
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.md,
  },
  step: { alignItems: 'center', gap: spacing.xs },
  stepBadge: { backgroundColor: ios.fill, alignItems: 'center', justifyContent: 'center' },
  stepNumber: { fontSize: 14, fontWeight: '600', color: ios.secondaryLabel, fontVariant: ['tabular-nums'] },
  stepLabel: { fontSize: 14, fontWeight: '500', color: ios.label },
  levelNote: { ...textStyle.subheadline, color: ios.secondaryLabel, paddingHorizontal: spacing.lg },
  segments: { flexDirection: 'row', backgroundColor: ios.fill, borderRadius: 12, padding: 3, gap: 3 },
  segment: { flex: 1, minHeight: 52, borderRadius: 9, alignItems: 'center', justifyContent: 'center', gap: 1 },
  segmentActive: {
    backgroundColor: ios.surface,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  segmentTitle: { fontSize: 16, fontWeight: '700', color: ios.label },
  segmentTitleIdle: { fontWeight: '600' },
  segmentWords: { fontSize: 14, fontWeight: '500', color: ios.secondaryLabel },
  retryRow: { alignSelf: 'flex-start', minHeight: 36, justifyContent: 'center' },
  retryPressed: { opacity: 0.6 },
  retry: { ...textStyle.body, fontWeight: '600', color: ios.tint },
  how: { alignSelf: 'center', minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing.md },
  howText: { ...textStyle.subheadline, fontWeight: '600', color: ios.tint },
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm, gap: spacing.md },
});
