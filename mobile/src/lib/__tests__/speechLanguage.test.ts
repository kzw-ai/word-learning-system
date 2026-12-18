import { androidSpeechOptions } from '../speechLanguage';

const v = (identifier: string, language: string) => ({ identifier, language });

describe('androidSpeechOptions', () => {
  it('passes only the language part and picks a local zh-CN voice, the same one whatever the list order', () => {
    const voices = [
      v('en-us-x-sfg-local', 'en-US'),
      v('cmn-cn-x-cce-local', 'zh-CN'),
      v('cmn-cn-x-ssa-network', 'zh-CN'),
      v('cmn-cn-x-ccc-local', 'zh-CN'),
      v('cmn-tw-x-ctc-local', 'zh-TW'),
    ];
    const expected = { language: 'zh', voice: 'cmn-cn-x-ccc-local' };
    expect(androidSpeechOptions(voices, 'zh-CN')).toEqual(expected);
    expect(androidSpeechOptions([...voices].reverse(), 'zh-CN')).toEqual(expected);
  });

  it('uses a network voice only when there is no other zh-CN voice', () => {
    expect(androidSpeechOptions([v('cmn-cn-x-ssa-network', 'zh-CN')], 'zh-CN')).toEqual({
      language: 'zh',
      voice: 'cmn-cn-x-ssa-network',
    });
  });

  it('treats cmn and underscores as Chinese', () => {
    expect(androidSpeechOptions([v('samsung-cmn', 'cmn_CN')], 'zh-CN')).toEqual({ language: 'zh', voice: 'samsung-cmn' });
  });

  it('falls back to Mandarin from Taiwan, never to Hong Kong', () => {
    expect(androidSpeechOptions([v('yue-hk-x-jar-local', 'zh-HK'), v('cmn-tw-x-ctc-local', 'zh-TW')], 'zh-CN')).toEqual({
      language: 'zh',
      voice: 'cmn-tw-x-ctc-local',
    });
    expect(androidSpeechOptions([v('yue-hk-x-jar-local', 'zh-HK')], 'zh-CN')).toEqual({ language: 'zh' });
  });

  it('refuses when the engine lists voices but none for Chinese (it would read Chinese in another language)', () => {
    expect(androidSpeechOptions([v('en-us-x-sfg-local', 'en-US'), v('fr-fr-x-frc-local', 'fr-FR')], 'zh-CN')).toBeNull();
  });

  it('passes the language part when the voice list could not be read', () => {
    expect(androidSpeechOptions([], 'zh-CN')).toEqual({ language: 'zh' });
  });
});
