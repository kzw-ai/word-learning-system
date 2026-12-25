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
import { ICON_FONT } from '@/components/SystemIcon';
import { FONT_FILES, ios } from '@/theme';

// 界面字体、楷体加载完再收起启动画面，免得先用系统字体显示、再跳成自己的
SplashScreen.preventAutoHideAsync().catch(() => {});

const FONTS = { ...FONT_FILES, ...ICON_FONT };

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(FONTS);

  // 音频会话（全局设置一次）：iOS 静音键打开时也要出声；用户在听音乐时，发音只把音乐压低，不打断（方案第 3 节 duckOthers）
  useEffect(() => {
    setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'duckOthers' }).catch(() => {});
  }, []);

  useEffect(() => {
    if (fontsLoaded || fontError) SplashScreen.hideAsync().catch(() => {});
  }, [fontsLoaded, fontError]);

  // 字体加载失败也照常进入，退回系统字体
  if (!fontsLoaded && !fontError) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <LearningProvider>
        <LearningSessionProvider>
          <StatusBar style="dark" />
          {/* 四个主页面在 (tabs) 里，底下是系统的标签栏；学习、练习、自评、辨析、登录在它外面，盖满全屏。
              学习流程是线性的，用 Stack 导航；各页自带顶栏，隐藏原生 header。
              学习页禁用 iOS 边缘右滑返回手势：手写横笔会被系统误判成返回手势，把练习页滑走 */}
          <UserActivityView>
            <ExpiredPromptGate>
              <Stack
                screenOptions={({ route }) => ({
                  headerShown: false,
                  gestureEnabled: false,
                  contentStyle: { backgroundColor: ios.surface },
                  // still=1：从加载页直接换过去，不再滑一次（见 useWordReview）
                  animation: (route.params as { still?: string } | undefined)?.still ? 'none' : 'default',
                })}
              >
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
