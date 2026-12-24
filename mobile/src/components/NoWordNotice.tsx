import { StyleSheet, View } from 'react-native';
import Text from '@/components/Text';
import { useRouter } from 'expo-router';
import SecondaryButton from '@/components/SecondaryButton';
import { useLearningSession } from '@/context/LearningSessionContext';
import { ios, spacing, textStyle, tidyText } from '@/theme';

/**
 * 学习页、练习页没有要学的词时显示：学习位置恢复完仍然是空的（新访客、登录失效退回访客）。
 * 以前练习页会拿 1 号词顶上并写进这个身份的学习进度，四个学习页则停在报错、点「Try again」也没用
 */
export default function NoWordNotice() {
  const router = useRouter();
  const { session, updateSession } = useLearningSession();
  return (
    <View style={styles.box}>
      <Text style={styles.text} {...tidyText}>There’s no word to study here yet. Pick your next word from the home screen.</Text>
      <SecondaryButton
        title="Back to home"
        onPress={() => {
          if (session.reviewMode) updateSession({ reviewMode: null });
          router.replace('/');
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { marginTop: spacing['2xl'], gap: spacing.lg },
  text: { ...textStyle.body, color: ios.secondary, textAlign: 'center' },
});
