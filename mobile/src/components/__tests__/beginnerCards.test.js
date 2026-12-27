// 一、二级的题干、结果面板、小结各写了什么（样子看截图；这里核对文字、读屏器念的、哪几块在不在）
/* global jest, test, expect, describe, beforeAll, beforeEach */
jest.mock('react-native-svg', () => ({ __esModule: true, default: 'Svg', Circle: 'Circle', ClipPath: 'ClipPath', Defs: 'Defs', G: 'G', Line: 'Line', Path: 'Path', Rect: 'Rect' }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' }, SlideInDown: { duration: () => undefined }, LinearTransition: { duration: () => undefined }, ZoomIn: { springify: () => ({ delay: () => undefined }) } }));
jest.mock('react-native-gesture-handler', () => ({ Gesture: {}, GestureDetector: ({ children }) => children }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0, top: 0 }), initialWindowMetrics: null }));
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => undefined } }));
jest.mock('@/lib/storage', () => ({ getLocal: async () => null, setLocal: async () => undefined, getLocalWithRetry: async () => null, setLocalWithRetry: async () => undefined }));
jest.mock('@/context/LearningSessionContext', () => ({ useNoteUserActivity: () => () => undefined }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/StrokeOrderAnimation', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/Screen', () => ({ __esModule: true, default: ({ children, footer }) => { const React = require('react'); return React.createElement(React.Fragment, null, footer, children); } }));
jest.mock('@/components/NavBar', () => ({ __esModule: true, default: () => null, NavIconButton: () => null }));
jest.mock('@/components/Calendar', () => ({ __esModule: true, default: () => null, weeksTo: () => 1 }));
const mockAutoPlay = { on: true };
jest.mock('@/lib/autoPlay', () => ({ autoPlayOn: () => mockAutoPlay.on }));
const mockPlayers = [];
jest.mock('@/components/AudioPlayer', () => ({ __esModule: true, default: props => { mockPlayers.push(props); return null; } }));
jest.mock('@/lib/strokeData', () => ({ loadCharacterData: async () => { throw new Error('offline'); } }));
const mockStroke = () => ({ strokes: ['M0 0', 'M1 1', 'M2 2', 'M3 3'], medians: [[[0, 0], [9, 9]], [[1, 1], [9, 9]], [[2, 2], [9, 9]], [[3, 3], [9, 9]]] });
jest.mock('@/lib/exercise/bundledStrokes', () => ({ bundledStrokes: characters => Object.fromEntries(characters.map(char => [char, mockStroke()])) }));

const React = require('react');
const { createRoot } = require('test-renderer');
const AnswerSheet = require('../exercise/AnswerSheet').default;
const MissedRows = require('../exercise/MissedRows').default;
const { missedRows } = require('../exercise/MissedRows');
const PartQuestion = require('../exercise/PartQuestion').default;
const PracticeSummary = require('../exercise/PracticeSummary').default;
const QuestionCard = require('../exercise/QuestionCard').default;
const { asPractice } = require('../../lib/exercise/kinds');
const { sentenceToSay } = require('../../lib/exercise/questions');
const quiet = require('../../lib/exercise/quiet');
const { ORDER, PART } = require('../../lib/reviewRound/__fixtures__/env');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// 测试里没有排版：量宽度的地方（RubySentence）一律当 40 宽
beforeAll(async () => {
  let node = null;
  const root = createRoot();
  await React.act(async () => root.render(React.createElement(require('react-native').View, { ref: found => { node = found ?? node; } })));
  Object.getPrototypeOf(node).getBoundingClientRect = () => ({ width: 40, height: 0, top: 0, left: 0 });
});
beforeEach(() => { mockPlayers.length = 0; mockAutoPlay.on = true; });
const show = async element => {
  const root = createRoot();
  await React.act(async () => root.render(element));
  const all = () => root.container.queryAll(() => true);
  const raw = node => (typeof node === 'string' ? node : typeof node?.text === 'string' ? node.text : (node.children ?? []).map(raw).join(''));
  const text = () => raw(root.container).replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
  return { all, text, labels: () => all().map(({ props }) => props.accessibilityLabel).filter(Boolean), again: next => React.act(async () => root.render(next)) };
};

const FILL = { id: 'f', type: 'fill_word', question: '爸爸是医生， ( mā ) 妈是老师。', options: [], correctAnswer: '妈', reading: '爸爸/bàba 是/shì 医生/yīshēng ， 妈妈/māma 是/shì 老师/lǎoshī 。', translation: 'My dad is a doctor, and my mom is a teacher.' };
const sentence = { text: '爸爸是医生，妈妈是老师。', pinyin: '', translation: FILL.translation };

describe('题干', () => {
  const card = props => <QuestionCard turn="1" question={FILL} word="妈妈" mode="write" revealed={false} sentence={sentence} beginner {...props} />;

  test('每个词标拼音，考的字两处都空着；答题前就给整句英文，提示是完整的拼音；读屏器空位念 blank', async () => {
    const page = await show(card());
    expect(page.text()).toContain('Write the missing character');
    expect(page.text()).toContain('yīshēng');
    expect(page.text()).toContain('My dad is a doctor, and my mom is a teacher.');
    expect(page.labels()).toContain('爸爸是医生， blank  blank 是老师。');
    expect(page.labels()).toContain('Its pinyin is mā');
    expect(page.all().filter(({ props }) => [props.style].flat(9).some(style => style?.borderStyle === 'dashed'))).toHaveLength(2);
  });

  test('三、四级的叠字词（常常）也是两个字一起空、一起填，读屏器也不念旁边那个字；别的词照旧只空一个', async () => {
    const plain = { ...FILL, question: '他工作很忙，常 ( ) 很晚才回家。', correctAnswer: '常', reading: undefined };
    const dashed = page => page.all().filter(({ props }) => [props.style].flat(9).some(style => style?.borderStyle === 'dashed'));
    const twins = await show(card({ question: plain, word: '常常', sentence: null, beginner: false }));
    expect(dashed(twins)).toHaveLength(2);
    expect(twins.text()).not.toContain('常');
    expect(twins.labels()).toContain('他工作很忙， blank  blank 很晚才回家。');
    await twins.again(card({ question: plain, word: '常常', sentence: null, beginner: false, revealed: true }));
    expect(twins.text()).toContain('他工作很忙，常常很晚才回家。');
    const other = await show(card({ question: { ...plain, question: '他在银 ( ) 工作。', correctAnswer: '行' }, word: '银行', sentence: null, beginner: false }));
    expect(dashed(other)).toHaveLength(1);
    expect(other.labels()).toContain('他在银 blank 工作。');
  });

  test('揭晓：两处都填上，空位和填上一样宽一样高，拼音写出来', async () => {
    const boxes = page => page.all().map(({ props }) => Object.assign({}, ...[props.style].flat(9).filter(Boolean))).filter(({ borderRadius, borderWidth }) => borderRadius === 8 && borderWidth === 2).map(({ width, height }) => [width, height]);
    const page = await show(card());
    const empty = boxes(page);
    await page.again(card({ revealed: true }));
    expect(boxes(page)).toEqual(empty);
    expect(empty).toHaveLength(2);
    expect(page.labels()).toContain('爸爸是医生，妈妈是老师。');
    expect(page.text()).toContain('māma');
  });

  test('照着描写「Trace the character」；照着再写给出答案字', async () => {
    expect((await show(card({ tracing: true }))).text()).toContain('Trace the character');
    expect((await show(card({ copying: true }))).text()).toContain('Copy this character:');
  });

  test('轻声的字：提示写的是完整的拼音，不说「starts with」；三、四级只给声母的照旧', async () => {
    const light = { ...FILL, question: '你好 ( ma ) ？', correctAnswer: '吗', reading: '你/nǐ 好/hǎo 吗/ma ？' };
    expect((await show(card({ question: light, word: '吗' }))).labels()).toContain('Its pinyin is ma');
    const { reading, ...old } = light;
    expect(reading).toBeTruthy();
    expect((await show(card({ question: old, word: '吗' }))).labels()).toContain('Its pinyin starts with ma');
  });

  test('释义题最后的补充：一、二级另起一行，三、四级连着写；读屏器念的一样', async () => {
    const question = { id: 'd', type: 'definition', question: 'please (to ask politely)', options: ['请', '找'], correctAnswer: '请' };
    const texts = page => page.all().filter(({ type }) => type === 'Text').map(node => (node.children ?? []).map(child => child.text ?? child).join('')).filter(Boolean);
    const now = await show(card({ question, sentence: null }));
    expect(texts(now)).toEqual(expect.arrayContaining(['please', '(to ask politely)']));
    const old = await show(card({ question, sentence: null, beginner: false }));
    expect(texts(old).some(text => text.replace(/\u00a0/g, ' ') === 'please (to ask politely)')).toBe(true);
    expect(now.labels()).toEqual(old.labels());
  });

  test('搭配题词块上标拼音，考的词先空着，揭晓才标；三、四级没有', async () => {
    const question = { id: 'c', type: 'collocation', question: '问 ( )', options: ['妈妈', '医生'], correctAnswer: '妈妈', reading: '问/wèn 妈妈/māma', gloss: 'ask Mom' };
    const page = await show(card({ question, sentence: null, selected: '医生' }));
    expect(page.text()).toContain('wèn');
    expect(page.text()).not.toContain('māma');
    await page.again(card({ question, sentence: null, revealed: true }));
    expect(page.text()).toContain('māma');
    const { reading, ...old } = question;
    expect(reading).toBeTruthy();
    expect((await show(card({ question: old, sentence: null }))).text()).not.toContain('wèn');
  });
});

describe('补部件', () => {
  const part = { ...PART, options: PART.options.map((option, i) => ({ ...option, meaning: ['speech', 'water', 'person', undefined][i], pinyin: i === 3 ? 'kǒu' : undefined })) };
  const card = props => (
    <PartQuestion
      turn="1" question={{ ...FILL, id: 'p', question: '我 ( méi ) 有钱。', correctAnswer: '没', part }} parts={{ data: { 没: mockStroke() }, failed: false }} word="没有" pinyin="méiyǒu" definition="not have"
      selected="" eliminated={[]} revealed={false} correct={false} onChoose={() => undefined} onUnavailable={() => undefined} onWriteInstead={() => undefined} {...props}
    />
  );
  const options = page => page.all().filter(({ props }) => props.accessibilityRole === 'radio');

  test('说清哪个字缺一块，拼音和意思直接给；选项念部件和意思（没有意思念读音）', async () => {
    const page = await show(card());
    expect(page.text()).toContain('Which part is missing?');
    expect(page.labels()).toContain('One part of the character 没 is missing in the word 没有.');
    expect(page.text()).toContain('méiyǒu');
    expect(options(page).map(({ props }) => props.accessibilityLabel)).toEqual(['讠, speech', '氵, water', '亻, person', '口, kǒu']);
    expect(page.text()).toContain('Write it instead');
  });

  test('笔画没到：不能选，说正在取；选错说它是什么意思', async () => {
    const waiting = await show(card({ parts: { data: null, failed: false } }));
    expect(options(waiting).every(({ props }) => props.accessibilityState.disabled)).toBe(true);
    expect(waiting.labels().some(label => label.startsWith('Loading the parts…'))).toBe(true);
    const wrong = await show(card({ eliminated: ['讠'] }));
    expect(wrong.text()).toContain('Not quite. Try another one.');
    expect(wrong.text()).toContain('means “speech”.');
    expect((await show(card({ eliminated: ['口'] }))).text()).toContain('sounds like kǒu.');
  });
});

describe('结果面板', () => {
  const sheet = props => <AnswerSheet question={FILL} wordLabel="妈妈" word={{ pinyin: 'māma', characters: [], collocations: [], examples: [] }} definition="mom; mother" correct={false} retried={false} streak={0} comesBack={false} action={null} {...props} />;
  const fill = { mode: 'write', strokes: [[[1, 1], [2, 2]]], text: '', hint: 'Matched 1 of 6 strokes.' };

  test('写成同音字：说写的是哪个、要写哪个，不再说笔画', async () => {
    const instead = { wrote: { char: '她', pinyin: 'tā', meaning: 'she' }, answer: { char: '他', pinyin: 'tā', meaning: 'he' } };
    const page = await show(sheet({ fill: { ...fill, instead } }));
    expect(page.text()).toContain('You wrote 她 tā “she”. This one is 他 “he”.');
    expect(page.text()).not.toContain('Matched 1');
    const particle = { wrote: { char: '吗', pinyin: 'ma', meaning: '(asks a question)' }, answer: { char: '吧', pinyin: 'ba', meaning: '(suggests)' } };
    expect((await show(sheet({ fill: { ...fill, instead: particle } }))).text()).toContain('You wrote 吗 ma (asks a question). This one is 吧 (suggests).');
    expect((await show(sheet({ fill }))).text()).toContain('Matched 1 of 6 strokes.');
  });

  test('写成形近字：三、四级要写的字只写字，多音字也只写字，不多出空格和引号', async () => {
    const said = async instead => (await show(sheet({ fill: { ...fill, instead } }))).text();
    expect(await said({ wrote: { char: '白', pinyin: 'bái', meaning: 'white' }, answer: { char: '百' } })).toContain('You wrote 白 bái “white”. This one is 百.');
    expect(await said({ wrote: { char: '行' }, answer: { char: '很' } })).toContain('You wrote 行. This one is 很.');
    // 不在连字符后面断开成「(like -」「ly)」
    expect(await said({ wrote: { char: '她', pinyin: 'tā', meaning: 'she' }, answer: { char: '地', pinyin: 'de', meaning: '(like -ly)' } })).toContain('This one is 地 (like \u2011ly).');
  });

  test('几个词性的意思都写；搭配答错时不写这个词的第一条意思（对不上）', async () => {
    const two = 'n. flower | v. to spend';
    expect((await show(sheet({ fill, definition: two }))).text()).toContain('flower; to spend');
    const phrase = { id: 'c', type: 'collocation', question: '( ) 钱', options: ['花', '有'], correctAnswer: '花', gloss: 'spend money' };
    const word = { pinyin: 'huā', characters: [], examples: [], collocations: [{ collocation: '花 钱', pinyin: '花/huā 钱/qián', translation: 'spend money' }] };
    expect((await show(sheet({ question: phrase, wordLabel: '花', word, definition: two, wrongPick: '有' }))).text()).not.toContain('flower');
    // 一个词性的照旧写
    expect((await show(sheet({ question: phrase, wordLabel: '花', word, definition: 'v. to spend', wrongPick: '有' }))).text()).toContain('花: to spend');
  });

  test('听音选错：写出选的那个怎么读', async () => {
    const question = asPractice({ id: 'l', type: 'listen', question: '', options: ['卖', '买'], correctAnswer: '卖', optionMeaning: { 买: 'to buy' }, optionPinyin: { 买: 'mǎi' } });
    const page = await show(sheet({ question, wordLabel: '卖', wrongPick: '买' }));
    expect(page.text()).toContain('买 mǎi: to buy');
    expect(page.labels()).toContain('You picked: 买 mǎi: to buy');
  });

  const order = { id: 'o', type: 'order', question: '', options: ORDER.tiles, correctAnswer: '', order: ORDER };
  test('连词成句：整句和拼音，不再写英文；排成另一种也对的说一声；答对放一遍，关了自动播放、说了听不了的不放', async () => {
    const whole = given => ({ question: asPractice(order), whole: sentenceToSay(order, given), speak: true, correct: true });
    const page = await show(sheet(whole('明天 我 去 学校。')));
    expect(page.text()).toContain('我明天去学校。');
    expect(page.text()).toContain('Your order is right too.');
    expect(page.text()).not.toContain('I’m going to school');
    expect(mockPlayers[mockPlayers.length - 1]).toMatchObject({ autoPlay: true, audioUrl: 'a.mp3', label: 'Play the sentence' });
    // 答错时读屏器念对的那一整句
    expect((await show(sheet({ ...whole('我 去 明天 学校。'), correct: false }))).labels()).toContain('Not quite. The answer is 我明天去学校.');
    expect(mockPlayers[mockPlayers.length - 1].autoPlay).toBe(false);
    mockAutoPlay.on = false;
    await show(sheet(whole('我 明天 去 学校。')));
    expect(mockPlayers[mockPlayers.length - 1].autoPlay).toBe(false);
    mockAutoPlay.on = true;
    const silent = jest.spyOn(quiet, 'isQuiet').mockReturnValue(true);
    await show(sheet(whole('我 明天 去 学校。')));
    expect(mockPlayers[mockPlayers.length - 1].autoPlay).toBe(false);
    silent.mockRestore();
  });

  test('补部件：只说缺的那块管什么，词和拼音不重复', async () => {
    const page = await show(sheet({ question: asPractice({ ...FILL, correctAnswer: '没', part: PART }), wordLabel: '没有', word: { pinyin: 'méiyǒu', characters: [], collocations: [], examples: [] }, about: PART.note, correct: true, speak: true }));
    expect(page.text()).toContain('氵 means “water”.');
    expect(page.text()).not.toContain('méiyǒu');
  });
});

describe('小结里的错题', () => {
  const word = null;
  const item = question => ({ question, word, wordLabel: '没有', definition: 'not have' });
  const LISTEN = { id: '1', type: 'listen', question: '', options: [], correctAnswer: '没有' };
  const MEANING = { id: '2', type: 'definition', question: 'not have', options: [], correctAnswer: '没有' };
  const GLYPH = { ...FILL, id: '3', part: PART };
  const order = { id: '4', type: 'order', question: '', options: [], correctAnswer: '', order: ORDER };

  test('同一个词的几道合成一行，写考过哪几样；整句的另占一行', () => {
    expect(missedRows([LISTEN, MEANING, GLYPH, { ...MEANING, id: '5' }, order].map(item), true).map(({ text, names, translation }) => [text, names, translation])).toEqual([
      ['没有', ['Listening', 'Meaning', 'Character'], 'not have'],
      ['我明天去学校。', ['Word order'], 'I’m going to school tomorrow.'],
    ]);
    expect(missedRows([item(MEANING)], true, '没有')[0].translation).toBe('');
  });

  test('考了几样写在下面，一样写在右边', async () => {
    const page = await show(<MissedRows items={[LISTEN, MEANING, order].map(item)} />);
    expect(page.text()).toContain('Listening · Meaning');
    expect(page.text()).toContain('Word order');
  });

  const summary = (missed, more = {}) => (
    <PracticeSummary
      result={{ firstTries: [true, false, false], missed, nextReviewAt: null, level: null, dueLeft: null, unsaved: false }}
      wordLabel="没有" word={null} definition="not have" reviewing={false} hiddenToday={false} exitLabel="" onExit={() => undefined} onNextWord={() => undefined} onProgress={() => undefined} onContinueReview={() => undefined} onHome={() => undefined} {...more}
    />
  );
  test('只错了连词成句：不说到时会再看到；错了别的说清几道', async () => {
    expect((await show(summary([order]))).text()).not.toContain('You’ll see');
    expect((await show(summary([order, MEANING]))).text()).toContain('You’ll see one of them again when you review it.');
    expect((await show(summary([MEANING, LISTEN]))).text()).toContain('You’ll see them again when you review it.');
    expect((await show(summary([MEANING]))).text()).toContain('You’ll see it again when you review it.');
  });

  test('「一」的标题照样是完整的一句', async () => {
    const page = await show(summary([], { wordLabel: '一' }));
    expect(page.text().replace(/\u2009/g, '')).toContain('一 is done for today');
  });
});
