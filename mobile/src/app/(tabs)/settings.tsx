import { router } from 'expo-router';
import { useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { FormSwitch } from '@/components/Form';
import HowItWorks from '@/components/HowItWorks';
import ListRow, { ListCard } from '@/components/ListRow';
import NavBar from '@/components/NavBar';
import NoticeLine from '@/components/NoticeLine';
import PageTitle from '@/components/PageTitle';
import { Section } from '@/components/Panel';
import Screen from '@/components/Screen';
import Segmented from '@/components/Segmented';
import TabPage from '@/components/TabPage';
import Text from '@/components/Text';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import { LEVEL_NOT_SAVED, levelNote, levelOptions, useHskLevel } from '@/hooks/useHskLevel';
import { autoPlaySetting, setAutoPlay, subscribeAutoPlay } from '@/lib/autoPlay';
import { isGuestId } from '@/lib/guestIdentity';
import { useLearningContext } from '@/context/LearningContext';
import { useNotStudyingPage } from '@/context/LearningSessionContext';
import { ios, textStyle, tidyText, useScreenClass } from '@/theme';

/** 设置：等级、自动发音，账号，说明。以前在首页的「Settings」一组和右上角（同网页的设置页） */
function Settings() {
  const { userId } = useLearningContext();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  // 等级没读到时点「Try again」加一：重取
  const [reloadKey, setReloadKey] = useState(0);
  const { level, levelKnown, levelState, pickLevel, overview, overviewFailed } = useHskLevel(userId, `${useForegroundRefresh()}-${reloadKey}`);
  const stats = overview?.overallProgress;
  const autoPlay = useSyncExternalStore(subscribeAutoPlay, autoPlaySetting, autoPlaySetting);
  const [showHow, setShowHow] = useState(false);
  const guest = !userId || isGuestId(userId);
  const { short } = useScreenClass();

  return (
    <>
      <Screen nav={<NavBar />} style={[styles.content, short && styles.contentShort]}>
        <PageTitle>Settings</PageTitle>

        <Section title="Learning">
          {/* 还不知道是哪一级时都不选中，下面的说明空着 */}
          <Segmented label="Your level" options={levelOptions(stats)} value={levelKnown ? level : null} onChange={pickLevel} />
          {levelState.failed ? <NoticeLine>{LEVEL_NOT_SAVED}</NoticeLine>
            : overviewFailed && !levelKnown ? <NoticeLine onRetry={() => setReloadKey(k => k + 1)}>Couldn’t load your level.</NoticeLine>
              : <Text style={[styles.note, styles.levelNote]} {...tidyText}>{levelKnown ? levelNote(level, stats, overviewFailed) : '\u00a0'}</Text>}
          <FormSwitch panel label="Play words automatically" value={autoPlay} onValueChange={setAutoPlay} />
        </Section>

        <Section title="Account">
          {/* 身份还没读出来（启动的头几十毫秒）时占着位置：按访客显示 Sign in，已登录的人点了会进登录页 */}
          <View style={!userId && styles.hidden}>
            {guest ? (
              <View style={styles.group}>
                <Text style={styles.note} {...tidyText}>{'Your progress is only on this device.\nSign up to keep it on any device.'}</Text>
                <ListCard>
                  <ListRow icon="signUp" label="Sign up" onPress={() => router.replace('/register')} />
                  <ListRow icon="signIn" label="Sign in" onPress={() => router.replace('/login')} />
                </ListCard>
              </View>
            ) : (
              <ListCard>
                <ListRow icon="person" label="Your account" onPress={() => router.replace('/account')} />
              </ListCard>
            )}
          </View>
        </Section>

        <Section title="About">
          <ListCard>
            <ListRow icon="help" label="How it works" onPress={() => setShowHow(true)} />
            <ListRow icon="privacy" label="Privacy policy" onPress={() => router.push('/privacy')} />
          </ListCard>
          <Text style={styles.note}>Zici (字词, zìcí) means “characters and words”.</Text>
        </Section>
      </Screen>
      <HowItWorks open={showHow} onClose={() => setShowHow(false)} />
    </>
  );
}

export default function SettingsTab() {
  return <TabPage name="settings"><Settings /></TabPage>;
}

const styles = StyleSheet.create({
  content: { gap: 28 },
  contentShort: { gap: 24 },
  note: { ...textStyle.note, color: ios.secondary },
  // 离下面的开关远一点：说的是上面的等级
  levelNote: { marginBottom: 10 },
  group: { gap: 10 },
  hidden: { opacity: 0 },
});
