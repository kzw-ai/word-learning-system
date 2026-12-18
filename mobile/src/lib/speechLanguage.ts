// 安卓系统朗读的语言参数（发音按钮 AudioPlayer 用）。
//
// expo-speech 安卓用 Locale.Builder().setLanguage(language) 解析语言，只认 'zh' 这样单独的语言：'zh-CN' 会被当成
// 无效，改用手机的默认语言（英文手机就用英文引擎读中文，模拟器上实测过）。所以只传语言部分，地区靠从引擎的语音
// 列表里挑一个对得上的语音（原生先设语言、再按名字设语音）。

export interface VoiceInfo {
  identifier: string;
  language: string;
}

export interface AndroidSpeechOptions {
  language: string;
  voice?: string;
}

// 'zh_CN'、'ZH-cn'、'cmn-CN'（有的引擎用普通话的三字母代码）都按 'zh-cn' 比较
const normalize = (language: string) => language.replace(/_/g, '-').toLowerCase().replace(/^cmn(?=-|$)/, 'zh');

// 同一语言地区里优先不用联网的；列表顺序每次不一定相同，按名字排好再挑，每次都是同一个声音
const pickVoice = (voices: VoiceInfo[], language: string) => {
  const matches = voices
    .filter(v => normalize(v.language) === language)
    .sort((a, b) => a.identifier.localeCompare(b.identifier));
  return (matches.find(v => !/network/i.test(v.identifier)) ?? matches[0])?.identifier;
};

// 要的地区没有语音时，换同一种话的其他地区（普通话：台湾、新加坡；不用香港、澳门的，那边多是粤语）
const SAME_SPOKEN_LANGUAGE: Record<string, string[]> = {
  'zh-cn': ['zh-tw', 'zh-sg'],
};

/**
 * 安卓朗读的 language 和 voice。
 * 引擎给了语音列表、却一种这门语言的语音也没有时返回 null：交给它只会用别的语言读，这次不读、提示出错更好。
 * 没取到语音列表（空列表）时没法判断，照常只传语言部分，由引擎决定。
 */
export function androidSpeechOptions(voices: VoiceInfo[], language: string): AndroidSpeechOptions | null {
  const want = normalize(language);
  const base = want.split('-')[0];
  if (voices.length > 0 && !voices.some(v => normalize(v.language).split('-')[0] === base)) return null;
  let voice = pickVoice(voices, want);
  for (const other of SAME_SPOKEN_LANGUAGE[want] ?? []) {
    voice = voice ?? pickVoice(voices, other);
  }
  return { language: base, ...(voice ? { voice } : {}) };
}
