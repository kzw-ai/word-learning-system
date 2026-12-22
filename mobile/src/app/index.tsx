import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Icon, { type IconName } from '@/components/Icon';
import { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import SectionHeader from '@/components/SectionHeader';
import { fetchWord } from '@/lib/apiClient';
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
import { announce } from '@/lib/announce';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';
import { authenticatedFetch } from '@/lib/authClient';
import { definitionLine } from '@/lib/definition';
import type { DashboardData } from '@/lib/types';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { hanzi, ios, pinyinColor, spacing, textStyle } from '@/theme';
import { hapticSelection } from '@/lib/haptics';

const LEVELS: { level: Level; words: number; example: { chars: string; pinyin: string; meaning: string } }[] = [
  { level: 3, words: 300, example: { chars: '礼物', pinyin: 'lǐwù', meaning: 'gift; present' } },
  { level: 4, words: 600, example: { chars: '师傅', pinyin: 'shīfu', meaning: 'master; qualified worker' } },
];

const LEVEL_NOT_SAVED = 'Couldn’t save your level. Check your connection and try again.';

/** 每个词的学习步骤，名称同学习页顶部的步骤条 */
const STEPS = ['Chars', 'Word', 'Phrases', 'Sentences', 'Practice'];

export default function HomeScreen() {
  const { userId } = useLearningContext();
  const { hydrated, restored, session } = useLearningSession();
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
  const lastWord = lastWordData && lastWordData.wordId === session.wordId ? lastWordData : null;
  const [overview, setOverview] = useState<DashboardData | null>(null);
  const [dueIds, setDueIds] = useState<number[] | null>(null);
  const [dueFailed, setDueFailed] = useState(false);
  // 到期列表正在重取（回前台、回到首页）：显示的还是上次的。学过的人这时点主按钮先去复习页（那里重新取），
  // 不按上次的「没有到期」去学新词（第二天回来，上次取的是昨天的）
  const [dueStale, setDueStale] = useState(false);
  // 到期列表是哪天取到的：一直停在前台过了午夜（没有回前台的重取），点主按钮时按「不知道今天的到期」处理
  const dueDayRef = useRef<string | null>(null);
  // 上次取到期列表失败了：只在真正取到时清掉（发起重取时界面上的 dueFailed 会先清掉，重取还没回来时再切回前台也要接着试）
  const dueRefreshFailedRef = useRef(false);
  const [overviewFailed, setOverviewFailed] = useState(false);
  const compact = useWindowDimensions().height < 700;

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

  // 取上次那个词的拼音和释义；到期复习和统计（本级进度、服务端已存的 HSK 等级）对每个身份都取：
  // 是不是学过的人要靠它们判断（见 returning）
  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let alive = true;
      const lastWordId = session.wordId;
      if (lastWordId) {
        fetchWord(lastWordId)
          .then(w => alive && setLastWord({ wordId: lastWordId, pinyin: w.pinyin, definition: w.definition }))
          .catch(() => {});
      }
      setDueFailed(false);
      setDueStale(true);
      // 列表算哪天的按发请求这一刻：午夜前查、午夜后才回来的空列表是昨天的
      const requestedDay = todayReviewKey();
      authenticatedFetch(`/api/review/user/${userId}/due?limit=200`)
        .then(r => r.json())
        .then(result => {
          if (!alive) return;
          setDueStale(false);
          if (result?.success && Array.isArray(result.data)) {
            dueDayRef.current = requestedDay;
            dueRefreshFailedRef.current = false;
            setDueFailed(false);
            setDueIds((result.data as { word_id: number }[]).map(r => r.word_id));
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
    }, [userId, session.wordId, refreshKey, reloadKey])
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
  const hasDue = (due ?? 0) > 0;
  // 到期列表和统计都有了结果（取到或明确失败）才知道是不是学过的人：之前 returning 为假只是还不知道
  const historyKnown = (dueIds !== null || dueFailed) && (overview !== null || overviewFailed);
  // Start 等保存时这些可能变了（到期列表、统计晚到）：等完读最新的
  const latest = useRef({ returning, hasDue, dueFailed, dueStale, due, overview, overviewFailed });
  latest.current = { returning, hasDue, dueFailed, dueStale, due, overview, overviewFailed };
  // 到期列表和统计都没取到、也没有学习位置：不知道是不是学过的人。主按钮先去复习页（那里重取），不直接学新词
  const historyUnknown = !returning && dueFailed && overviewFailed;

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
      const reviewFirst = now.returning
        ? now.hasDue || now.dueFailed || now.due === null || now.dueStale || dueFromAnotherDay
        : now.hasDue || unsure;
      router.replace(reviewFirst ? '/today-review' : '/word-learning-entrance');
    } catch {
      if (here()) setError(true);
    } finally {
      // 收起转圈只看页面还在、身份没变（又点了进度行也要收起：进度行没跳成时不能一直转）
      if (mountedRef.current && userIdRef.current === owner) setSaving(false);
    }
  };

  const example = levelInfo.example;
  const showLast = returning && Boolean(session.word);
  const levelProgress = overview?.overallProgress?.levels?.[String(level)];
  const levelWords = levelProgress?.words ?? levelInfo.words;
  const levelStudied = levelProgress?.studied ?? 0;

  const levelFailed = error || levelState.failed;
  useEffect(() => {
    if (levelFailed) announce(LEVEL_NOT_SAVED);
  }, [levelFailed]);

  // 分段控件（同 iOS UISegmentedControl）：灰色底槽里白色滑块表示选中，不用颜色
  const levelSection = (
    <View style={styles.section}>
      <SectionHeader title="Your level" icon="level" />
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
    </View>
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

      <ScrollView style={styles.flex} contentContainerStyle={[styles.content, compact && styles.contentCompact]}>
        {/* 本机的学习位置读出来才知道是不是学过的人（同网页）：先按新访客画，等级会从上面跳到最下面 */}
        {hydrated && (
          <>
            <View style={styles.hero}>
              <Text style={styles.title} accessibilityRole="header">
                {returning ? 'Welcome back' : `Learn the ${levelInfo.words} HSK ${level} words`}
              </Text>
              <Text style={styles.subtitle}>
                {!returning
                  ? 'Five steps for each word.'
                  : dueFailed
                    ? 'Couldn’t check reviews. Check your connection.'
                    : due === null
                      ? 'Checking what’s due…'
                      : hasDue
                        ? 'Reviews first, then a new word.'
                        : 'Time for a new word.'}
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

            {/* 学过的人：上次学的词；新访客：所选等级里的一个示例词，先看看要学的是什么样子。
                学过、但还不知道是哪一级：不拿默认的四级冒充 */}
            {(showLast || levelKnown) && <View style={styles.section}>
              <SectionHeader title={showLast ? 'Last word' : `A word from HSK ${level}`} icon="learn" />
              <View style={styles.wordCard}>
                <View style={styles.tile}>
                  <Text style={styles.tileText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
                    {showLast ? session.word : example.chars}
                  </Text>
                </View>
                <View style={styles.wordInfo}>
                  {showLast ? (
                    lastWord ? (
                      <>
                        <Text style={styles.wordPinyin}>{lastWord.pinyin}</Text>
                        <Text style={styles.wordMeaning} numberOfLines={2}>
                          {definitionLine(lastWord.definition)}
                        </Text>
                      </>
                    ) : (
                      <Text style={styles.wordMeaning}>You studied this word last time.</Text>
                    )
                  ) : (
                    <>
                      <Text style={styles.wordPinyin}>{example.pinyin}</Text>
                      <Text style={styles.wordMeaning}>{example.meaning}</Text>
                    </>
                  )}
                </View>
              </View>
            </View>}

            {returning ? (
              // 学过的人：今天要复习几个、本级学了多少，点进去是复习页和看板
              <View style={styles.section}>
                <SectionHeader title="Today" icon="today" />
                <View style={styles.list}>
                  <ListRow
                    icon="review"
                    label="Today’s review"
                    detail={dueFailed ? 'Not loaded' : due === null ? undefined : hasDue ? `${due > 99 ? '99+' : due} due` : 'All done'}
                    accessibilityLabel={hasDue ? `Today’s review, ${due} due` : 'Today’s review'}
                    onPress={() => router.replace('/today-review')}
                  />
                  <ListRow
                    icon="progress"
                    label={levelKnown ? `HSK ${level} progress` : 'Your progress'}
                    detail={levelKnown && overview ? `${levelStudied} / ${levelWords}` : undefined}
                    accessibilityLabel={levelKnown && overview ? `HSK ${level} progress: ${levelStudied} of ${levelWords} words learned` : 'Your progress'}
                    onPress={async () => {
                      // 看板读服务器上的等级：刚切换的要先存上；等的时候去了别处、换了号就不再跳
                      if (!userId) return;
                      const here = stayingHere();
                      if ((await levelSaved(userId)) && here()) router.replace('/learning-dashboard');
                    }}
                    divider
                  />
                </View>
              </View>
            ) : (
              // 新访客：每个词按这五步学（同学习页顶部的步骤条）
              <View style={styles.section}>
                <SectionHeader title="How you learn a word" icon="quiz" />
                <View style={styles.steps}>
                  {STEPS.map((s, i) => (
                    <View key={s} style={styles.step}>
                      <View style={styles.stepBadge}>
                        <Text style={styles.stepNumber}>{i + 1}</Text>
                      </View>
                      <Text style={styles.stepLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>
                        {s}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {returning && levelSection}
          </>
        )}
      </ScrollView>

      {hydrated && (
        <View style={styles.footer}>
          {/* 等级没存上时点开始会停在首页：原因写在按钮上面，不用往下滚才看得到 */}
          {levelFailed && (
            <View style={styles.errorRow} accessibilityRole="alert">
              <Icon name="warning" size={17} color={ios.red} />
              <Text style={styles.error}>{LEVEL_NOT_SAVED}</Text>
            </View>
          )}
          <PrimaryButton
            title={
              historyUnknown
                ? 'Start'
                : !returning
                ? 'Start my first word'
                : hasDue
                  ? `Review ${due} ${due === 1 ? 'word' : 'words'}`
                  : dueFailed
                    ? 'Go to today’s review'
                    : 'Learn a new word'
            }
            onPress={handleStart}
            loading={saving}
            // 等本地与服务端状态恢复完毕再放开主按钮；复习接口失败（dueFailed）时放开按钮避免卡死
            disabled={
              !restored || (returning ? dueIds === null && !dueFailed : !historyKnown)
            }
          />
        </View>
      )}
    </Screen>
  );
}

/** 分组列表的一行（同看板）：灰色小图标、标签、右侧灰字和箭头 */
function ListRow({
  icon,
  label,
  detail,
  accessibilityLabel,
  onPress,
  divider,
}: {
  icon: IconName;
  label: string;
  detail?: string;
  accessibilityLabel: string;
  onPress: () => void;
  divider?: boolean;
}) {
  // 连点的第二下会落到下一页的按钮上：行也要记（同主次按钮）
  const guard = useCarriedTapGuard();
  return (
    <Pressable
      style={({ pressed }) => [styles.listRow, divider && styles.listRowDivider, pressed && styles.listRowPressed]}
      onPress={guard(onPress)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      <View style={styles.listIcon}>
        <Icon name={icon} size={15} color={ios.secondaryLabel} />
      </View>
      <Text style={styles.listLabel}>{label}</Text>
      {detail ? <Text style={styles.listDetail}>{detail}</Text> : null}
      <Icon name="forward" size={14} color={ios.tertiaryLabel} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  toolbar: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: spacing.md, minHeight: 44 },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.xl, gap: spacing['2xl'] },
  // iPhone SE：分组之间的间距收一档，一屏放得下
  contentCompact: { paddingTop: 0, gap: spacing.lg },
  hero: { gap: spacing.sm },
  // iOS 大标题（Large Title）
  title: { ...textStyle.largeTitle, color: ios.label, lineHeight: 41 },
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
  tile: {
    width: 76,
    height: 76,
    borderRadius: 16,
    backgroundColor: ios.groupedBg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  tileText: { fontSize: 34, color: ios.label, ...hanzi },
  wordInfo: { flex: 1, gap: 2 },
  wordPinyin: { fontSize: 20, fontWeight: '500', color: pinyinColor },
  wordMeaning: { ...textStyle.subheadline, color: ios.secondaryLabel },
  list: { backgroundColor: ios.surface, borderRadius: 16, overflow: 'hidden' },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 52, paddingHorizontal: spacing.lg },
  listRowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator },
  listRowPressed: { backgroundColor: ios.fill },
  listIcon: { width: 28, height: 28, borderRadius: 7, backgroundColor: ios.fill, alignItems: 'center', justifyContent: 'center' },
  listLabel: { ...textStyle.body, color: ios.label, flex: 1 },
  listDetail: { ...textStyle.body, color: ios.secondaryLabel, fontVariant: ['tabular-nums'] },
  steps: {
    backgroundColor: ios.surface,
    borderRadius: 16,
    flexDirection: 'row',
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.sm,
  },
  step: { flex: 1, alignItems: 'center', gap: spacing.xs },
  stepBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: ios.fill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNumber: { fontSize: 14, fontWeight: '600', color: ios.secondaryLabel, fontVariant: ['tabular-nums'] },
  stepLabel: { fontSize: 14, fontWeight: '500', color: ios.label },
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
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  error: { ...textStyle.subheadline, color: ios.red, flex: 1 },
  retryRow: { alignSelf: 'flex-start', minHeight: 36, justifyContent: 'center' },
  retryPressed: { opacity: 0.6 },
  retry: { ...textStyle.body, fontWeight: '600', color: ios.tint },
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm, gap: spacing.md },
});
