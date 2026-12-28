# Contributing

Thank you for helping. Issues and pull requests are welcome in English or Chinese.

## If you are learning or teaching Chinese

You don't need to write code. Please open an issue when something in a word looks wrong or confusing: the meaning, pinyin, a phrase, a sentence, a recording, or an answer that was marked wrong. Tell us:

- which word and which page
- what you saw, and what you expected (a screenshot helps)

## Reporting a bug

Include the steps to reproduce it, what you expected and what happened, and your device and browser.

## Changing the code

1. Fork the repository and create a branch from `main` (`git checkout -b feat/your-feature`).
2. Set it up as described in [Running locally](./README.md#running-locally).
3. Make the change. If you change behavior, add a test that fails without it.
4. Run the checks below, then open a pull request against `main`. The same checks run on every pull request and must pass.

```bash
npm test           # backend tests on a temporary database
npx tsc --noEmit   # type check
npm run build      # production build
```

For changes to the interface, attach screenshots at phone size (390 × 844), and read the design rules at the top of the [UI review log](./docs/core/界面检查记录.md) (in Chinese) first.

The mobile app lives on the [`feat/react-native`](https://github.com/kzw-ai/word-learning-system/tree/feat/react-native/mobile) branch; open pull requests for it against that branch.

### Style

- TypeScript and React: function components, 2-space indent. Reuse the components in `components/app/` and `components/learning/`.
- Python: PEP 8.
- Commit messages: [Conventional Commits](https://www.conventionalcommits.org/).

### What is not in the repository

The full word materials for HSK 1 to 4 and the audio recordings are not public; a local copy has a sample of 100 words (`data/sample_materials/`). The sample is generated from the full materials, so please send corrections to any word as an issue rather than a change to the sample files.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).
