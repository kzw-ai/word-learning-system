"""同一个字的释义统一成一种说法；意思确实不同的词分开写。总装.py 用 unified(字, 读音, 词, 初稿写的)。"""
DEFAULT = {
    '人': 'n. person; people', '女': 'adj. female; woman', '好': 'adj. good; fine', '日': 'n. sun; day', '是': 'v. to be', '不': 'adv. not; no',
    '么': 'suffix (in 什么, 怎么, 这么)', '字': 'n. written character', '名': 'n. name', '那': 'pron. that', '们': 'suffix more than one (used for people)',
    '有': 'v. to have; there is', '个': 'measure word for people and many things', '大': 'adj. big; large', '小': 'adj. small; little', '见': 'v. to see; to meet',
    '多': 'adj. many; much', '说': 'v. to speak; to say', '还': 'adv. still; also', '里': 'n. in; inside', '家': 'n. home; family', '没': 'adv. not; not have',
    '今': 'n. this; now (in 今天, 今年)', '做': 'v. to do; to make', '汉': 'n. Chinese (in 汉语, 汉字)', '可': 'modal verb can; may (in 可以, 可能)',
    '怎': 'pron. how (in 怎么)', '朋': 'n. friend (in 朋友)', '学': 'v. to learn; to study', '期': 'n. a period of time', '事': 'n. matter; thing to do',
    '影': 'n. shadow; film', '话': 'n. words; speech', '商': 'n. trade; business', '公': 'adj. public; shared', '出': 'v. to go out; to come out',
    '些': 'measure word for a small number or amount: some',
    '错': 'adj. wrong; bad', '门': 'n. door; gate', '进': 'v. to go in; to enter',
}
ONLY = {  # 字 → {词: 说法}；一个词单独成条的保留它自己的意思
    '好': {**{k: 'adj. good; nice to (in 好听, 好看, 好吃)' for k in ('好吃', '好看', '好听', '好玩儿')}, '爱好': 'v. to like (doing something)'},  # 爱好 读 hào
    '们': {'它们': 'suffix more than one'},
    '个': {'个子': 'n. a person’s height (in 个子)'},
    '小': {k: 'adj. small; young' for k in ('小学', '小学生', '小朋友', '小孩儿', '小时候', '从小')},
    '见': {k: 'v. to see | v. shows a result (in 听见, 看见)' for k in ('看见', '听见')},
    '里': {k: 'n. in; inside (in 这里, 那里, 哪里: place)' for k in ('这里', '那里', '哪里')},
    '上': {**{k: 'n. time of day (in 早上, 晚上) | n. up; on' for k in ('早上', '晚上')}, **{k: 'v. to go to (class, work, school) | n. up; on' for k in ('上课', '上班', '上学')},
          **{k: 'n. on; up' for k in ('网上', '路上', '上面')}},
    '中': {k: 'n. China (in 中国, 中文); middle' for k in ('中国', '中文')},
    '间': {k: 'n. room | measure word for rooms' for k in ('房间', '洗手间')},
    '学': {k: 'n. school (in 大学, 小学) | v. to study' for k in ('大学', '小学', '中学', '开学')},
    '晚': {k: 'n. evening | adj. late' for k in ('晚上', '晚饭')},
    '得': {k: 'v. to get (no meaning of its own in 觉得, 记得)' for k in ('觉得', '记得')},
    '开': {k: 'v. to begin; to open' for k in ('开始', '开学')},
    '机': {k: 'n. machine; plane (in 飞机, 机票)' for k in ('飞机', '机票', '机场')},
    '面': {k: 'n. side (in 里面, 上面, 外面)' for k in ('里面', '上面', '外面')},
    '过': {k: 'v. to go past; to pass' for k in ('过去', '过来')},
}


def unified(ch, word, mine):
    if ch == word:
        return mine
    return ONLY.get(ch, {}).get(word) or DEFAULT.get(ch) or mine
