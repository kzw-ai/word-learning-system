#!/usr/bin/env python3
"""学习素材的拼音工具与入库数据修复（scripts/clean_materials.py）"""

import re
import sqlite3
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))

import clean_materials  # noqa: E402  # pyrefly: ignore
from import_learning_materials import split_pinyin_prefix, split_word_pinyin  # noqa: E402  # pyrefly: ignore


class TestPinyinTools:
    def test_split_word_pinyin(self):
        assert split_word_pinyin('fāngmiàn', 2) == ['fāng', 'miàn']
        assert split_word_pinyin('qíngkuàng', 2) == ['qíng', 'kuàng']
        assert split_word_pinyin("xī'ān", 2) == ['xī', 'ān']

    def test_split_word_pinyin_refuses_to_guess(self):
        # 没有隔音符号时 fangan 既可以是 fang'an（方案）也可以是 fan'gan（反感）
        assert split_word_pinyin('fangan', 2) is None
        assert split_word_pinyin('fāngmiàn', 6) is None
        assert split_word_pinyin('', 2) is None

    def test_split_pinyin_prefix(self):
        assert split_pinyin_prefix('hòu NOUN climate') == ('hòu', 'NOUN climate')
        assert split_pinyin_prefix('diǎn place; point') == ('diǎn', 'place; point')
        # 普通英文释义、词性缩写开头的释义都不能被当成拼音
        assert split_pinyin_prefix('n. side; party') is None
        assert split_pinyin_prefix('simply X believe') is None


def make_db(path):
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE word (id INTEGER PRIMARY KEY, pinyin TEXT, definition TEXT);
        CREATE TABLE character (id INTEGER PRIMARY KEY, character TEXT, pinyin TEXT,
                                definition TEXT, audio TEXT, word_id INTEGER);
        CREATE TABLE collocation (id INTEGER PRIMARY KEY, collocation TEXT, translation TEXT,
                                  audio TEXT, word_id INTEGER);
        CREATE TABLE example (id INTEGER PRIMARY KEY, sentence TEXT, pinyin TEXT, translation TEXT,
                              audio TEXT, word_id INTEGER);
        CREATE TABLE confusable_pairs (id INTEGER PRIMARY KEY, word1_id INTEGER, word2_id INTEGER);
        CREATE TABLE adaptive_recommendation (id INTEGER PRIMARY KEY, user_id TEXT, target_word_id INTEGER);
        INSERT INTO word VALUES (1, 'qìhòu', 'climate'), (2, 'fāngmiàn', 'aspect'), (3, 'yinwei', 'because'),
            -- 4：辨析种子插入的空壳「发现」，课件里有它的素材
            (4, 'faxian', 'discover'),
            -- 5：孤立测试词（只被旧推荐日志引用）；6：没有素材但在辨析词对里，必须保留
            (5, '苹果', 'apple'), (6, '突然 tūrán', 'sudden');
        INSERT INTO confusable_pairs VALUES (1, 6, 1);
        INSERT INTO adaptive_recommendation VALUES (1, 'test_user_001', 5);
        INSERT INTO character VALUES
            (1, '气', 'qì', 'n. weather', NULL, 1),
            (2, '候', '', 'hòu NOUN climate', NULL, 1),
            (3, '方', '', 'n. side; party', NULL, 2),
            (4, '面', '', 'n. side', NULL, 2),
            (5, '因', 'yin', 'cause', NULL, 3),
            (6, '为', 'wei', 'for', NULL, 3),
            (7, '发', 'fa', 'send out', NULL, 4),
            (8, '现', 'xian', 'appear', NULL, 4);
    """)
    conn.commit()
    conn.close()


class TestCleanMaterials:
    def test_fixes_known_defects(self, tmp_path):
        db = str(tmp_path / 'm.db')
        make_db(db)
        assert clean_materials.clean_database(db) > 0
        conn = sqlite3.connect(db)
        rows = dict(conn.execute('SELECT id, pinyin || " | " || definition FROM character'))
        assert rows[2] == 'hòu | n. climate'
        assert rows[3].startswith('fāng | ') and rows[4].startswith('miàn | ')
        assert rows[5].startswith('yīn') and rows[6].startswith('wèi')
        assert conn.execute('SELECT pinyin FROM word WHERE id = 3').fetchone()[0] == 'yīnwèi'
        conn.close()

    def test_fills_shell_word_from_source(self, tmp_path):
        db = str(tmp_path / 'm.db')
        make_db(db)
        clean_materials.clean_database(db)
        conn = sqlite3.connect(db)
        collocations = [r[0] for r in conn.execute('SELECT collocation FROM collocation WHERE word_id = 4')]
        assert any('发现' in c for c in collocations)
        assert conn.execute('SELECT COUNT(*) FROM example WHERE word_id = 4').fetchone()[0] > 0
        conn.close()

    def test_deletes_only_unreferenced_orphans(self, tmp_path):
        db = str(tmp_path / 'm.db')
        make_db(db)
        clean_materials.clean_database(db)
        conn = sqlite3.connect(db)
        ids = {r[0] for r in conn.execute('SELECT id FROM word')}
        assert 5 not in ids                       # 孤立测试词被删
        assert conn.execute('SELECT COUNT(*) FROM adaptive_recommendation').fetchone()[0] == 0
        assert 6 in ids                           # 辨析词对引用着，保留
        conn.close()

    def test_idempotent(self, tmp_path):
        db = str(tmp_path / 'm.db')
        make_db(db)
        clean_materials.clean_database(db)
        assert clean_materials.clean_database(db) == 0

    def test_thesis_pinyin_errata(self, tmp_path):
        """第 7 类：论文课件素材的拼音错误，只改仍是错的值"""
        db = str(tmp_path / 'm.db')
        make_db(db)
        conn = sqlite3.connect(db)
        conn.executescript("""
            INSERT INTO word VALUES (11, 'dàngshí', 'then'), (12, 'tōngguò', 'pass');
            INSERT INTO character VALUES (21, '当', 'dàng', 'when', '', 11), (22, '时', 'shí', 'time', '', 11),
                                         (23, '通', 'tòng', 'through', '', 12), (24, '过', 'guò', 'pass', '', 12);
            INSERT INTO example VALUES
                (31, '经理：小王，卫生间怎么那么脏啊？', '经理/jīnglǐ 小/xiǎo 王/wàng 卫生间/wèishēngjiān 怎么/zěnme 那么/nàme 脏/zàng 啊/a', 't', '', 11),
                (32, '生意就这样成了。', '生意/shēngyì 就/jiù 这样/zhèyàng 成/chéng', 't', '', 11),
                (34, '对，我得努力改变自己。', '对/duì  ， 我/wǒ 得/de 努力/nǔlì 改变/gǎibiàn 自己/zìjǐ  。', 't', '', 11),
                (35, '一路上经过了很多地方，每个地方都不一样。', '一路上/yīlùshàng 经过/jīngguò 了/le 很多/hěnduō 地方/dìfāng  ， 每个/měigè 地方/dìfāng 都/dōu 不/bù 一样/yīyàng  。', 't', '', 11),
                (33, '不愿意发生的事情终于出现了。', '不/bù 愿意/yuànyì 发生/fāshēng 的/de 事情/shìqíng 终于/zhōngyú 出现/chūxiàn 了/le 。', 't', '', 11);
        """)
        conn.commit()
        conn.close()
        clean_materials.clean_database(db)
        conn = sqlite3.connect(db)
        assert conn.execute('SELECT pinyin FROM word WHERE id = 11').fetchone()[0] == 'dāngshí'
        assert [r[0] for r in conn.execute('SELECT pinyin FROM character WHERE id IN (21, 23) ORDER BY id')] == ['dāng', 'tōng']
        line = dict(conn.execute('SELECT id, pinyin FROM example WHERE id >= 31'))
        assert '王/wáng' in line[31] and '脏/zāng' in line[31] and 'wàng' not in line[31]
        assert line[32].endswith('成/chéng 了/le 。'), '缺的句尾补上'
        assert line[34].startswith('对/duì  ， 我/wǒ 得/děi 努力/nǔlì')
        assert line[35].count('地方/dìfang') == 2 and 'dìfāng' not in line[35]
        assert line[33].endswith('出现/chūxiàn 了/le 。') and 'shìqíng' in line[33], '本来完整的一行不动'
        conn.close()
        assert clean_materials.clean_database(db) == 0

    def test_thesis_errata_leave_batch_words_alone(self, tmp_path):
        """「当时 dàngshí」（当即）也是合法读音：归属四级批次的词由流水线校对，勘误不动"""
        db = str(tmp_path / 'm.db')
        make_db(db)
        conn = sqlite3.connect(db)
        conn.executescript("""
            CREATE TABLE hsk4_batch_owner (kind TEXT, ref_id INTEGER, batch TEXT, PRIMARY KEY (kind, ref_id));
            INSERT INTO hsk4_batch_owner VALUES ('word', 11, '第09批');
            INSERT INTO word VALUES (11, 'dàngshí', 'immediately');
            INSERT INTO character VALUES (21, '当', 'dàng', 'right', '', 11), (22, '时', 'shí', 'time', '', 11);
        """)
        conn.commit()
        conn.close()
        clean_materials.clean_database(db)
        conn = sqlite3.connect(db)
        assert conn.execute('SELECT pinyin FROM word WHERE id = 11').fetchone()[0] == 'dàngshí'
        assert conn.execute('SELECT pinyin FROM character WHERE id = 21').fetchone()[0] == 'dàng'
        conn.close()

    def test_thesis_definitions_and_collocations(self, tmp_path):
        """第 8 类：释义补全、搭配补译文、删掉只剩词本身的搭配行；归属批次的同名词不动"""
        db = str(tmp_path / 'm.db')
        make_db(db)
        conn = sqlite3.connect(db)
        conn.executescript("""
            CREATE TABLE hsk4_batch_owner (kind TEXT, ref_id INTEGER, batch TEXT, PRIMARY KEY (kind, ref_id));
            INSERT INTO hsk4_batch_owner VALUES ('word', 13, '第01批');
            INSERT INTO word VALUES (11, 'shēn', 'adj. (of relations or feelings)close; intimate'), (12, 'yuēhuì', 'n. date'),
                                    (13, 'jiǎnzhí', 'adv. simply'), (14, 'gǎnjué', 'n. feeling (edited)'),
                                    (15, 'dāng', 'v. works as; serve as; be'), (16, 'dìfāng', 'n. place; space; room');
            INSERT INTO character VALUES (21, '深', 'shēn', 'adj. (of relations or feelings)close; intimate', '', 11),
                (22, '约', 'yuē', 'v. arrange', '', 12), (23, '会', 'huì', 'n. meeting', '', 12),
                (24, '简', 'jiǎn', 'adj. simple', '', 13), (25, '直', 'zhí', 'adj. straight', '', 13),
                (26, '感', 'gǎn', 'v. feel', '', 14), (27, '觉', 'jué', 'v. feel', '', 14),
                (28, '当', 'dāng', 'v. works as; serve as; be', '', 15),
                (29, '地', 'dì', 'n. place; locality', '', 16), (30, '方', 'fāng', 'n. place; region; locality', '', 16);
            INSERT INTO collocation VALUES (31, '有（一级） 约会', 'have a date', '', 12), (32, '跟（三级） X 约会', '', '', 12),
                (33, '约会', 'dating X', '', 12), (34, '简直', '', '', 13), (35, '简直 X 相信（三级）', 'simply X believe', '', 13);
        """)
        conn.commit()
        conn.close()
        clean_materials.clean_database(db)
        conn = sqlite3.connect(db)
        deep = 'adj. deep; (of relations or feelings) close; intimate'
        assert conn.execute('SELECT definition FROM word WHERE id = 11').fetchone()[0] == deep
        assert conn.execute('SELECT definition FROM character WHERE id = 21').fetchone()[0] == deep
        assert conn.execute('SELECT definition FROM word WHERE id = 14').fetchone()[0] == 'n. feeling (edited)', '不是旧值的不动'
        assert conn.execute('SELECT definition FROM word WHERE id = 15').fetchone()[0] == 'v. to work as; to serve as; to be | prep. when'
        assert conn.execute('SELECT definition FROM character WHERE id = 28').fetchone()[0] == 'v. to work as; to serve as; to be | prep. when'
        assert conn.execute('SELECT pinyin FROM word WHERE id = 16').fetchone()[0] == 'dìfang'
        assert [p for (p,) in conn.execute('SELECT pinyin FROM character WHERE word_id = 16 ORDER BY id')] == ['dì', 'fang'], '轻声不再补回声调'
        assert conn.execute('SELECT id, translation FROM collocation WHERE word_id = 12 ORDER BY id').fetchall() == \
            [(31, 'have a date'), (32, 'dating X')]
        assert conn.execute('SELECT COUNT(*) FROM collocation WHERE word_id = 13').fetchone()[0] == 2, '归属批次的词不动'
        conn.close()
        assert clean_materials.clean_database(db) == 0

    def test_thesis_translations_and_replaced_example(self, tmp_path):
        """第 9 类：残缺和译错的例句译文、搭配译文、字释义；病句换掉时录音地址清空；人工改过的不动"""
        db = str(tmp_path / 'm.db')
        make_db(db)
        conn = sqlite3.connect(db)
        conn.executescript("""
            INSERT INTO word VALUES (11, 'shēngyi', 'n. business'), (12, 'yuēhuì', 'n. date'), (13, 'yǔfǎ', 'n. grammar');
            INSERT INTO character VALUES (21, '生', 'shēng', 'v. grow', '', 11), (22, '意', 'yì', 'n. meaning', '', 11),
                (23, '约', 'yuē', 'v. arrange', '', 12), (24, '会', 'huì', 'n. meeting', '', 12),
                (25, '语', 'yǔ', 'n. language', '', 13), (26, '法', 'fǎ', 'n. law', '', 13);
            INSERT INTO collocation VALUES (31, '最好 能（一级）', 'best to', '', 11);
            INSERT INTO example VALUES
                (41, '生意就这样成了。', '生意/shēngyì 就/jiù 这样/zhèyàng 成/chéng 了/le 。', 'le  。', 'old.mp3', 11),
                (42, '一点坏处也没有。', '', 'It is harmless.', 'keep.mp3', 11),
                (43, '他们约会过我，我没去。', '他们/tāmen 约会/yuēhuì 过/guò', 'They dated me and I didn''t go.', 'old.mp3', 12);
        """)
        conn.commit()
        conn.close()
        clean_materials.clean_database(db)
        conn = sqlite3.connect(db)
        rows = {r[0]: r[1:] for r in conn.execute('SELECT id, sentence, translation, audio FROM example WHERE id > 40')}
        assert rows[41] == ('生意就这样成了。', 'And just like that, the deal was done.', 'old.mp3'), '只改译文，录音还是这一句'
        assert rows[42] == ('一点坏处也没有。', 'It is harmless.', 'keep.mp3'), '不是旧值的不动'
        assert rows[43] == ('他们约会过几次。', 'They have been on a few dates.', ''), '旧录音念的是旧例句，不能留'
        assert conn.execute('SELECT pinyin FROM example WHERE id = 43').fetchone()[0] == '他们/tāmen 约会/yuēhuì 过/guo 几次/jǐcì 。'
        assert conn.execute('SELECT definition FROM character WHERE id = 26').fetchone()[0] == 'n. rule; method'
        assert conn.execute('SELECT translation FROM collocation WHERE id = 31').fetchone()[0] == 'best to', '别的词下面的同名搭配不动'
        conn.execute("UPDATE character SET character = '最' WHERE id = 21")
        conn.execute("UPDATE character SET character = '好' WHERE id = 22")
        conn.commit()
        clean_materials.clean_database(db)
        assert conn.execute('SELECT translation FROM collocation WHERE id = 31').fetchone()[0] == 'it would be best if … could'
        conn.close()
        assert clean_materials.clean_database(db) == 0

    def test_thesis_examples_are_complete_after_errata(self):
        """课件例句勘误后：译文是完整的英文句子（曾有 9 条只剩「le  。」），拼音行的字和例句一字不差"""
        from import_learning_materials import load_all_words  # pyrefly: ignore
        examples = [clean_materials.fixed_example(e['sentence'], e['pinyin'], e['translation'])
                    for w in load_all_words() for e in w['examples']]
        assert len(examples) > 50
        broken = [(s, t) for s, _, t in examples
                  if not re.match(r'["“‘]?[A-Z]', t) or not re.search(r'[.!?]["”’]?$', t) or len(t.split()) < 3]
        assert broken == []
        assert [s for s, line, _ in examples
                if clean_materials._pinyin_line_hanzi(line) != ''.join(clean_materials._HANZI.findall(s))] == []

    def test_shell_word_gets_corrected_material_at_once(self, tmp_path):
        """空壳词从课件补素材时直接用勘误后的内容，不用等下次启动"""
        db = str(tmp_path / 'm.db')
        make_db(db)
        conn = sqlite3.connect(db)
        conn.executescript("""
            INSERT INTO word VALUES (11, 'yuēhuì', 'n. date'), (12, 'gǎnjué', 'n. feeling');
            INSERT INTO character VALUES (21, '约', 'yuē', 'v. arrange', '', 11), (22, '会', 'huì', 'n. meeting', '', 11),
                                         (23, '感', 'gǎn', 'v. feel', '', 12), (24, '觉', 'jué', 'v. feel', '', 12);
        """)
        conn.commit()
        conn.close()
        clean_materials.clean_database(db)
        conn = sqlite3.connect(db)
        assert ('他们约会过几次。',) in conn.execute('SELECT sentence FROM example WHERE word_id = 11').fetchall()
        translations = [t for (t,) in conn.execute('SELECT translation FROM collocation WHERE word_id = 12')]
        assert 'a kind of feeling' in translations and 'this sense' not in translations
        conn.close()
        assert clean_materials.clean_database(db) == 0

    def test_errata_match_the_slides(self):
        """勘误表里的例句、搭配都在课件（或早期示范词「发生」）里，写错一个字就永远改不到"""
        from import_learning_materials import load_all_words  # pyrefly: ignore
        words = {w['hanzi']: w for w in load_all_words()}
        english = {e['sentence']: e['translation'] for w in words.values() for e in w['examples']}
        assert all(english.get(s) == old for s, (old, _) in clean_materials.EXAMPLE_TRANSLATION_FIXES.items())
        assert set(clean_materials.EXAMPLE_REPLACEMENTS) <= set(english)
        for word, text, old in clean_materials.COLLOCATION_TRANSLATION_FIXES:
            assert word == '发生' or {'collocation': text, 'translation': old} in words[word]['collocations'], text

    def test_batch_words_are_left_to_the_pipeline(self, tmp_path):
        """归属批次的词每次启动按素材同步，勘误改了会被整组重插回去、下次启动又改：一律不动。
        「态度」的「度」读轻声，素材不标调，不能按整词拼音 tàidù 补成 dù"""
        db = str(tmp_path / 'm.db')
        make_db(db)
        conn = sqlite3.connect(db)
        conn.executescript("""
            CREATE TABLE hsk4_batch_owner (kind TEXT, ref_id INTEGER, batch TEXT, PRIMARY KEY (kind, ref_id));
            INSERT INTO hsk4_batch_owner VALUES ('word', 11, '第39批'), ('word', 12, '第40批'), ('word', 13, '第41批'),
                                               ('word', 14, '第42批'), ('word', 15, '第43批');
            -- 14：归批次的空壳「发现」（第 5 类不补，词 4 照补）；15：归批次、没有任何素材和引用（第 6 类不删，词 5 照删）
            INSERT INTO word VALUES (11, 'tàidù', 'attitude'), (12, 'yinwei', 'because'), (13, 'fāngmiàn', 'aspect'),
                                    (14, 'fāxiàn', 'discover'), (15, 'kòngbái', 'blank');
            INSERT INTO character VALUES (21, '态', 'tài', 'n. form', '', 11), (22, '度', 'du', 'n. degree', '', 11),
                                         (23, '因', '', 'yīn NOUN cause', '', 12), (24, '为', 'wei', 'for', '', 12),
                                         (25, '方', 'fāng', 'n. side', '', 13), (26, '面', 'miàn', 'n. side', '', 13),
                                         (27, '发', 'fā', 'v. send out', '', 14), (28, '现', 'xiàn', 'v. appear', '', 14);
            INSERT INTO adaptive_recommendation VALUES (2, 'test_user_001', 15);
            -- 课件原文有「多（一级） 方面」：不归批次的词 2 补全，归批次的词 13 不动
            INSERT INTO collocation VALUES (41, 'X', 't', '', 11), (42, '多（一级）', 't', '', 13),
                                           (43, '多（一级）', 't', '', 2);
        """)
        conn.commit()
        conn.close()
        clean_materials.clean_database(db)
        conn = sqlite3.connect(db)
        assert dict(conn.execute('SELECT id, pinyin FROM character WHERE id BETWEEN 21 AND 26')) == \
            {21: 'tài', 22: 'du', 23: '', 24: 'wei', 25: 'fāng', 26: 'miàn'}
        assert conn.execute("SELECT definition FROM character WHERE id = 23").fetchone()[0] == 'yīn NOUN cause'
        assert conn.execute('SELECT pinyin FROM word WHERE id = 12').fetchone()[0] == 'yinwei'
        assert conn.execute('SELECT collocation FROM collocation WHERE id = 41').fetchone()[0] == 'X'
        assert conn.execute('SELECT collocation FROM collocation WHERE id = 42').fetchone()[0] == '多（一级）'
        # 同样的缺陷在不归批次的词上照常修（第 3 类：因为 yin/wei 补成带声调；第 4 类：搭配补回目标词）
        assert conn.execute('SELECT pinyin FROM character WHERE id = 5').fetchone()[0].startswith('yīn')
        assert conn.execute('SELECT collocation FROM collocation WHERE id = 43').fetchone()[0] == '多（一级） 方面'

        def material(wid):
            return conn.execute('SELECT (SELECT COUNT(*) FROM example WHERE word_id = ?) + '
                                '(SELECT COUNT(*) FROM collocation WHERE word_id = ?)', (wid, wid)).fetchone()[0]
        assert material(14) == 0 and material(4) > 0, '空壳「发现」：归批次的不补，不归批次的照补'
        ids = {r[0] for r in conn.execute('SELECT id FROM word')}
        assert 15 in ids and 5 not in ids, '没有素材和引用的词：归批次的不删，不归批次的照删'
        assert conn.execute('SELECT COUNT(*) FROM adaptive_recommendation WHERE target_word_id = 15').fetchone()[0] == 1
        conn.close()
        assert clean_materials.clean_database(db) == 0


class TestSupplementMaterials:
    """data/learning_materials/supplement_confusable_words.json：课件里没有的词按论文规则补写"""

    def test_loaded_with_the_slides(self):
        from import_learning_materials import load_all_words  # pyrefly: ignore
        words = {w['hanzi']: w for w in load_all_words()}
        for hanzi in ('以为', '认为', '因为', '所以'):
            assert hanzi in words, hanzi
            word = words[hanzi]
            assert len(word['collocations']) == 2 and len(word['examples']) >= 1

    def test_well_formed(self):
        from import_learning_materials import load_all_words, split_word_pinyin  # pyrefly: ignore
        words = {w['hanzi']: w for w in load_all_words()}
        for hanzi in ('以为', '认为', '因为', '所以'):
            word = words[hanzi]
            # 每条搭配、每个例句都含目标词；例句的逐词切分拼回去等于原句
            assert all(hanzi in c['collocation'] for c in word['collocations'])
            for ex in word['examples']:
                assert hanzi in ex['sentence']
                tokens = [t.split('/')[0].lstrip('，。') for t in ex['pinyin'].split() if '/' in t]
                assert ''.join(tokens) == ex['sentence'].replace('，', '').replace('。', '')
            # 单字拼音与整词拼音的音节一致
            assert [c['pinyin'] for c in word['characters']] == split_word_pinyin(word['pinyin'], len(hanzi))


class TestPruneConfusablePairs:
    """辨析词对只来自学习资料流水线：不归属批次的旧词对留档后删除"""

    def _db(self, tmp_path, name='words_extended.db'):
        db = tmp_path / name
        conn = sqlite3.connect(db)
        conn.executescript('''
            CREATE TABLE word (id INTEGER PRIMARY KEY, pinyin TEXT, definition TEXT);
            CREATE TABLE character (id INTEGER PRIMARY KEY, character TEXT, word_id INTEGER);
            CREATE TABLE confusable_pairs (id INTEGER PRIMARY KEY, word1_id INTEGER, word2_id INTEGER, reason TEXT);
            CREATE TABLE confusable_exercise_records (id INTEGER PRIMARY KEY, user_id TEXT, pair_id INTEGER);
            CREATE TABLE hsk4_batch_owner (kind TEXT, ref_id INTEGER, batch TEXT, PRIMARY KEY (kind, ref_id));
            INSERT INTO word VALUES (1, 'fāshēng', ''), (2, 'fāxiàn', ''), (3, 'tūrán', '');
            INSERT INTO character VALUES (1, '发', 1), (2, '生', 1), (3, '发', 2), (4, '现', 2);
            INSERT INTO confusable_pairs VALUES (1, 1, 2, 'old'), (2, 3, 2, 'seed'), (3, 1, 2, 'batch');
            INSERT INTO confusable_exercise_records VALUES (1, 'u', 1), (2, 'u', 3);
            INSERT INTO hsk4_batch_owner VALUES ('pair', 3, '第02批'), ('pair_questions', 1, '第02批');
        ''')
        conn.commit()
        conn.close()
        return db

    def test_report_only_by_default(self, tmp_path):
        import prune_confusable_pairs  # pyrefly: ignore
        db = self._db(tmp_path)
        pairs, archive = prune_confusable_pairs.prune(db)
        assert [p['id'] for p in pairs] == [1, 2] and archive is None
        assert [p['words'] for p in pairs] == ['发生 / 发现', 'tūrán / 发现'], '没有字的词显示拼音'
        assert sqlite3.connect(db).execute('SELECT COUNT(*) FROM confusable_pairs').fetchone()[0] == 3

    def test_apply_archives_then_deletes(self, tmp_path):
        import json
        import prune_confusable_pairs  # pyrefly: ignore
        db = self._db(tmp_path)
        _, archive = prune_confusable_pairs.prune(db, apply=True)
        saved = json.loads(archive.read_text(encoding='utf-8'))
        assert [p['id'] for p in saved] == [1, 2] and saved[0]['records'] == [{'id': 1, 'user_id': 'u', 'pair_id': 1}]
        conn = sqlite3.connect(db)
        assert conn.execute('SELECT id FROM confusable_pairs').fetchall() == [(3,)], '归属批次的词对保留'
        assert conn.execute('SELECT pair_id FROM confusable_exercise_records').fetchall() == [(3,)]
        assert conn.execute('SELECT kind, ref_id FROM hsk4_batch_owner').fetchall() == [('pair', 3)]
        assert prune_confusable_pairs.prune(db, apply=True) == ([], None), '再运行没有要删的'

    def test_archives_of_two_databases_do_not_overwrite_each_other(self, tmp_path):
        import prune_confusable_pairs  # pyrefly: ignore
        archives = [prune_confusable_pairs.prune(self._db(tmp_path, name), apply=True)[1] for name in ('a.db', 'b.db')]
        assert archives[0] != archives[1] and all(a.exists() for a in archives), '同一秒、同一目录也各留一份'
