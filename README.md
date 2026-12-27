# 🎓 Adaptive Chinese Vocabulary Learning System

[![中文文档](https://img.shields.io/badge/文档-中文版-blue)](./README_zh.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Live](https://img.shields.io/badge/Live-learnchinese.kzwbelieve.top-brightgreen)](https://learnchinese.kzwbelieve.top)
[![GitHub stars](https://img.shields.io/github/stars/kzw-ai/word-learning-system?style=social)](https://github.com/kzw-ai/word-learning-system)

A vocabulary learning website for beginner and intermediate learners of Chinese (HSK levels 1 to 4), built from a master's thesis at **Peking University**, *"Research and Design of an Adaptive Intermediate Chinese Vocabulary Learning System"*. Learners study each word in five steps (character → word → collocation → sentence → practice). The system schedules how many times and how often each word is reviewed using the rules from the thesis, and it records learning behavior such as time spent on each question and how often an answer was changed, for research analysis.

- **Use it online**: <https://learnchinese.kzwbelieve.top>. Works on phones and computers; no sign-up needed.
- **Mobile app** (React Native): in the `mobile/` folder on the [`feat/react-native`](https://github.com/kzw-ai/word-learning-system/tree/feat/react-native) branch. Not yet in the app stores.

---

## 📚 What you learn

- Every word in levels 1 to 4 of the 2025 syllabus (HSK 3.0): **300 HSK 1 words**, **197 HSK 2 words**, **498 HSK 3 words** and **994 HSK 4 words**. You choose a level on the home page and can switch at any time.
- HSK 1 and 2 words also explain what each part of a character does, and list the other words it builds.
- Each word comes with a character breakdown, collocations, example sentences and practice questions. Confusable words (near-synonyms and the like) are paired and get their own contrast exercises.
- Words, characters, collocations and example sentences all have audio: pre-generated Mandarin recordings, with the browser's speech synthesis as a fallback.
- The word lists, collocations, example sentences and the wrong options in multiple-choice questions were produced in batches following section 5.3 of the thesis. The author reviewed the original HSK 3 and 4 batches (the words of the 2012 syllabus) before they went live. The HSK 1 and 2 materials, and the HSK 3 and 4 words added for the 2025 syllabus, were written and cross-checked by separate AI reviewers. See [学习资料制作](./学习资料制作/README.md) (in Chinese).

## 🧭 How learning works

1. **VKS self-rating**: before a new word, the learner rates it on the five-level Vocabulary Knowledge Scale. The level decides where they start and how many reviews follow:
   | Level | Self-rating | Starts at |
   |---|---|---|
   | A | I have never seen this word | Characters |
   | B | I don't know what it means | Word |
   | C | I know the meaning, not which words go with it | Collocations |
   | D | I know the collocations, but can't use it in a sentence yet | Sentences |
   | E | I can use it in a sentence | Practice |
2. **Five steps**: character → word → collocation → sentence → practice. Single-character words at HSK 3 and 4 skip the character step, and words without collocations skip the collocation step. Swipe or tap the progress bar to move between steps.
3. **Practice**: three question types, definition, collocation and fill-in. Fill-in questions are handwritten by default on phones and graded stroke by stroke; on a computer they default to typing, and learners can still switch to writing with the mouse. HSK 1 and 2 words start with a listening question; for some characters they ask for the missing part instead of handwriting, and words without collocations ask learners to put a sentence in order.
4. **Confusable-word contrast**: a target word and its confusable partner are first learned separately; contrast questions open once both are learned well enough. An HSK 4 word must have finished its learning phase; an HSK 1 to 3 partner must have been learned and reviewed once.
5. **Mixed review rounds**: words due for review are practiced up to four at a time, with their questions mixed together. A word answered wrong last time shows its study material first, and missed questions come back at the end of the round. The first dozen words each day also get one extra question that does not count toward their schedule: pick the word you hear, or pick what a word means (HSK 1 and 2 words also ask for a missing part or the order of a sentence). A round can be left at any point and picked up later.
6. **Today's review and the dashboard**: words due for review are listed under Today's Review; the dashboard shows progress and the recommended next step. Due reviews come first, then new words, balanced across high-, mid- and low-frequency words.

## 🔄 How reviews are scheduled

- **Learning phase** (thesis Table 4.2): definition, collocation and fill-in questions are counted separately.
  - Collocation and fill-in questions answered correctly on the first practice are reviewed by VKS level: 5 more times for A and B, 4 for C, 3 for D, 2 for E. Answered wrong on the first practice: 6 reviews, whatever the level.
  - Definition questions: 6 reviews if the first answer was wrong, none if it was right.
  - Review intervals are 1, 2, 2, 3, 3 and 3 days.
  - A wrong answer during a review does not change the number of reviews left.
- **Consolidation phase**: after the learning-phase reviews, intervals grow following a modified SM-2 algorithm, starting at about 9 to 14 days and moving up one step with each passed session.
  - A session with one wrong answer out of four still passes, but the word stays on the same step until a session with no mistakes. Anything worse is a failed session.
  - A failed session is scheduled for the next day. The next pass goes to a relearning step (one more review three days later); passing that restarts consolidation from the first step.
  - A pass that was a struggle (slow answers, many changed answers) holds the current step once before moving up.
- **The schedule is derived entirely from the answer history**: answers uploaded late, arriving out of order, or given on several devices all produce the same schedule.

## 👤 Accounts and multiple devices

- **No sign-up needed**: each device gets a random guest ID on its first visit, and learning records are kept under it.
- **After signing up**, the guest records on that device move into the new account. Once signed in, devices share progress, and another device picks up where you left off.
- Accounts can be deleted from the website and the app.

---

## 📸 Screenshots

<details>
<summary><b>Show all 10 screenshots</b></summary>

<table>
  <tr>
    <td align="center"><b>Home</b></td>
    <td align="center"><b>VKS self-rating</b></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/01-homepage.png?v=7" width="400" alt="Home page"></td>
    <td><img src="docs/screenshots/02-vks-entrance.png?v=7" width="400" alt="VKS self-rating"></td>
  </tr>
  <tr>
    <td align="center"><b>Characters</b></td>
    <td align="center"><b>Word</b></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/03-character-learning.png?v=7" width="400" alt="Character step"></td>
    <td><img src="docs/screenshots/04-word-learning.png?v=7" width="400" alt="Word step"></td>
  </tr>
  <tr>
    <td align="center"><b>Collocations</b></td>
    <td align="center"><b>Sentences</b></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/04b-collocation-learning.png?v=7" width="400" alt="Collocation step"></td>
    <td><img src="docs/screenshots/04c-sentence-learning.png?v=7" width="400" alt="Sentence step"></td>
  </tr>
  <tr>
    <td align="center"><b>Practice</b></td>
    <td align="center"><b>Dashboard</b></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/07-exercise.png?v=7" width="400" alt="Practice"></td>
    <td><img src="docs/screenshots/05-dashboard.png?v=7" width="400" alt="Learning dashboard"></td>
  </tr>
  <tr>
    <td align="center"><b>Today's Review</b></td>
    <td align="center"><b>Confusable Words</b></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/06-today-review.png?v=7" width="400" alt="Today's review"></td>
    <td><img src="docs/screenshots/08-confusable.png?v=7" width="400" alt="Confusable-word contrast"></td>
  </tr>
</table>

</details>

---

## 🔬 Research foundation

- **Corpus-driven word selection**: word frequencies from the BCC corpus (billions of characters) and a self-built corpus of CFL textbooks (13 intermediate textbooks, 165K characters), processed with Pandas and SQL.
- **Frequency and difficulty**: following Stewart's finding that log corpus frequency correlates strongly with word difficulty (r = 0.8), words are graded automatically.
- **Collocations**: taken from a collocation knowledge base built with dependency parsing and mutual-information filtering, ranked by collocation strength.
- **Example sentences**: sentence complexity is the sum of the normalized difficulties of its words; the least complex sentences from the textbook corpus are chosen.
- **Confusable words**: extracted from the HSK Dynamic Composition Corpus by learner error frequency; target words and their confusable partners are learned separately first, to avoid interference from semantic clustering.
- **"Relative character-based" teaching**: following Bai Lesan (Joël Bellassen), characters are learned through words at the intermediate level, covering pronunciation, form and high-frequency meanings.
- **Balanced cognitive load**: high-, mid- and low-frequency words and confusable words are spread evenly across learning sessions.
- **Teaching experiment**: a two-month experiment with 17 HSK 4 learners (51 users in total) showed statistically significant gains in vocabulary acquisition, collocation learning and word proficiency.

The NLP pipeline that prepares the learning materials (jieba segmentation, corpus word frequency, collocations chosen by mutual information, sentence complexity) and the thesis appendix code are in [学习资料制作](./学习资料制作/README.md). The machine-learning classifiers used in the thesis study (AdaBoost over multinomial and Gaussian naive Bayes, XGBoost, a voting ensemble) are not in this repository. The website runs the rule-based recommendation engine and SM-2 scheduling.

---

## 🛠️ Tech stack

| Part | Technology |
|---|---|
| Web frontend | Next.js 15 (Pages Router), React 18, TypeScript, Tailwind CSS, shadcn/ui; installable to a phone's home screen (PWA) |
| Backend | Flask 2, Flask-SQLAlchemy, SQLite; numpy (recommendation engine and review scheduling) |
| Mobile app | Expo 58, React Native 0.88 (`feat/react-native` branch) |
| Deployment | Nginx, PM2, gunicorn, HTTPS |

---

## 🚀 Running locally

Requires Python 3.11 or 3.12 and Node.js 22 (the versions CI uses).

```bash
git clone https://github.com/kzw-ai/word-learning-system.git
cd word-learning-system

python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt   # backend dependencies plus pytest
npm install
```

### Learning materials

The repository includes the materials from the thesis teaching experiment (`data/learning_materials/`, about 60 words). The materials for HSK 1 to 4 and the audio recordings are not in the repository, so a local copy has only these words and no confusable-word contrast; use the [live site](https://learnchinese.kzwbelieve.top) for the full content.

```bash
# 1. Start the backend once to create the database (words_extended.db);
#    press Ctrl-C after "Running on http://127.0.0.1:5004"
ALLOW_USER_ID_PARAM=1 python3 app_phase.py

# 2. Import the thesis materials
python3 scripts/import_learning_materials.py
```

When the backend starts again it syncs the thesis exercises and fixes known problems in the materials.

### Starting

```bash
./start_system.sh   # backend (5004) and frontend dev server (3000) together
```

Or separately:

```bash
ALLOW_USER_ID_PARAM=1 python3 app_phase.py   # backend, port 5004
npm run dev                                  # frontend, port 3000; /api requests are proxied to 5004
```

Then open <http://localhost:3000>.

- `ALLOW_USER_ID_PARAM=1` lets the test-user switcher in the bottom-right corner (shown only in development) change users. **Local use only; never set it in production**: with it set, anyone can read and write another user's data by putting their `user_id` in a request.
- Handwritten questions need character stroke data. In development, run `node scripts/copy_hanzi_data.js` once (`npm run build` runs it automatically); otherwise handwritten questions fall back to typing.

### Tests

```bash
npm test           # backend pytest on a temporary database; no services needed
npx tsc --noEmit   # frontend type check
```

End-to-end tests and the browser regression for multi-device learning position are described in [tests/README.md](./tests/README.md) (in Chinese).

---

## 🗺️ Pages

| Page | Route | What it does |
|---|---|---|
| Home | `/` | Choose HSK 1, 2, 3 or 4 on the first visit; continue learning from here afterwards |
| VKS self-rating | `/word-learning-entrance` | Rate a new word to decide where to start |
| Characters | `/character-learning` | Pronunciation and meaning of each character in the word |
| Word | `/word-learning` | Meaning and usage |
| Collocations | `/collocation-learning` | Common collocations |
| Sentences | `/sentence-learning` | Example sentences |
| Practice | `/exercise` | Definition, collocation and fill-in questions |
| Confusable words | `/confusable-words` | Opened from the practice page or a review summary |
| Today's Review | `/today-review` | Words due for review |
| Review round | `/review` | A mixed round of up to four due words, then a summary with when each word comes back |
| Dashboard | `/learning-dashboard` | Progress and the recommended next step |
| Settings | `/settings` | HSK level, automatic audio, account (sign in, sign up, sign out, delete), privacy policy |
| Sign in, sign up | `/login`, `/register` | |
| Privacy policy | `/privacy` | |

Development and demo pages: `/system-status` (service status), `/learning-stats` (site-wide data overview), `/phase-demo` (recommendation engine demo), `/time-tracking-demo` (learning-time tracking demo).

---

## 🔌 API

Identity comes from one of two credentials: a session token after signing in (`X-Session-Token` header or cookie), or a guest ID (`guest_id` cookie or `X-Guest-Id` header). A `{user_id}` in the path must belong to the current identity; otherwise the request gets 403.

```text
GET  /api/stats                                   # word and user counts; whether the engine and scheduling are enabled
POST /api/auth/register  /api/auth/login  /api/auth/logout
GET  /api/auth/me
POST /api/auth/account/delete                     # delete the account

GET  /api/adaptive/recommendation/{user_id}       # what to learn next
GET  /api/review/user/{user_id}/due               # reviews due
GET  /api/review/user/{user_id}/round             # one mixed review round (up to 4 words)
GET  /api/review/user/{user_id}/round/status      # can an unfinished round be resumed
GET  /api/analytics/user/{user_id}/dashboard      # dashboard data
GET  /api/users/{user_id}/learning-state          # learning position (multi-device)
PUT  /api/users/{user_id}/learning-state

POST /api/learning/session/start                  # learning sessions
POST /api/learning/session/end
POST /api/learning/exercise/record                # practice answers
POST /api/learning/events/batch                   # learning behavior events
GET  /api/confusable/pair/{pair_id}               # a confusable-word pair
```

`/api/users` (list all users) is available only with `ALLOW_USER_ID_PARAM` set; in production it returns 404.

---

## 📂 Project structure

```text
pages/                 web pages (Next.js Pages Router)
components/            UI components (components/ui is shadcn/ui)
src/                   learning state, navigation, API calls, handwriting grading, etc.
app_phase.py           backend entry point (Flask)
adaptive_engine.py     recommendation engine and modified SM-2
confusable_api.py      confusable-word API
auth.py                sign-up, sign-in, sessions
models_extended.py     database tables
gunicorn.conf.py       production gunicorn settings
scripts/               material import and fixes, backend switch script, etc.
data/                  thesis experiment materials, HSK 3 and 4 frequency tiers
学习资料制作/           pipeline and tools for producing learning materials
tests/                 pytest, end-to-end tests, browser regression
docs/                  development and testing docs, screenshots
```

---

## 🌐 Deployment

Production runs on a VPS: Nginx as the reverse proxy, PM2 managing the frontend (`next start`) and the backend (gunicorn). The backend must run a single worker process and handle concurrency with threads, because sign-in rate limiting and a few caches live in process memory. Deployment steps and caveats are in [CLAUDE.md](./CLAUDE.md) (in Chinese).

After deploying, check that `/api/stats` returns `true` for `adaptiveEngine`, `spacedRepetition` and `learningSessionSchema`.

---

## 📖 Documentation (in Chinese)

- [Development guide](./docs/core/开发文档.md)
- [Testing guide](./docs/core/测试文档.md)
- [To-do list](./docs/core/待办事项.md)
- [Test instructions](./tests/README.md)
- [Producing learning materials](./学习资料制作/README.md)
- [中文 README](./README_zh.md)

## 🤝 Contributing

Issues and pull requests are welcome. React components are function components with TypeScript, Python follows PEP 8, and commit messages use the [Conventional Commits](https://www.conventionalcommits.org/) format.

## 📄 License

[MIT](./LICENSE). The character stroke data used for handwriting grading comes from [hanzi-writer-data](https://github.com/chanind/hanzi-writer-data) and is distributed under the Arphic Public License. The pictures on HSK 1 and 2 word pages are CC0 or public domain photographs, apart from a dozen generated by AI (Gemini); `data/word_photos.json` lists the source and author of each photograph and marks the generated ones.

---

*Based on a master's thesis at Peking University: "Research and Design of an Adaptive Intermediate Chinese Vocabulary Learning System"*
