import { router, useFocusEffect } from 'expo-router';
import { Image } from 'expo-image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Calendar from '@/components/Calendar';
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
import { fetchWord } from '@/lib/apiClient';
import { acknowledgeLevelFailure, levelSaved, type Level } from '@/lib/levelStore';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import { LEVEL_NOT_SAVED, LEVEL_OPTIONS, useHskLevel } from '@/hooks/useHskLevel';
import { moduleRouteMap } from '@/hooks/useLearningNavigation';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';
import { authenticatedFetch } from '@/lib/authClient';
import { briefMeaning, definitionPlain } from '@/lib/definition';
import { atPosition, atStudyStep, partwayWord, resumePosition, type UnfinishedWord } from '@/lib/resume';
import { formatReviewTime, laterToday } from '@/lib/reviewTime';
import { calendarDates, weekLabel, type StudyCalendar } from '@/lib/studyCalendar';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { ios, MAX_SCALE, radius, textStyle, tidyText, useScreenClass } from '@/theme';

// 首页分两版（同网页）：第一次来的人看到一个示例词和每个词的五步学法，选好等级就开始；
// 学过的人看到今天该做什么、这一周的日历、上次学的词和本级学了多少，一个按钮开始。换等级、账号在设置页

/** 给新访客看的示例词（学习页上的真实内容） */
const EXAMPLES: Record<Level, { word: string; pinyin: string; meaning: string }> = {
  3: { word: '礼物', pinyin: 'lǐwù', meaning: 'gift; present' },
  4: { word: '师傅', pinyin: 'shīfu', meaning: 'master; qualified worker' },
};

/** 每个词的学习步骤，名称同学习页（grow：长的名字格子宽一点） */
const STEPS = [
  { label: 'Characters', grow: 1.25 },
  { label: 'Word', grow: 1 },
  { label: 'Phrases', grow: 1 },
  { label: 'Sentences', grow: 1.25 },
  { label: 'Practice', grow: 1 },
];

function Home() {
  const { userId } = useLearningContext();
  const { hydrated, restored, session, updateSession } = useLearningSession();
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
  const [dueIds, setDueIds] = useState<number[] | null>(null);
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
  const { level, levelKnown: levelLoaded, levelState, pickLevel, overview, overviewFailed } = useHskLevel(userId, `${refreshKey}-${reloadKey}`);
  overviewFailedRef.current = overviewFailed;
  // 到期列表上次是按第几次等级保存取的：只因为换了等级重取时，到期的词不变（只是学到一半的词按新等级算），
  // 点主按钮不用先去复习页
  const dueLevelRef = useRef(levelState.version);
  const [showHow, setShowHow] = useState(false);

  // 切换账号 / 退回访客时立刻清掉上一个用户的首页缓存
  useEffect(() => {
    // 上一个身份的 Start 还在等也一并作废（它等完核对身份就不跳了，转圈要在这里收起）。等级按身份分开存，不用清
    setSaving(false);
    setLastWord(null);
    setDueIds(null);
    setDueFailed(false);
    setDueStale(false);
    setNextReviewAt(null);
    setCalendar(null);
    setCurrentWord(null);
    setUnfinished(null);
    dueDayRef.current = null;
    dueRefreshFailedRef.current = false;
    setError(false);
  }, [userId]);

  // 学过的人（同网页）：有学习位置，或有到期复习，或服务器上学过词。只看学习位置的话，新设备上（服务器没有位置、
  // 或位置 3 秒内没回来）老用户会被当成新用户，主按钮直接去学新词，到期复习被跳过
  const returning =
    Boolean(session.wordId) || (dueIds?.length ?? 0) > 0 || (overview?.overallProgress?.studiedWords ?? 0) > 0;
  // 学过的人在统计取回来以前（或取不到时）还不知道是哪一级：两个都不选中，不先显示成四级再跳到三级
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
            setCalendar(result.calendar ?? null);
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

  // 学过的人显示上次学的词；第一次来的（或只知道有到期、不知道上次学到哪的）显示所选等级里的一个示例词
  const showLast = returning && shownWord !== null;
  const progress = overview?.overallProgress?.levels?.[String(level)];
  // 这一级的词都学过了：不再说「该学个新词了」
  const levelDone = levelKnown && progress !== undefined && progress.words > 0 && progress.studied >= progress.words;
  const otherLevel: Level = level === 3 ? 4 : 3;
  const other = overview?.overallProgress?.levels?.[String(otherLevel)];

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

  const title = !returning ? `Learn HSK\u00a0${level} words`
    : hasDue ? `${due} ${due === 1 ? 'word' : 'words'} to review`
      : partway ? 'Pick up where you left off'
        : dueFailed || due === null ? 'Welcome back'
          : levelDone ? `You’ve studied every HSK\u00a0${level} word`
            : 'Ready for a new word?';
  const sub = !returning ? 'A few minutes a day. Each word comes back just before you forget it.'
    : dueFailed ? 'Couldn’t load your reviews. Check your connection.'
      : due === null ? 'Checking what’s due…'
        : hasDue ? (partway && !partwayDue ? `Reviews first, then back to ${partway.word}.`
          : levelDone ? `You’ve studied every HSK\u00a0${level} word. Reviews keep them fresh.` : 'Reviews first, then a new word.')
          : !partway && levelDone && other && other.studied < other.words
            ? `${reviewsNow} ${nextLine} For more new words, switch to HSK\u00a0${otherLevel} in Settings.`
            // 一行放不下：第二句整句换行，不从句子中间断开
            : [reviewsNow, nextLine].filter(Boolean).join('\n');

  // 一格最大多少：高屏 118，一般的手机 88，矮屏（iPhone SE）72，下面的进度、五步学法才露得出来
  const tile = roomy ? 118 : short ? 72 : 88;
  const face = showLast
    ? { word: shownWord?.word ?? '', pinyin: lastWord?.pinyin, meaning: lastWord && (briefMeaning(definitionPlain(lastWord.definition)) || 'You studied this word last time.') }
    : EXAMPLES[level];
  const faceStyle = [styles.face, short && styles.faceShort];
  /** 深蓝画板的内容：田字格里的词、拼音、释义，字是白的。caption 说明这是哪个词 */
  const wordFace = (caption: string | null, chevron = false) => (
    <>
      {caption && (
        <View style={styles.captionRow}>
          <Text style={styles.caption}>{caption}</Text>
          {chevron && <Icon name="forward" size={15} color={ios.surface} />}
        </View>
      )}
      <View style={[styles.faceBody, caption !== null && styles.faceBodyBelow]}>
        <WordTiles word={face.word} max={tile} />
        {/* 拼音和释义还没取到时占着这两行，取到了大字不跳 */}
        <Text style={[styles.facePinyin, roomy && styles.facePinyinRoomy, short && styles.facePinyinShort]}>{face.pinyin || '\u00a0'}</Text>
        <Text style={styles.faceMeaning} numberOfLines={3} {...tidyText}>{face.meaning || '\u00a0'}</Text>
      </View>
    </>
  );
  const gap = short ? 10 : 20;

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
            right={<NavButton label="How it works" onPress={() => setShowHow(true)} />}
          />
        }
        style={short && styles.short}
        footer={hydrated && (
          <>
            {/* 等级没存上时点开始会停在首页：原因写在按钮上面，不用往下滚才看得到 */}
            {levelFailed && <NoticeLine style={styles.notice}>{LEVEL_NOT_SAVED}</NoticeLine>}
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
          </>
        )}
      >
        {/* 本机的学习位置读出来才知道是不是学过的人（同网页）：先按新访客画，会闪一下 */}
        {hydrated && (
          <>
            {/* 到期的还没回来、又不知道学到哪：过一会儿才显示，网快的时候标题不闪一下 */}
            <Late active={returning && due === null && !dueFailed && !partway}>
              <PageTitle sub={sub}>{title}</PageTitle>
            </Late>
            {/* 单独一个按钮：嵌在句子里的可点文字，安卓读屏器选不中，也只有一行字高 */}
            {returning && dueFailed && (
              <Pressable
                onPress={() => setReloadKey(k => k + 1)}
                hitSlop={{ left: 16, right: 16 }}
                accessibilityRole="button"
                style={({ pressed }) => [styles.retry, pressed && styles.dim]}
              >
                <Text style={styles.retryText}>Try again</Text>
              </Pressable>
            )}

            {returning ? (
              <View style={{ marginTop: gap }}>
                <Calendar today={today} studied={days.studied} next={days.next} label={weekLabel(days, today)} />
              </View>
            ) : (
              // 第一次来的人先选等级，下面的示例词跟着变
              <View style={{ marginTop: gap }}>
                <Segmented label="Your level" options={LEVEL_OPTIONS} value={level} disabled={saving} onChange={next => { setError(false); pickLevel(next); }} />
              </View>
            )}

            {showLast && partway ? (
              // 没学完的词：整块能点，接着学（有到期复习时主按钮是复习，从这里回到这个词）。
              // 没有到期的时候标题已经说了「接着上次的学」，不再写一遍
              <Pressable
                style={({ pressed }) => [faceStyle, { marginTop: gap }, pressed && styles.facePressed]}
                onPress={guard(() => continueWord(partway))}
                accessibilityRole="button"
                accessibilityLabel={`Continue ${partway.word}`}
              >
                {wordFace(hasDue ? 'Where you left off' : null, true)}
              </Pressable>
            ) : showLast ? (
              // 到期的还没回来时还不知道是不是学到一半的：先不写
              <Panel tone="brand" style={[faceStyle, { marginTop: gap }]}>{wordFace(due === null && !dueFailed ? null : 'Last studied')}</Panel>
            ) : levelKnown ? (
              <Panel tone="brand" style={[faceStyle, { marginTop: gap }]}>{wordFace('A word from the HSK\u00a02.0 list')}</Panel>
            ) : overviewFailed ? (
              // 学过、但还不知道是哪一级：不拿默认的四级冒充
              <View style={{ marginTop: gap }}><LoadError title="Couldn’t load your progress" onRetry={() => setReloadKey(k => k + 1)} /></View>
            ) : null}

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
            ) : !overviewFailed && <View style={[styles.progress, short && styles.progressShort, styles.progressBlank]} />) : (
              // 每个词按这五步学（同学习页顶部的步骤条）
              <View style={{ marginTop: short ? 10 : 20 }} accessible accessibilityLabel={`Five short steps for each word: ${STEPS.map(step => step.label).join(', ')}`}>
                <Text style={styles.stepsTitle}>Five short steps for each word</Text>
                <View style={[styles.steps, short && styles.stepsShort]}>
                  {STEPS.map(({ label, grow }, i) => (
                    <View key={label} style={{ flexGrow: grow, flexBasis: 0 }}>
                      <View style={styles.stepBar} />
                      {/* 五个名字同一个大小，放大的上限按屏宽取刚好放得下的；窄屏上第一个用短的 */}
                      <Text style={styles.stepName} numberOfLines={1} maxFontSizeMultiplier={width >= 430 ? 1.15 : 1.05}>{i === 0 && narrow ? 'Chars' : label}</Text>
                    </View>
                  ))}
                </View>
              </View>
            )}
          </>
        )}
      </Screen>
      <HowItWorks open={showHow} onClose={() => setShowHow(false)} />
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
  dim: { opacity: 0.6 },
  retry: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  retryText: { ...textStyle.body, fontWeight: '600', color: ios.tint },
  // 高屏上长到 300；放不下时不压扁里面的字，整页滚动
  face: { flexGrow: 1, flexShrink: 0, maxHeight: 300, paddingHorizontal: 20, paddingVertical: 16, borderRadius: radius.panel, backgroundColor: ios.tint },
  faceShort: { paddingVertical: 10 },
  facePressed: { backgroundColor: ios.tintPressed, transform: [{ scale: 0.985 }] },
  captionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  caption: { ...textStyle.note, fontWeight: '600', color: ios.surface },
  faceBody: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  faceBodyBelow: { paddingTop: 8 },
  facePinyin: { fontSize: 24, lineHeight: 30, fontWeight: '600', color: ios.surface, textAlign: 'center', marginTop: 8 },
  facePinyinRoomy: { marginTop: 14 },
  facePinyinShort: { marginTop: 5, lineHeight: 28 },
  faceMeaning: { ...textStyle.body, lineHeight: 23, color: ios.surface, textAlign: 'center', marginTop: 2 },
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
});
