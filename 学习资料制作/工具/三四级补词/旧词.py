"""把词库里已有的词导出成 旧词.json：词、级别、释义、例句。查重、比近义都读它：只读素材文件会漏掉论文那批词。旧词.py <词库副本.db>"""
import json
import sqlite3
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / '2_加工结果/三四级补词/旧词.json'
con = sqlite3.connect(f'file:{sys.argv[1]}?mode=ro', uri=True)
rows = con.execute("SELECT w.id,(SELECT group_concat(c.character,'') FROM (SELECT character FROM character WHERE word_id=w.id ORDER BY id) c),w.hsk_level,w.definition FROM word w").fetchall()
said = {}
for wid, s in con.execute('SELECT word_id,sentence FROM example ORDER BY id'):
    said.setdefault(wid, []).append(s)
data = [dict(word=w, level=lv, definition=d, examples=said.get(i, [])) for i, w, lv, d in rows if w]
OUT.write_text(json.dumps(data, ensure_ascii=False, indent=0))
print(len(data), 'words', sum(len(x['examples']) for x in data), 'sentences; no level', sum(x['level'] is None for x in data))
