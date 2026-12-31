// 隐私政策的正文：网站和 App 是同一份，两个仓库里这个文件一字不差（网页 src/lib/privacyPolicy.ts，App mobile/src/lib/privacyPolicy.ts），
// 改了两边一起换。应用商店填的是网站上的 /privacy。
// 写的都是代码实际做的。改了存什么、存哪里、留多久、怎么删，这里要跟着改；改了内容也要改 EFFECTIVE。
import { CONTACT_EMAIL, SITE } from './contact';

export interface ArticleSection {
  title: string;
  paragraphs: string[];
}

export const EFFECTIVE = 'December 31, 2026';

export const PRIVACY_POLICY: ArticleSection[] = [
  {
    title: 'Overview',
    paragraphs: [
      `This policy covers the Zici website (${SITE}) and the Zici app for iPhone and Android. They use the same server, so the same rules apply to both. “We” means the developer of Zici.`,
      'You can study without an account. We store what you study so that we can save your progress and plan your reviews. We don’t show ads, we don’t sell your data, and you can delete your data yourself at any time.',
    ],
  },
  {
    title: 'What we store',
    paragraphs: [
      'Guest ID: If you study without an account, your browser or the app creates a random ID. Your learning records are saved on our server under this ID.',
      'Account: If you sign up, we store your username, a salted hash of your password (not the password itself), your email address if you give one, and when you signed up and last signed in. Accounts made before late December 2026 may also have the native language that sign-up used to ask for.',
      'Learning records: The HSK level you choose, the words and steps you study, your self-check ratings, your answers, how long each answer took and how many times you changed it, your study time, your review dates, and the words we suggest and whether you follow them. These records also show when you studied, your time zone offset, and whether you used a phone or a computer.',
      'Earlier versions of Zici also recorded actions like taps and pauses during lessons. We keep those records with your other learning records and delete them when you delete your data.',
      'Handwriting: The strokes you draw are checked on your device and are not sent to us. We store the result, for example which character it was read as.',
      'Server logs: Our server records requests to keep the service running and secure: your IP address, your browser or app version, the address requested, and the time.',
    ],
  },
  {
    title: 'What we don’t collect',
    paragraphs: [
      'We don’t log individual taps, clicks, or pauses during lessons.',
      'Zici does not ask for your microphone, camera, photos, contacts, or location. It has no advertising and no third-party analytics, and it does not track you across other apps or websites.',
    ],
  },
  {
    title: 'How we use it',
    paragraphs: [
      'We use your records to save your progress, check your answers, plan your reviews, and suggest the next word. If you sign up, the records you made as a guest move into your account.',
      'We also study learning records to understand how people learn with Zici and to improve it. This includes research on vocabulary learning.',
      'We use server logs and sign-in records to keep accounts safe and to find problems.',
    ],
  },
  {
    title: 'Where it is stored and who can see it',
    paragraphs: [
      'Your records are stored on a server that we rent in the United States. Data travels over HTTPS. Only the developer can open the database. Other learners cannot see your records.',
      'A hosting company runs the server, and Cloudflare carries the traffic between you and the server. We use them only to run Zici. We don’t give your records to anyone else, unless the law requires it.',
      'If a recording can’t be played, your browser or device reads the Chinese text aloud. Some browsers and devices send that text to their own speech service.',
    ],
  },
  {
    title: 'What stays on your device',
    paragraphs: [
      'Website: We use cookies and browser storage for your guest ID, your sign-in, your place in a lesson, your settings, and answers that are waiting to be sent. We don’t use advertising cookies.',
      'App: Your sign-in is kept in the iPhone Keychain or the Android Keystore. Your guest ID, your place in a lesson, your settings, and answers that are waiting to be sent are kept in the app’s own storage. Uninstalling the app removes that storage, but a backup of your phone may include it.',
      'A sign-in ends after 7 days at most. Then you sign in again.',
    ],
  },
  {
    title: 'How long we keep it',
    paragraphs: [
      'We keep your account and learning records until you delete them. We don’t delete them because you stopped studying, uninstalled the app, or cleared your browser. If you study without an account, delete your data before you do that: afterwards we can’t tell which records were yours.',
      'Backups: We back up the database every day and keep the latest 14 copies, so deleted data is gone from them after about 14 days. We also make a copy before some updates and may keep those copies longer. We use backups only to repair Zici if something goes wrong.',
      'Server logs are separate from your learning records. They are not removed when you delete your data.',
    ],
  },
  {
    title: 'Deleting your data',
    paragraphs: [
      'Without an account: Open Settings on the website or in the app and choose Delete my learning data.',
      'With an account: On the website, open Settings and choose Delete account. In the app, open Settings, then Your account, then Delete account.',
      'This removes your records from our database right away and can’t be undone.',
      `You can find the same steps at ${SITE}/delete-account. You can also email us to delete or correct your data, or to ask for a copy of it.`,
    ],
  },
  {
    title: 'Children’s privacy',
    paragraphs: [
      'Zici is not directed to children under 13, and we do not knowingly collect personal information from children under 13.',
    ],
  },
  {
    title: 'Changes and contact',
    paragraphs: [
      `We may update this policy. The latest version is always at ${SITE}/privacy.`,
      `For questions or requests about your data, email ${CONTACT_EMAIL}.`,
    ],
  },
];
