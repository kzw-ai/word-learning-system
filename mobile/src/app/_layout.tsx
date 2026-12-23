import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { setAudioModeAsync } from 'expo-audio';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { LearningProvider } from '@/context/LearningContext';
import { LearningSessionProvider, UserActivityView } from '@/context/LearningSessionContext';
import { FollowServerMove } from '@/hooks/useLearningNavigation';
import ExpiredSignInAlert, { ExpiredPromptGate } from '@/components/ExpiredSignInAlert';
import SignInNotice from '@/components/SignInNotice';
import AnswerOutboxFlusher from '@/components/AnswerOutboxFlusher';
import { HANZI_FONT } from '@/theme';

// 楷体加载完再收起启动画面，免得汉字先用黑体显示、再跳成楷体
SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({ [HANZI_FONT]: require('../../assets/fonts/WordKai-Regular.ttf') });

  // 音频会话（全局设置一次）：iOS 静音键打开时也要出声；用户在听音乐时，发音只把音乐压低，不打断（方案第 3 节 duckOthers）
  useEffect(() => {
    setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'duckOthers' }).catch(() => {});
  }, []);

  useEffect(() => {
    if (fontsLoaded || fontError) SplashScreen.hideAsync().catch(() => {});
  }, [fontsLoaded, fontError]);

  // 字体加载失败也照常进入，汉字退回系统字体
  if (!fontsLoaded && !fontError) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <LearningProvider>
        <LearningSessionProvider>
          <StatusBar style="dark" />
          {/* 学习流程是线性的，用 Stack 导航；各页自带顶栏，隐藏原生 header。
              学习页禁用 iOS 边缘右滑返回手势：手写横笔会被系统误判成返回手势，把练习页滑走 */}
          <UserActivityView>
            <ExpiredPromptGate>
              <Stack screenOptions={{ headerShown: false, gestureEnabled: false }}>
                {/* 隐私政策是从登录页、账号页推进来的，没有手写：能右滑返回 */}
                <Stack.Screen name="privacy" options={{ gestureEnabled: true }} />
              </Stack>
            </ExpiredPromptGate>
            <FollowServerMove />
            <SignInNotice />
            <ExpiredSignInAlert />
            <AnswerOutboxFlusher />
          </UserActivityView>
        </LearningSessionProvider>
      </LearningProvider>
    </GestureHandlerRootView>
  );
}
