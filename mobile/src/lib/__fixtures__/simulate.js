// 网页版 tests/handwriting/simulate.js 里单元测试用到的几样（那边还有整份评估用的），改动两边要一起改。
// 模拟真人写字：照标准笔画写，每一笔随机转一点、缩放一点、挪一点、加点抖动，起笔离上一笔收笔近时一定概率连成一笔
/** 同一个种子每次出来的都一样 */
const random = seed => {
  let state = seed % 2147483646 + 1;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
};

/** 工整、一般、潦草：旋转度数、缩放、平移、抖动（1024 见方）、连笔概率 */
const LEVELS = {
  neat: { rot: 4, scale: 0.08, shift: 20, noise: 4, join: 0.1 },
  normal: { rot: 8, scale: 0.15, shift: 40, noise: 8, join: 0.5 },
  sloppy: { rot: 12, scale: 0.25, shift: 70, noise: 12, join: 0.6 },
};

const vary = (strokes, { rot, scale, shift, noise, join }, rand) => {
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  const out = strokes.map(s => {
    const cx = s.reduce((a, p) => a + p[0], 0) / s.length, cy = s.reduce((a, p) => a + p[1], 0) / s.length;
    const r = (rand() * 2 - 1) * rot * Math.PI / 180, k = 1 + (rand() * 2 - 1) * scale;
    const dx = (rand() * 2 - 1) * shift, dy = (rand() * 2 - 1) * shift;
    return s.map(([x, y]) => {
      const X = (x - cx) * k, Y = (y - cy) * k;
      return [cx + X * Math.cos(r) - Y * Math.sin(r) + dx + gauss() * noise, cy + X * Math.sin(r) + Y * Math.cos(r) + dy + gauss() * noise];
    });
  });
  const joined = [out[0]];
  for (let i = 1; i < out.length; i++) {
    const prev = joined[joined.length - 1], e = prev[prev.length - 1], st = out[i][0];
    if (Math.hypot(e[0] - st[0], e[1] - st[1]) < 300 && rand() < join) joined[joined.length - 1] = [...prev, ...out[i]];
    else joined.push(out[i]);
  }
  return joined;
};

const turn = (strokes, degrees, wide, tall) => {
  const cos = Math.cos(degrees * Math.PI / 180), sin = Math.sin(degrees * Math.PI / 180);
  return strokes.map(s => s.map(([x, y]) => {
    const X = (x - 512) * wide, Y = (y - 512) * tall;
    return [512 + X * cos - Y * sin, 512 + X * sin + Y * cos];
  }));
};

module.exports = { LEVELS, random, vary, turn };
