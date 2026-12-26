"""一、二级词页的图片：把选定的真实照片和 AI 画的图压成网页用的大小，写出清单。

- 真实照片在 2_加工结果/一二级/配图/ 和其中的 第二批/<组>/（各有一份 清单.csv），都是 CC0 或公共领域的，来源、作者、许可一条条记在 data/word_photos.json 里；
- 真实照片难找的词（笑、累、疼、家人）由 Gemini 画，在 配图/Gemini生成/，清单里标着 ai。
用法：.venv/bin/python 工具/一二级/配图.py        # 写 public/word-photos/*.webp 和 data/word_photos.json
文件名是内容指纹，换了照片名字就变；不再用的旧文件一起删掉。
"""
import csv
import hashlib
import io
import json
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / '学习资料制作/2_加工结果/一二级/配图'
PHOTOS = ROOT / 'public/word-photos'
MANIFEST = ROOT / 'data/word_photos.json'
# 页面上最大 128px，三倍屏
SIDE = 384
# 真实照片挑了又不用的，和原因
LEFT_OUT = {
    '包': '释义第一条是「包（饺子）」，照片是个包，第一眼还会想成书包',
    '看病': '画面是听诊器贴在胸口，看不出是去看医生',
    '女孩儿': '只拍到孩子的下半身，不合适',
    '男孩儿': '孩子的背影，第一眼看到的是书包',
    '元': '来源页打不开，没能亲自核对许可',
    '今天': '公共领域的依据只在美国成立',
    '年': '第一眼看到的是平板电脑',
    '下午': '只看得到椅子和光，看不出是下午',
    '饭': '画面是汤面，看不到米饭',
    '早饭': '白粥认不出是早饭，改用 Gemini 画的豆浆油条',
    # 逐张检查以后撤的（2026-12-26，由没参与挑图的人看）
    '早上': '拍的是日落，换成「早」那张日出的街道',
    '晚': '意思是「迟」，路灯和月亮会记成「夜里」',
    '日': '「25 December」加红彩带，第一眼是圣诞节',
    '送': '捂着脸的人占了大半，礼物很小，换成 Gemini 给「谢谢」画的那张递礼物',
    '好看': '背对着走路的人，像「走路」',
    '漂亮': '第一眼是「花」，这批词里就有「花」',
    '玩': '主体是虚的，小图认不出',
    '票': '英国火车票，字和铁路标志都看得清',
    '上午': '说成下午也成立',
    '高': '换成「白天」那张，一座楼明显高出一大截',
    '公司': '一间空会议室，会记成「开会」',
    '间': '主体是餐桌，和「房间」分不开',
}
# 这张图其实更像另一个词：文件名 → 用在哪个词上
MOVED = {'早': '早上', '白天': '高', '天': '晴', '晴': '天', '谢谢': '送'}
# 同一个词前后两批都有的，用后面那张
REPLACED = {('足球', '第一批')}
# 只要其中一块：左、上、边长，按 384 见方算
CROP = {'爸爸': (85, 20, 250)}
# 照片上的小商标，抹掉：词 → 几块 (左, 上, 右, 下)，按 480 见方算
SMUDGE = {'足球': [(250, 352, 290, 384)], '东西': [(278, 392, 303, 402), (276, 446, 306, 454), (360, 449, 391, 457), (318, 402, 358, 412), (318, 432, 358, 446)]}


def photographs():
    """选定的真实照片：(词, 文件, 来源, 作者, 许可)"""
    for folder in [SOURCE, *sorted((SOURCE / '第二批').glob('*'))]:
        batch = '第一批' if folder == SOURCE else folder.name
        if (folder / '清单.csv').exists():
            with open(folder / '清单.csv', encoding='utf-8-sig') as f:
                for row in csv.DictReader(f):
                    word = row['词']
                    # 挪到别的词上的，看的是挪过去那个词
                    if row['图片文件'] and (word in MOVED or word not in LEFT_OUT) and (word, batch) not in REPLACED:
                        name = Path(row['图片文件']).name
                        yield MOVED.get(word, word), folder / '图' / name, row['来源网页'], row['作者'], row['许可']


def packed(word, path):
    image = Image.open(path).convert('RGB')
    assert image.width == image.height, word
    if path.stem in CROP:
        left, top, side = (round(n * image.width / 384) for n in CROP[path.stem])
        image = image.crop((left, top, left + side, top + side))
    for box in SMUDGE.get(word, []):
        image.paste(image.crop(box).filter(ImageFilter.MedianFilter(21)), box)
    out = io.BytesIO()
    image.resize((SIDE, SIDE), Image.LANCZOS).save(out, 'WEBP', quality=78, method=6)
    return out.getvalue()


def main():
    PHOTOS.mkdir(parents=True, exist_ok=True)
    photos = {}

    def add(word, path, **about):
        assert word not in photos, f'{word} 有两张图'
        data = packed(word, path)
        name = hashlib.md5(data).hexdigest()[:12] + '.webp'
        (PHOTOS / name).write_bytes(data)
        photos[word] = {'file': name, **about}

    for word, path, source, author, license_ in photographs():
        add(word, path, source=source, author=author, license=license_)
    for path in sorted((SOURCE / 'Gemini生成').glob('*.jpg')):
        add(MOVED.get(path.stem, path.stem), path, ai='gemini-nano-banana-3')
    kept = {photo['file'] for photo in photos.values()}
    assert len(kept) == len(photos), '两个词用了同一张图'
    for old in PHOTOS.glob('*.webp'):
        if old.name not in kept:
            old.unlink()
    MANIFEST.write_text(json.dumps({'photos': photos}, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    sizes = [(PHOTOS / name).stat().st_size for name in kept]
    print(len(photos), 'pictures,', sum('ai' in photo for photo in photos.values()), 'drawn by AI,', sum(sizes) // 1024, 'KB; largest', max(sizes) // 1024, 'KB')


if __name__ == '__main__':
    main()
