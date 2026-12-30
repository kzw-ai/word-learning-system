// 不开浏览器，取页面里的事件处理函数，传入点击时的状态，检查它实际触发的跳转和小结。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const actions = (page, names, scope) => {
  const file = path.join(__dirname, '../../pages', page + '.tsx');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  const declarations = [];
  const visit = node => {
    if (ts.isVariableDeclaration(node) && names.includes(node.name.getText(source))) declarations.push('const ' + node.getText(source));
    else ts.forEachChild(node, visit);
  };
  visit(source);
  const { outputText } = ts.transpileModule(declarations.join(';\n'), { compilerOptions: { target: ts.ScriptTarget.ES2020 } });
  return new Function(...Object.keys(scope), outputText + '\nreturn {' + names.join(',') + '}')(...Object.values(scope));
};

test('断网取不到列表或跨了午夜：接着做本机那轮、单做其中一个词都能进，别的词仍要重取列表', () => {
  const open = { words: [{ wordId: 12, word: '例子' }], questionsLeft: 2 };
  const click = (openRound, wordId, loadedFor = null, day = null) => {
    const calls = [];
    const { startRound } = actions('today-review', ['reloadIfOutdated', 'startRound'], {
      openRound, loadedFor, loadedDayRef: { current: day }, userId: 'me', todayReviewKey: () => 'today',
      fetchDueReviews: () => calls.push('reload'), router: { push: async route => calls.push(route) }
    });
    startRound(wordId);
    return calls;
  };
  assert.deepEqual(click(open), ['/review']);
  assert.deepEqual(click(open, 12), ['/review?words=12']);
  assert.deepEqual(click(open, undefined, 'me', 'yesterday'), ['/review']);
  assert.deepEqual(click(open, 13, 'me', 'yesterday'), ['reload']);
  assert.deepEqual(click(null, undefined, 'other', 'today'), ['reload']);
  assert.deepEqual(click(null, 13, 'me', 'today'), ['/review?words=13']);
});

test('听音题先选错再跳过：不再考，小结保留一道错；没选就跳过不计', async () => {
  const listen = { type: 'listen', originIndex: 0 };
  const next = { type: 'definition', originIndex: 1 };
  const noop = () => {};
  for (const first of [false, undefined]) {
    const firstTryRef = { current: [first] };
    const missedListeningRef = { current: [] };
    const repeatQueueRef = { current: first === false ? [listen] : [] };
    let exerciseQuestions = [listen, next];
    let baseCount = 2;
    const { skipListening } = actions('exercise', ['skipListening'], {
      currentQuestion: listen, showFeedback: false, advancingRef: { current: false }, isRepeat: false,
      exerciseQuestions, firstTryRef, missedListeningRef, repeatQueueRef, goQuiet: noop, setSkippedAudio: noop, setResults: noop,
      setBaseCount: count => { baseCount = count; }, setExerciseQuestions: items => { exerciseQuestions = items; },
      handleContinue: assert.fail
    });
    skipListening();
    skipListening(); // 下一题还没画出来时连点
    assert.deepEqual(repeatQueueRef.current, []);
    assert.equal(exerciseQuestions[0].type, 'definition');
    firstTryRef.current[exerciseQuestions[0].originIndex] = true;
    let summary;
    const { finishWord } = actions('exercise', ['finishWord'], {
      exerciseQuestions, baseCount, firstTryRef, missedListeningRef, userId: 'me', wordId: 12, mountedRef: { current: true }, leavingRef: { current: false },
      isCurrentOwner: () => true, pendingRecordRef: {}, flushFailedRecords: async () => true, setSaveError: noop,
      finishedOwnerRef: {}, ownerKey: () => 'owner', setRoundFinished: noop, firstPractice: { set: noop }, trackEvent: noop,
      roundStartRef: { current: 0 }, sessionInfo: null, authenticatedGet: async () => ({ json: async () => ({}) }),
      endSession: async () => true, todayReviewKey: () => 'today', learningSession: {}, fetchNextReview: async () => null,
      fetchLevelProgress: noop, setSummary: result => { summary = result; }
    });
    await finishWord();
    assert.deepEqual(summary.firstTries, first === false ? [false, true] : [true]);
    assert.deepEqual(summary.missed, first === false ? [listen] : []);
  }
});
