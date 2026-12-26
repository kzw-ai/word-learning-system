"""一、二级词页的照片：照 2_加工结果/一二级/配图/清单.csv 把选定的照片压成网页用的大小，写出清单。

照片都是 CC0 或公共领域的，来源、作者、许可一条条记在 data/word_photos.json 里。
用法：.venv/bin/python 工具/一二级/配图.py        # 写 public/word-photos/*.webp 和 data/word_photos.json
文件名是内容指纹，换了照片名字就变；不再用的旧文件一起删掉。
"""
import csv
import hashlib
import io
import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / '学习资料制作/2_加工结果/一二级/配图'
PHOTOS = ROOT / 'public/word-photos'
MANIFEST = ROOT / 'data/word_photos.json'
# 页面上最大 128px，三倍屏
SIDE = 384
# 挑了又不用的，和原因
LEFT_OUT = {
    '包': '释义第一条是「包（饺子）」，照片是个包，第一眼还会想成书包',
    '看病': '画面是听诊器贴在胸口，看不出是去看医生',
    '女孩儿': '只拍到孩子的下半身，不合适',
    '男孩儿': '孩子的背影，第一眼看到的是书包',
}


def main():
    with open(SOURCE / '清单.csv', encoding='utf-8-sig') as f:
        rows = [row for row in csv.DictReader(f) if row['图片文件'] and row['词'] not in LEFT_OUT]
    assert len({row['词'] for row in rows}) == len(rows), '同一个词有两张照片'
    PHOTOS.mkdir(parents=True, exist_ok=True)
    photos = {}
    for row in rows:
        image = Image.open(SOURCE / row['图片文件']).convert('RGB')
        assert image.width == image.height, row['词']
        packed = io.BytesIO()
        image.resize((SIDE, SIDE), Image.LANCZOS).save(packed, 'WEBP', quality=78, method=6)
        name = hashlib.md5(packed.getvalue()).hexdigest()[:12] + '.webp'
        (PHOTOS / name).write_bytes(packed.getvalue())
        photos[row['词']] = {'file': name, 'source': row['来源网页'], 'author': row['作者'], 'license': row['许可']}
    kept = {photo['file'] for photo in photos.values()}
    for old in PHOTOS.glob('*.webp'):
        if old.name not in kept:
            old.unlink()
    MANIFEST.write_text(json.dumps({'photos': photos}, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(len(photos), 'photos,', sum((PHOTOS / name).stat().st_size for name in kept) // 1024, 'KB; largest', max((PHOTOS / name).stat().st_size for name in kept) // 1024, 'KB')


if __name__ == '__main__':
    main()
