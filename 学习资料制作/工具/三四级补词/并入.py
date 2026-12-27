"""三、四级换成新大纲（HSK 3.0）：旧素材去掉大纲里没有的词、换掉超级别的例句、辨析词对改好先后，再加上补的词，合成后端要导入的批次文件。
学习资料制作/.venv/bin/python 并入.py <换大纲以前的词库副本.db> [--audio]
旧素材读 2_加工结果/三四级补词/旧素材/（换大纲以前的 data/learning_materials/hsk3、hsk4，第一次运行时复制过去，以后不动），
产出 成品/hsk3/、成品/hsk4/（整个替换 data/learning_materials/ 下的同名目录）、成品/搭配拼音-全部.json、并入报告.json。
论文原有的词（只在词库里、不归属批次）也写成一个批次「论文词」。--audio 录还没有的音。"""
import collections, json, re, shutil, sqlite3, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; HERE = W / '2_加工结果/三四级补词'; M = W.parent / 'data/learning_materials'
sys.path[:0] = [str(CODE), str(W / '工具'), str(W.parent / 'scripts')]
import 旧句, 组装
import import_hsk4_batches as batches
from pinyin_style import tidy_line
OUT, OLD = HERE / '成品', HERE / '旧素材'
STATUS = batches.APPROVED
level_of, han = 旧句.level_of, 旧句.han
S = 组装.S
read = lambda p: json.loads(p.read_text())
# 两个词现在都是一、二级的，一、二级另有讲法；过去（名词）和过（guò）没有可比的
DROP_PAIRS = {('自己', '我'), ('地', '的'), ('啊', '呢'), ('跟', '给'), ('跟', '对'), ('条', '个'), ('过去', '过')}


def ex(s, py, en): return dict(sentence=s, pinyin=py, translation=en, book=S, hsk4_6_words=[])
def col(text, en): return dict(collocation=text, translation=en, source=S)
def choice(kind, stem, options, answer): return dict(question_type=kind, stem=stem, options=options, correct_answer=answer)
def blank(stem, answer):
    tip = re.search(r'\(\s*(\S*)\s*\)', stem)[1]
    return dict(question_type='fill_word', stem=stem, options=[], correct_answer=answer, **({'hint': tip} if tip else {}))


def add_reading(w, pinyin, definition, meaning, example, cols, question):
    """给已有的词条加一个读音：意思、例句、搭配、一道搭配题"""
    w.update(pinyin=pinyin, definition=definition); w.pop('audio', None); w.pop('senses', None)
    w['characters'] = [dict(character=w['hanzi'], pinyin=pinyin, definition=meaning)]
    w['examples'].append(example); w['collocations'] += cols
    at = max(i for i, q in enumerate(w['exercises']) if q['question_type'] != 'fill_word') + 1
    if question: w['exercises'].insert(at, question)


def replace_col(w, old, new, en, stem, options):
    """换一条搭配，连同考它的那道题"""
    plain = lambda t: re.sub(r'（[^）]*）|\s', '', t)
    c = next(c for c in w['collocations'] if plain(c['collocation']) == plain(old)); c.update(col(new, en)); c.pop('audio', None); c.pop('mutual_information', None)
    old_stem = re.sub(r'\s+', ' ', re.sub(r'（[^）]*）', '', old)).replace(w['hanzi'], '( )')
    for q in w['exercises']:
        if q['question_type'] == 'collocation' and re.sub(r'\s', '', q['stem']) == re.sub(r'\s', '', old_stem): q.update(stem=stem, options=options, correct_answer=w['hanzi'])


def sentence(w, old, new, stem=None, answer=None, old_stem=None):
    """换一句例句（old 是原句的开头），连同用它出的填字题（old_stem：原来的填字题用的是别的句子时，写它的开头）"""
    k = [i for i, e in enumerate(w['examples']) if e['sentence'].startswith(old)]; assert len(k) == 1, (w['hanzi'], old)
    before = w['examples'][k[0]]['sentence']; w['examples'][k[0]] = ex(*new); w.pop('senses', None)
    if stem: fill(w, old_stem or before[:3], stem, answer)


def fill(w, old, stem, answer):
    """换一道填字题，old 是原题干的开头（空的那个字可以写上）"""
    said = lambda q: re.sub(r'\s*\(\s*[^)]*\)\s*', q['correct_answer'], q['stem'])
    k = [i for i, q in enumerate(w['exercises']) if q['question_type'] == 'fill_word' and said(q).startswith(old)]; assert len(k) == 1, (w['hanzi'], old, [said(q) for q in w['exercises'] if q['question_type'] == 'fill_word'])
    w['exercises'][k[0]] = blank(stem, answer)


def question(w, old, **new):
    q = next(q for q in w['exercises'] if q["stem"] == old); q.update(new)


def with_one(words):
    """量词的搭配带上「一」：「种 习惯」单独说不成话。和新补的词（一 首 歌）写法一致"""
    plain = lambda t: re.sub(r'（[^）]*）', '', t).strip()
    for h in '场 棵 份 台 篇 座 张 种 段 双 趟'.split():
        w = words[h]; w.pop('senses', None)
        for c in w['collocations']:
            old = plain(c['collocation'])
            if '一' in old or old == '种 花': continue
            en, stem = c['translation'], old.replace(h, '( )', 1)
            new = {'份 希望': '一 份 礼物', '双 皮鞋': '一 双 鞋'}.get(old) or (old.replace(h, '一 ' + h, 1))
            en = {'份 希望': 'a gift', '双 皮鞋': 'a pair of shoes'}.get(old, en)
            c.clear(); c.update(col(new, en))
            for q in w['exercises']:
                if q['question_type'] == 'collocation' and q['stem'] == stem: q['stem'] = new.replace(h, '( )', 1)
    question(words['趟'], '去 一 ( )', options=['条', '趟', '位', '张']); question(words['份'], '一 ( ) 礼物', options=['条', '张', '位', '份'])
    w = words['公里']; c = next(c for c in w['collocations'] if plain(c['collocation']) == '公里 路'); c.clear(); c.update(col('十 公里 路', 'ten kilometers (of road)')); question(w, '( ) 路', stem='十 ( ) 路')


# 名词的搭配里只有量词、没有「一」的：「条 裙子」单独说不成话。量词是动词的（种 树、张 嘴）、「本」是「自己的、本来」的不在这里
MEASURES = {'裙子': ('条', 'a skirt'), '文化': ('种', 'a type of culture'), '自行车': ('辆', 'a bicycle'), '司机': ('位', 'a driver'), '地图': ('张', 'a map'), '护照': ('本', 'a passport'), '照片': ('张', 'a photo'),
            '同事': ('位', 'a colleague'), '盘子': ('个', 'a plate'), '腿': ('条', 'a leg'), '邻居': ('位', 'a neighbor'), '信用卡': ('张', 'a credit card'), '筷子': ('双', 'a pair of chopsticks'), '故事': ('段', 'a story'),
            '新闻': ('条', 'a piece of news'), '伞': ('把', 'an umbrella'), '季节': ('个', 'a season'), '周末': ('个', 'a weekend'), '街道': ('条', 'a street'), '师傅': ('位', 'a skilled worker'), '日记': ('本', 'a diary'),
            '餐厅': ('家', 'a restaurant'), '老虎': ('只', 'a tiger'), '感情': ('段', 'a relationship; a romance'), '博士': ('位', 'a person with a PhD'), '小说': ('本', 'a novel'), '表格': ('张', 'a form; a table (of information)'),
            '作家': ('位', 'a writer'), '袜子': ('双', 'a pair of socks'), '加油站': ('个', 'a gas station'), '生命': ('条', 'a life'), '教授': ('位', 'a professor'), '汤': ('碗', 'a bowl of soup'), '小伙子': ('个', 'a young man'),
            '记者': ('位', 'a reporter'), '巧克力': ('块', 'a piece of chocolate'), '友谊': ('段', 'a friendship'), '语言': ('种', 'a language'), '省': ('个', 'a province'), '经历': ('段', 'an experience'), '网站': ('家', 'a website'),
            '短信': ('条', 'a text message'), '饼干': ('块', 'a cookie'), '毛巾': ('条', 'a towel'), '杂志': ('本', 'a magazine')}


def measure_words(words):
    """量词：搭配带上「一」；释义里 classifier 和 measure word 说的是一回事，都写 measure word（词性那一栏也是这个叫法）"""
    plain = lambda t: re.sub(r'（[^）]*）', '', t).strip()
    for h, (m, en) in MEASURES.items():
        w = words[h]; w.pop('senses', None); c = next(c for c in w['collocations'] if plain(c['collocation']).split() == [m, h]); c.clear(); c.update(col(f'一 {m} {h}', en))
        for q in w['exercises']:
            if q['question_type'] == 'collocation' and q['stem'] == f'{m} ( )': q['stem'] = f'一 {m} ( )'
    tidy = lambda t: re.sub(r'^(m\. )?classifier for ', 'measure word for ', t).replace('pair (classifier for shoes', 'pair (of shoes')
    for w in words.values():
        if 'lassifier' not in json.dumps(w, ensure_ascii=False): continue
        w['definition'] = tidy(w['definition'])
        for c in [*w['characters'], *w.get('senses', [])]: c['definition'] = tidy(c['definition'])
        for q in w['exercises']:
            if q['question_type'] == 'definition': q['stem'] = tidy(q['stem'])


def by_hand(words):
    """人工定的改动：同形词按新大纲增减读音，几条搭配、填字题用词超了级别"""
    w = words['只']  # zhī（量词）在一级
    w.pop('audio'); w.pop('senses', None); w.update(pinyin='zhǐ', definition='adv. only; merely; just', characters=[dict(character='只', pinyin='zhǐ', definition='adv. only; just')])
    w['examples'] = [e for e in w['examples'] if '小猫' not in e['sentence']]; w['collocations'] = [c for c in w['collocations'] if '猫' not in c['collocation']]
    w['exercises'] = [q for q in w['exercises'] if '猫' not in q['stem']] ; w['exercises'].insert(2, choice('collocation', '( ) 需要', ['只', '还', '都', '最'], '只'))
    w = words['过去']  # 动词的意思在二级
    w.pop('senses', None); w.update(definition='n. the past; before')
    w['examples'] = [ex('过去，这里没有地铁，只有公交车。', '过去/guòqù ， 这里/zhèlǐ 没有/méiyǒu 地铁/dìtiě ， 只有/zhǐyǒu 公交车/gōngjiāochē 。', 'In the past, there was no subway here, only buses.')]
    w['collocations'] = [c for c in w['collocations'] if c['collocation'].startswith(('忘记', '了解'))]
    w['exercises'] = [choice('definition', 'the past; before', ['过去', '现在', '以后', '今年'], '过去'), next(q for q in w['exercises'] if q['stem'] == '忘记 ( )'),
                      choice('collocation', '了解 ( )', ['过去', '天气', '现在', '朋友'], '过去'), blank('过 ( q ) ，这里没有地铁，只有公交车。', '去')]
    add_reading(words['得'], 'děi / dé', 'aux. (děi) to have to; must; to need to | v. (dé) to get; to win', 'aux. (děi) to have to | v. (dé) to get',
                ex('她考试得了一百分。', '她/tā 考试/kǎoshì 得/dé 了/le 一百/yìbǎi 分/fēn 。', 'She got a hundred on the exam.'), [col('得 第一', 'come first; win first place')], choice('collocation', '( ) 第一', ['得', '找', '坐', '给'], '得'))
    add_reading(words['干'], 'gàn / gān', 'v. (gàn) to work; to do | adj. (gān) dry', 'v. (gàn) to work; to do | adj. (gān) dry',
                ex('衣服还没干，明天再穿吧。', '衣服/yīfu 还/hái 没/méi 干/gān ， 明天/míngtiān 再/zài 穿/chuān 吧/ba 。', 'The clothes aren’t dry yet. Wear them tomorrow.'), [col('衣服 干 了', 'the clothes are dry')], choice('collocation', '衣服 ( ) 了', ['干', '旧', '坏', '小'], '干'))
    add_reading(words['为'], 'wèi / wéi', 'prep. (wèi) because of; for; for the sake of | v. (wéi) to be; to act as (formal)', 'prep. (wèi) for; because of | v. (wéi) to be; to act as',
                ex('这次考试的时间为两个小时。', '这次/zhècì 考试/kǎoshì 的/de 时间/shíjiān 为/wéi 两/liǎng 个/gè 小时/xiǎoshí 。', 'The time for this exam is two hours.'), [], None)
    add_reading(words['种'], 'zhǒng / zhòng', 'm. (zhǒng) kind; type | v. (zhòng) to plant; to grow', 'm. (zhǒng) kind; type | v. (zhòng) to plant; to grow',
                ex('爷爷喜欢在家里种花。', '爷爷/yéye 喜欢/xǐhuan 在/zài 家里/jiāli 种/zhòng 花/huā 。', 'Grandpa likes growing flowers at home.'), [col('种 花', 'grow flowers')], choice('collocation', '( ) 花', ['种', '买', '画', '送'], '种'))
    add_reading(words['重'], 'zhòng / chóng', 'adj. (zhòng) heavy | adv. (chóng) again; once more', 'adj. (zhòng) heavy | adv. (chóng) again',
                ex('这个字写错了，请重写一遍。', '这个/zhège 字/zì 写/xiě 错/cuò 了/le ， 请/qǐng 重/chóng 写/xiě 一/yí 遍/biàn 。', 'You wrote this character wrong. Please write it again.'), [col('重 写', 'write again; rewrite')], choice('collocation', '( ) 写', ['重', '会', '先', '常'], '重'))
    add_reading(words['空'], 'kōng / kòng', 'adj. (kōng) empty; vacant; unoccupied | n. (kòng) free time', 'adj. (kōng) empty | n. (kòng) free time',
                ex('你明天有空吗？我们去看电影吧。', '你/nǐ 明天/míngtiān 有/yǒu 空/kòng 吗/ma ？ 我们/wǒmen 去/qù 看/kàn 电影/diànyǐng 吧/ba 。', 'Are you free tomorrow? Let’s go see a movie.'), [col('有 空', 'be free; have free time')], choice('collocation', '有 ( )', ['空', '事', '课', '钱'], '空'))
    # 审稿以后的改动（旧句/审稿结果1.json、2.json）
    sentence(words['只'], '没事，我只喝', ('她不喝茶，也不喝咖啡，只喝水。', '她/tā 不/bù 喝/hē 茶/chá ， 也/yě 不/bù 喝/hē 咖啡/kāfēi ， 只/zhǐ 喝/hē 水/shuǐ 。', 'She doesn’t drink tea or coffee. She only drinks water.'), '她不喝茶，也不喝咖啡， ( zh ) 喝水。', '只')
    sentence(words['空'], '那张桌子', ('这个瓶子是空的，里面什么都没有。', '这个/zhège 瓶子/píngzi 是/shì 空/kōng 的/de ， 里面/lǐmiàn 什么/shénme 都/dōu 没有/méiyǒu 。', 'This bottle is empty. There’s nothing in it.'), '这个瓶子是 ( k ) 的，里面什么都没有。', '空')
    sentence(words['为'], '需要我为', ('你找到工作了，我们都为你高兴。', '你/nǐ 找到/zhǎodào 工作/gōngzuò 了/le ， 我们/wǒmen 都/dōu 为/wèi 你/nǐ 高兴/gāoxìng 。', 'You found a job! We’re all so happy for you.'), '你找到工作了，我们都 ( w ) 你高兴。', '为')
    question(words['为'], 'because of; for; to; for the sake of', stem='because of; for; for the sake of')
    fill(words['干'], '你周末', '你周末在家 ( gàn ) 什么？', '干'); question(words['干'], 'to work; to do; to manage', stem='to work; to do')
    sentence(words['聪明'], '哥哥真', ('这个孩子真聪明，什么东西一学就会。', '这个/zhège 孩子/háizi 真/zhēn 聪明/cōngming ， 什么/shénme 东西/dōngxi 一/yì 学/xué 就/jiù 会/huì 。', 'This child is really smart and picks up anything right away.'), '这个孩子真聪 ( m ) ，什么东西一学就会。', '明')
    question(words['哭'], '大 ( )', options=['笑', '喝', '哭', '吃']); next(c for c in words['哭']['collocations'] if '大' in c['collocation'])['translation'] = 'cry hard; sob'
    # 论文原有的几个词，释义没写词性，辨析卡片上空着一行
    for h, d, chars in (('发生', 'v. to happen; to occur; to take place', ('v. to send out; to happen; to develop', 'v. to be born; to grow; to arise')), ('发现', 'v. to discover; to find out; to realize', ('v. to send out; to give off', 'v. to appear; to show')),
                        ('缺点', None, (None, 'n. place; point')), ('孙子', None, ('n. grandson', 'suf. used at the end of many nouns'))):
        if d: words[h]['definition'] = d
        for c, text in zip(words[h]['characters'], chars): c['definition'] = text or c['definition']
    w = words['以为']; w.update(definition='v. to think (mistakenly); to assume'); w['characters'][0]['definition'] = 'v. to use; to take'; w['characters'][1]['definition'] = 'v. to regard as; to consider'
    next(c for c in w['collocations'] if c['collocation'].startswith('还'))['translation'] = 'thought (but it wasn’t so)'
    for e in w['examples']: e['translation'] = e['translation'].replace("'", '’')
    sentence(words['影响'], '我的男朋友', ('你别唱了，会影响孩子睡觉。', '你/nǐ 别/bié 唱/chàng 了/le ， 会/huì 影响/yǐngxiǎng 孩子/háizi 睡觉/shuìjiào 。', 'Stop singing. You’ll disturb the child’s sleep.'), '你别唱了，会影 ( ) 孩子睡觉。', '响')
    words['生意'].update(pinyin='shēngyi'); words['生意'].pop('audio', None); words['号码'].update(definition='n. number (of a phone, room, ID card, etc.)')
    w = words['发展']; w.update(definition='v. to develop; to grow | n. development'); question(w, 'develop ; advance; expand; grow', stem='to develop; to grow')
    w['collocations'] = [col('发展 很快', 'grow fast')] + [c for c in w['collocations'] if not c['collocation'].startswith('城市')]; w['collocations'][1]['translation'] = 'history of development'
    # 旧搭配的英文：有的是另一个意思（方法简单：Simple method），有的首字母大写，和别的不一致
    for h, old, en in (('方法', '注意方法', 'pay attention to the method'), ('方法', '方法简单', 'the method is simple'), ('难过', '别难过', 'don’t be sad'), ('办法', '解决办法', 'solution'),
                       ('降低', '降低到', 'drop to; be lowered to'), ('味道', '味道怎么样', 'how does it taste?'), ('生活', '生活方便了', 'life has become convenient')):
        next(c for c in words[h]['collocations'] if re.sub(r'（[^）]*）|\s', '', c['collocation']).startswith(old))['translation'] = en
    question(words['俩'], 'two (spoken short form of 两个)', options=['俩', '双', '三', '半'])  # 不和「两」放在一起：它也是 two
    next(c for c in words['世界']['collocations'] if c['collocation'].startswith('认识'))['translation'] = 'get to know the world'
    # 课文里的句子离开上文看不懂（他还影响你什么了）；(including)、(not including) 单独看也不好懂
    w = words['除了']; w['definition'] = 'prep. besides; in addition to | prep. except; apart from'; question(w, 'besides; in addition to (including)', stem='besides; in addition to')
    sentence(w, '除了足球', ('除了汉语，他还会说英语。', '除了/chúle 汉语/Hànyǔ ， 他/tā 还/hái 会/huì 说/shuō 英语/Yīngyǔ 。', 'Besides Chinese, he also speaks English.'), '除 ( l ) 汉语，他还会说英语。', '了')
    with_one(words)
    # 填字题用的是另一句、词超了级别的，和例句一起换成新的；搭配题答题前看不到英文的，补上那条搭配
    sentence(words['页'], '如果3分钟', ('今天的作业在书的第十二页。', '今天/jīntiān 的/de 作业/zuòyè 在/zài 书/shū 的/de 第/dì 十二/shí’èr 页/yè 。', 'Today’s homework is on page twelve of the book.'), '今天的作业在书的第十二 ( y ) 。', '页', '每天花')
    sentence(words['印象'], '第一印象', ('他第一次来就帮我们做饭，给我的印象很好。', '他/tā 第一次/dìyīcì 来/lái 就/jiù 帮/bāng 我们/wǒmen 做饭/zuòfàn ， 给/gěi 我/wǒ 的/de 印象/yìnxiàng 很/hěn 好/hǎo 。', 'He helped us cook the first time he came, and he made a good impression on me.'), '他第一次来就帮我们做饭，给我的印 ( ) 很好。', '象', '面试的时候')
    sentence(words['各'], '大家各付', ('我们学校有来自世界各国的学生。', '我们/wǒmen 学校/xuéxiào 有/yǒu 来自/láizì 世界/shìjiè 各/gè 国/guó 的/de 学生/xuésheng 。', 'Our school has students from countries all over the world.'), '我们学校有来自世界 ( g ) 国的学生。', '各', '各方面')
    sentence(words['打针'], '他就怕', ('护士给孩子打针的时候，他哭了。', '护士/hùshi 给/gěi 孩子/háizi 打针/dǎzhēn 的/de 时候/shíhou ， 他/tā 哭/kū 了/le 。', 'The child cried when the nurse gave him a shot.'), '护士给孩子打 ( zh ) 的时候，他哭了。', '针', '明天又')
    w = words['当']; sentence(w, '当他提出', ('当我到家的时候，孩子已经睡着了。', '当/dāng 我/wǒ 到/dào 家/jiā 的/de 时候/shíhou ， 孩子/háizi 已经/yǐjīng 睡着/shuìzháo 了/le 。', 'When I got home, the child was already asleep.'), '( dāng ) 我到家的时候，孩子已经睡着了。', '当')
    w['examples'].insert(0, ex('他大学毕业以后当了老师。', '他/tā 大学/dàxué 毕业/bìyè 以后/yǐhòu 当/dāng 了/le 老师/lǎoshī 。', 'He became a teacher after he graduated from college.')); fill(w, '那个穿西装', '他大学毕业以后 ( d ) 了老师。', '当')
    question(w, 'works as; serve as; be', stem='to work as; to serve as'); question(w, 'just at(at time or place)', stem='when; at the time that'); w['exercises'] = [q for q in w['exercises'] if 'X' not in q['stem']]
    w = words['整理']; w['exercises'].append(blank('周末我常常陪孩子整 ( l ) 房间。', '理'))
    words['深']['collocations'].append(col('深 的 印象', 'a deep impression'))
    words['感觉']['collocations'] += [col('感觉 舒服', 'feel comfortable'), col('感觉 到', 'sense; become aware of')]; question(words['感觉'], 'feel; perceive; become aware of; realize', stem='to feel; to perceive')
    replace_col(words['干净'], '街道 干净', '房间 干净', 'the room is clean', '房间 ( )', ['干净', '安静', '舒服', '漂亮'])
    replace_col(words['可爱'], '多么 可爱', '特别 可爱', 'especially cute', '特别 ( )', ['可爱', '方便', '容易', '便宜'])
    replace_col(words['聪明'], '多么 聪明', '非常 聪明', 'very smart', '非常 ( )', ['聪明', '新鲜', '干净', '安静'])
    replace_col(words['哭'], '哭 鼻子', '哭 起来', 'start crying', '( ) 起来', ['哭', '笑', '坐', '跑'])


def thesis_words(con):
    """论文词库的词：内容照词库现在的（启动时的勘误、录音地址都已经在里面）"""
    own, out = batches.owners(con, 'word'), []
    rows = lambda sql, i, keys: [dict(zip(keys, r)) for r in con.execute(sql, (i,))]
    for h, i in batches.hanzi_map(con).items():
        if i in own or level_of(h) not in (3, 4): continue
        py, d, audio = con.execute('SELECT pinyin, definition, audio FROM word WHERE id=?', (i,)).fetchone()
        qs = [dict(question_type=t, stem=s, options=json.loads(o) if o else [], correct_answer=a) for t, s, o, a in con.execute('SELECT question_type, stem, options_json, correct_answer FROM exercise_item WHERE word_id=? ORDER BY source_deck, source_slide, id', (i,))]
        if h == '以为': qs = [dict(question_type='definition', stem='to think (something that turns out to be wrong)', options=['以为', '知道', '记得', '担心'], correct_answer='以为'),
                             choice('collocation', '一直 ( )', ['以为', '打算', '希望', '了解'], '以为'), blank('我以 ( w ) 他是老师，其实他是医生。', '为')]  # 课件里没有它的题
        out.append(dict(hanzi=h, pinyin=py, definition=d, audio=audio or '', characters=rows('SELECT character, pinyin, definition, audio FROM character WHERE word_id=? ORDER BY id', i, ('character', 'pinyin', 'definition', 'audio')),
                        collocations=rows('SELECT collocation, translation, audio FROM collocation WHERE word_id=? ORDER BY id', i, ('collocation', 'translation', 'audio')),
                        examples=rows('SELECT sentence, pinyin, translation, audio FROM example WHERE word_id=? ORDER BY id', i, ('sentence', 'pinyin', 'translation', 'audio')), exercises=qs))
    return out


# 人工改过的搭配的拼音（新词的在 总装.py 里出）
LINES = {'得第一': '得/dé 第一/dìyī', '衣服干了': '衣服/yīfu 干/gān 了/le', '种花': '种/zhòng 花/huā', '重写': '重/chóng 写/xiě', '有空': '有/yǒu 空/kòng',
         '房间干净': '房间/fángjiān 干净/gānjìng', '特别可爱': '特别/tèbié 可爱/kě’ài', '非常聪明': '非常/fēicháng 聪明/cōngming', '哭起来': '哭/kū 起来/qǐlai', '发展很快': '发展/fāzhǎn 很/hěn 快/kuài', '深的印象': '深/shēn 的/de 印象/yìnxiàng', '感觉舒服': '感觉/gǎnjué 舒服/shūfu', '感觉到': '感觉/gǎnjué 到/dào',
         '一份礼物': '一/yī 份/fèn 礼物/lǐwù', '一双鞋': '一/yī 双/shuāng 鞋/xié', '十公里路': '十/shí 公里/gōnglǐ 路/lù'}
# 「买卖」的意思新大纲标轻声 shēngyi；以前写成 shēngyì（生命力）。所有词条里出现的都改
SHENGYI = ('shēngyì', 'shēngyi')


def record(words, audio):
    """没有录音地址的（换过的例句、改过的读音和搭配）补上地址；audio 为真时把还没有的录出来"""
    import tts
    from step8_audio import AUDIO, Generator, billable, sentence_tokens
    from step8b_option_audio import forced
    g, lines = Generator(), {}

    def one(text, py):
        if ' / ' in py:  # 两个读音各念一遍，中间停一下
            a, b = (re.search('<phoneme.*</phoneme>', forced(text, x))[0] for x in py.split(' / '))
            doc = forced(text, py.split(' / ')[0]).replace(a, f'{a}<break time="500ms"/>{b}')
        elif len(text) == 1 and tts.is_polyphonic(text): doc = forced(text, py)
        else: return g.add([(text, py)])
        name = tts.file_name(doc); g.jobs[name] = doc
        return '/api/audio/' + name

    known = {**read(M / '搭配拼音.json')['collocations'], **read(OUT / '搭配拼音.json')}
    for w in words.values():
        for c in w['collocations']:
            key = re.sub(r'（[^）]*）|\s', '', c['collocation'])
            if '生意' in key: LINES.setdefault(key, known[key].replace(*SHENGYI)); c.pop('audio', None)
        for e in w['examples']:
            if SHENGYI[0] in e['pinyin'] and '生意' in e['sentence']: e['pinyin'] = e['pinyin'].replace(*SHENGYI); e.pop('audio', None)
        if not w.get('audio'): w['audio'] = one(w['hanzi'], w['pinyin'])
        for c in w['characters']:
            if not c.get('audio'): c['audio'] = one(c['character'], c['pinyin'])
        for c in w['collocations']:
            key = re.sub(r'（[^）]*）|\s', '', c['collocation'])
            if key in LINES: lines[key] = tidy_line(LINES[key])
            elif not c.get('audio') and key[0] == '一' and key[1:] in known: lines[key] = tidy_line('一/yī ' + known[key[1:]])
            elif not c.get('audio') and key.replace('一', '', 1) in known: lines[key] = tidy_line(known[key.replace('一', '', 1)].replace(w['hanzi'] + '/', '一/yī ' + w['hanzi'] + '/', 1))
            if not c.get('audio'): c['audio'] = g.add(sentence_tokens(key, lines[key]))
        for e in w['examples']:
            if not e.get('audio'): e['audio'] = g.add(sentence_tokens(e['sentence'], e['pinyin'].replace('’', "'")))
    todo = {n: d for n, d in g.jobs.items() if not (AUDIO / n).exists()}
    print('audio files', len(g.jobs), 'new', len(todo), 'billable characters', sum(map(billable, todo.values())))
    if audio: g.run()
    return lines


def main(db, audio):
    if not OLD.exists():
        for l in (3, 4): shutil.copytree(M / f'hsk{l}', OLD / f'hsk{l}')
    con = sqlite3.connect(f'file:{db}?mode=ro', uri=True); report = collections.OrderedDict()
    olds = {l: [read(f) for f in sorted((OLD / f'hsk{l}').glob('第*.json'))] for l in (3, 4)}
    # 论文词库先有的词（以为……），批次里的那份一直没有导入，照词库里的
    known, own = batches.hanzi_map(con), batches.owners(con, 'word'); skipped = []
    for l in (3, 4):
        for b in olds[l]:
            mine = [w for w in b['words'] if own.get(known.get(w['hanzi'])) == batches.owner_name(l, b['batch'])]
            skipped += [w['hanzi'] for w in b['words'] if w not in mine]; b['words'] = mine
    print('kept the thesis version of', skipped)
    thesis = thesis_words(con)
    for l in (3, 4): olds[l].append(dict(batch='论文词', status=STATUS, words=[w for w in thesis if level_of(w['hanzi']) == l], confusable_pairs=[]))
    gone = []
    for l in (3, 4):
        for b in olds[l]:
            gone += [w['hanzi'] for w in b['words'] if level_of(w['hanzi']) not in (3, 4) or w['hanzi'] in 旧句.REWRITTEN]
            b['words'] = [w for w in b['words'] if level_of(w['hanzi']) in (3, 4) and w['hanzi'] not in 旧句.REWRITTEN]
    words = {}
    for l in (3, 4):
        for b in olds[l]:
            for w in b['words']: assert w['hanzi'] not in words, w['hanzi']; words[w['hanzi']] = w
    # 换例句
    changed = []
    for f in sorted((HERE / '旧句').glob('*/素材.json')):
        for x in read(f)['items']:
            w = words[x['word']]; k = [i for i, e in enumerate(w['examples']) if e['sentence'] == x['old']]
            assert len(k) == 1, (x['word'], x['old']); w['examples'][k[0]] = dict(x['example']); w.pop('senses', None); changed.append([x['word'], x['old'], x['example']['sentence']])
            if x['fill']:
                stems = [i for i, q in enumerate(w['exercises']) if q['question_type'] == 'fill_word' and q['stem'] in x['old_fill']]
                assert stems, (x['word'], x['old_fill']); w['exercises'][stems[0]] = dict(x['fill'])
                w['exercises'] = [q for i, q in enumerate(w['exercises']) if i not in stems[1:]]
    by_hand(words)
    # 新词
    done = {w['hanzi']: w for w in read(OUT / '素材.json')['words']}; new = {3: [], 4: []}
    for f in sorted((HERE / '批次').glob('*/素材.json')):
        l = 3 if '三' in f.parent.name else 4
        groups = {l: read(f)['words']} if '级' in f.parent.name else {k: [w for w in read(f)['words'] if w['hsk_level'] == k] for k in (3, 4)}
        for k, ws in groups.items():
            assert all(w['hsk_level'] == k for w in ws)
            new[k].append(dict(batch=f'新大纲{len(new[k]) + 1:02d}', status=STATUS, words=[{a: b for a, b in done[w['hanzi']].items() if a not in ('compared', 'note', 'complexity')} for w in ws], confusable_pairs=[]))
    for l in (3, 4):
        for b in new[l]:
            for w in b['words']: assert w['hanzi'] not in words, w['hanzi']; words[w['hanzi']] = w
    measure_words(words)
    level = {h: level_of(h) for h in words}
    assert all(v in (3, 4) for v in level.values())
    beginners = {w['hanzi'] for w in read(M / 'hsk12/素材.json')['words']}
    # 辨析：word1 是后学的那个；word2 在一、二级的，指一、二级那一行（word2_level 说的就是它在哪一级）
    pairs = collections.Counter(); lost = []
    extra = read(HERE / '辨析/成品.json') if (HERE / '辨析/成品.json').exists() else []
    home = {w['hanzi']: b for l in (3, 4) for b in olds[l] + new[l] for w in b['words']}
    for l in (3, 4):
        for b in olds[l]:
            keep, b['confusable_pairs'] = b['confusable_pairs'], []
            for p in keep:
                a, z = p['word1'], p['word2']
                if (a, z) in DROP_PAIRS: pairs['dropped'] += 1; lost.append((a, z)); continue
                la, lz = level.get(a), level.get(z) if z not in 旧句.REWRITTEN else None
                if la is None or lz is not None and lz > la: a, z, la, lz = z, a, lz, la; p.update(word1=a, word2=z); pairs['turned round'] += 1; print('TURNED', a, z)
                if la is None or lz is None and z not in beginners: pairs['dropped'] += 1; lost.append((a, z)); continue
                p['word2_level'] = lz or 旧句.LEVEL[z]; pairs['kept'] += 1; b['confusable_pairs'].append(p)
    for p in extra:
        a, z = p['word1'], p['word2']; assert a in level and (z in level or z in beginners), (a, z)
        assert p['word2_level'] <= level[a]; home[a]['confusable_pairs'].append(p); pairs['new'] += 1
    # 所有搭配的拼音：线上已有的，加上新词的、改过的
    lines = {**read(M / '搭配拼音.json')['collocations'], **read(OUT / '搭配拼音.json'), **record(words, audio)}
    for l in (3, 4):
        folder = OUT / f'hsk{l}'
        shutil.rmtree(folder, ignore_errors=True); folder.mkdir(parents=True)
        # 词的级别照新大纲：同一个批次文件里可以有两级的词，导入后由词频分级表写级别
        for b in olds[l] + new[l]:
            if b['words'] or b['confusable_pairs']: (folder / f"{b['batch']}.json").write_text(json.dumps(b, ensure_ascii=False, indent=1))
    report.update(words=collections.Counter(level.values()), removed=gone, sentences_changed=changed, pairs=pairs, pairs_dropped=lost, level=level)
    (HERE / '并入报告.json').write_text(json.dumps(report, ensure_ascii=False, indent=0))
    (OUT / '搭配拼音-全部.json').write_text(json.dumps({**read(M / '搭配拼音.json'), 'collocations': lines}, ensure_ascii=False, indent=1))
    print('words', dict(report['words']), 'removed', len(gone), 'sentences changed', len(changed), 'pairs', dict(pairs), lost)


if __name__ == '__main__': main(sys.argv[1], '--audio' in sys.argv)
