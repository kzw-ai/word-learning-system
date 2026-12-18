import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Icon, { type IconName } from '@/components/Icon';
import { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import SectionHeader from '@/components/SectionHeader';
import { fetchWord, saveHskLevel } from '@/lib/apiClient';
import { authenticatedFetch } from '@/lib/authClient';
import type { DashboardData } from '@/lib/types';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { hanzi, ios, pinyinColor, spacing, textStyle } from '@/theme';
import { hapticSelection } from '@/lib/haptics';

type Level = 3 | 4;

const LEVELS: { level: Level; words: number; example: { chars: string; pinyin: string; meaning: string } }[] = [
  { level: 3, words: 300, example: { chars: '礼物', pinyin: 'lǐwù', meaning: 'gift; present' } },
  { level: 4, words: 600, example: { chars: '师傅', pinyin: 'shīfu', meaning: 'master; qualified worker' } },
];

/** 每个词的学习步骤，名称同学习页顶部的步骤条 */
const STEPS = ['Chars', 'Word', 'Phrases', 'Sentences', 'Practice'];

export default function HomeScreen() {
  const { userId } = useLearningContext();
  const { hydrated, restored, session } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  const [level, setLevel] = useState<Level>(4);
  const levelTouched = useRef(false);
  // 切换等级立刻保存（同网页版）：只改本地的话，点进看板读到的还是服务器上的旧等级。等它存完再跳转
  const savingLevel = useRef<Promise<void> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  // 连同是哪个词一起记：学习位置换了词（服务器上的晚到）、新词的详情还没取到或取失败时，不能把新词配上旧词的拼音和释义
  const [lastWordData, setLastWord] = useState<{ wordId: number; pinyin: string; definition: string } | null>(null);
  const lastWord = lastWordData && lastWordData.wordId === session.wordId ? lastWordData : null;
  const [overview, setOverview] = useState<DashboardData | null>(null);
  const [dueIds, setDueIds] = useState<number[] | null>(null);
  const [dueFailed, setDueFailed] = useState(false);
  const compact = useWindowDimensions().height < 700;

  // 切换账号 / 退回访客时立刻清掉上一个用户的首页缓存
  useEffect(() => {
    levelTouched.current = false;
    setLastWord(null);
    setOverview(null);
    setDueIds(null);
    setDueFailed(false);
    setError(false);
  }, [userId]);

  const levelInfo = LEVELS.find(l => l.level === level)!;
  const returning = Boolean(session.wordId);
  const isGuest = !userId || userId.startsWith('guest_');

  // 学过的人：取上次那个词的拼音和释义、到期复习、本级进度；已登录账号即使暂无学习位置也查 dashboard 以读取服务端已存 HSK 等级。
  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let alive = true;
      if (returning) {
        const lastWordId = session.wordId;
        if (lastWordId) {
          fetchWord(lastWordId)
            .then(w => alive && setLastWord({ wordId: lastWordId, pinyin: w.pinyin, definition: w.definition }))
            .catch(() => {});
        }
        setDueFailed(false);
        authenticatedFetch(`/api/review/user/${userId}/due?limit=200`)
          .then(r => r.json())
          .then(result => {
            if (!alive) return;
            if (result?.success && Array.isArray(result.data)) {
              setDueFailed(false);
              setDueIds((result.data as { word_id: number }[]).map(r => r.word_id));
            } else {
              setDueFailed(true);
              setDueIds(null);
            }
          })
          .catch(() => {
            if (!alive) return;
            setDueFailed(true);
            setDueIds(null);
          });
      }
      if (returning || !isGuest) {
        authenticatedFetch(`/api/analytics/user/${userId}/dashboard`)
          .then(r => r.json())
          .then(result => {
            if (!alive || !result?.success) return;
            const data = result.data as DashboardData;
            setOverview(data);
            // 分段控件默认显示用户存过的等级（用户在这一页动过就不覆盖）
            const saved = data.overallProgress?.hskLevel;
            if (!levelTouched.current && (saved === 3 || saved === 4)) setLevel(saved);
          })
          .catch(() => {});
      }
      return () => {
        alive = false;
      };
    }, [returning, isGuest, userId, session.wordId])
  );

  const chooseLevel = (next: Level) => {
    if (next === level) return;
    const previous = level;
    const previousTouched = levelTouched.current;
    levelTouched.current = true;
    setLevel(next);
    setError(false);
    if (!userId) return;
    const pending = saveHskLevel(userId, next).catch(() => {
      // 没存上：退回原来的等级和 touched 状态，避免失败回滚后把默认等级误当用户主动选择
      setLevel(previous);
      levelTouched.current = previousTouched;
      setError(true);
      throw new Error('level not saved');
    });
    savingLevel.current = pending;
    pending
      .catch(() => undefined)
      .finally(() => {
        if (savingLevel.current === pending) savingLevel.current = null;
      });
  };

  /** 等切换等级的保存完成；没存上返回 false，留在首页（出错提示已经显示） */
  const levelSaved = async () => {
    if (!savingLevel.current) return true;
    try {
      await savingLevel.current;
      return true;
    } catch {
      return false;
    }
  };

  // 今天已经复习过的词不算到期，和复习页的过滤一致
  const reviewed = reviewedToday(session);
  const due = dueIds === null ? null : dueIds.filter(id => !reviewed.includes(id)).length;
  const hasDue = (due ?? 0) > 0;

  // 主按钮（同网页版）：有到期复习先复习，没有就学新词。新访客先把所选等级存上
  const handleStart = async () => {
    if (!userId) return;
    setSaving(true);
    setError(false);
    try {
      if (!(await levelSaved())) return;
      // 已登录账号手动切换等级已在 chooseLevel 中保存；这里仅给新访客保存初始等级，绝不覆盖老账号服务端等级
      if (!returning && isGuest) {
        await saveHskLevel(userId, level);
      }
      router.replace(returning && hasDue ? '/today-review' : '/word-learning-entrance');
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };

  const example = levelInfo.example;
  const showLast = returning && Boolean(session.word);
  const levelProgress = overview?.overallProgress?.levels?.[String(level)];
  const levelWords = levelProgress?.words ?? levelInfo.words;
  const levelStudied = levelProgress?.studied ?? 0;

  return (
    <Screen>
      {/* 右上角账号入口（单色，同 iOS 导航栏）；隐私政策放在账号页和登录页，不抢首页视觉 */}
      <View style={styles.toolbar}>
        {isGuest ? (
          <NavButton label="Sign in" onPress={() => router.replace('/login')} />
        ) : (
          <NavButton label="Account" onPress={() => router.replace('/account')} />
        )}
      </View>

      <ScrollView style={styles.flex} contentContainerStyle={[styles.content, compact && styles.contentCompact]}>
        <View style={styles.hero}>
          <Text style={styles.title} accessibilityRole="header">
            {returning ? 'Welcome back' : `Learn the ${levelInfo.words} HSK ${level} words`}
          </Text>
          <Text style={styles.subtitle}>
            {!returning ? 'Five steps for each word.' : hasDue ? 'Reviews first, then a new word.' : 'Time for a new word.'}
          </Text>
        </View>

        {/* 学过的人：上次学的词；新访客：所选等级里的一个示例词，先看看要学的是什么样子 */}
        <View style={styles.section}>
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
                      {lastWord.definition.replace(/\s*\|\s*/g, '; ')}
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
        </View>

        {returning ? (
          // 学过的人：今天要复习几个、本级学了多少，点进去是复习页和看板
          <View style={styles.section}>
            <SectionHeader title="Today" icon="today" />
            <View style={styles.list}>
              <ListRow
                icon="review"
                label="Today’s review"
                detail={dueFailed ? 'Tap to check' : due === null ? undefined : hasDue ? `${due > 99 ? '99+' : due} due` : 'All done'}
                accessibilityLabel={hasDue ? `Today’s review, ${due} due` : 'Today’s review'}
                onPress={() => router.replace('/today-review')}
              />
              <ListRow
                icon="progress"
                label={`HSK ${level} progress`}
                detail={overview ? `${levelStudied} / ${levelWords}` : undefined}
                accessibilityLabel={`HSK ${level} progress: ${levelStudied} of ${levelWords} words learned`}
                onPress={async () => {
                  // 看板读服务器上的等级：刚切换的要先存上
                  if (await levelSaved()) router.replace('/learning-dashboard');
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

        <View style={styles.section}>
          <SectionHeader title="Your level" icon="level" />
          {/* 分段控件（同 iOS UISegmentedControl）：灰色底槽里白色滑块表示选中，不用颜色 */}
          <View style={styles.segments} accessibilityRole="radiogroup">
            {LEVELS.map(({ level: l, words }) => {
              const active = level === l;
              return (
                <Pressable
                  key={l}
                  style={[styles.segment, active && styles.segmentActive]}
                  onPress={() => {
                    hapticSelection();
                    chooseLevel(l);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`HSK ${l}, ${words} words`}
                >
                  <Text style={[styles.segmentTitle, !active && styles.segmentTitleIdle]}>HSK {l}</Text>
                  <Text style={styles.segmentWords}>{words} words</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {error && (
          <View style={styles.errorRow} accessibilityRole="alert">
            <Icon name="warning" size={17} color={ios.red} />
            <Text style={styles.error}>Couldn’t save your level. Check your connection and try again.</Text>
          </View>
        )}
      </ScrollView>

      <View style={styles.footer}>
        <PrimaryButton
          title={
            !returning
              ? 'Start my first word'
              : hasDue
                ? `Review ${due} ${due === 1 ? 'word' : 'words'}`
                : 'Learn a new word'
          }
          onPress={handleStart}
          loading={saving}
          // 等本地与服务端状态恢复完毕再放开主按钮；复习接口失败（dueFailed）时放开按钮避免卡死
          disabled={!hydrated || !restored || (returning && dueIds === null && !dueFailed)}
        />
      </View>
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
  return (
    <Pressable
      style={({ pressed }) => [styles.listRow, divider && styles.listRowDivider, pressed && styles.listRowPressed]}
      onPress={onPress}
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
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
});
