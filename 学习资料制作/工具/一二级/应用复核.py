"""python3 应用复核.py 复核2 …   把复核意见按词所在的批次并进 审稿/手工改动.json，再套用、重新核对"""
import glob, json, subprocess, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'
home = {d['w']: Path(f).parent.name for f in glob.glob(str(HERE / '批次/第*/初稿.json')) for d in json.load(open(f))['words']}
p = HERE / '审稿/手工改动.json'; H = json.loads(p.read_text()); touched = set()
for name in sys.argv[1:]:
    for x in json.loads((HERE / f'审稿/{name}-审稿.json').read_text()):
        b = home[x['w']]; touched.add(b); mine = H.setdefault(b, {}).setdefault(x['w'], {})
        for k, v in ({x['field']: x['new']} if not isinstance(x['new'], dict) else x['new']).items(): mine[k] = v
        if isinstance(x['also'], dict): mine.update(x['also'])
        elif x['also']: print('ALSO', x['w'], x['field'], x['also'])
        print(name, b, x['w'], x['field'], x['level'], '|', x['problem'][:110], '| NEW', x['new'])
p.write_text(json.dumps(H, ensure_ascii=False, indent=1))
b = sorted(touched)
subprocess.run([sys.executable, '应用审稿.py', '--write', *b], stdout=subprocess.DEVNULL, check=True, cwd=CODE)
print(subprocess.run([sys.executable, '组装.py', *b], capture_output=True, text=True, cwd=CODE).stdout and '')
r = subprocess.run([sys.executable, '组装.py', *b], capture_output=True, text=True, cwd=CODE).stdout
print('\n'.join(l for l in r.split('\n') if 'PROBLEM' in l or 'problems' in l))
