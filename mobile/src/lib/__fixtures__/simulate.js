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

/** 第 i 笔写到 part（0 到 1）抬了一下，再接着写：接的地方往前跳了 along（负的是退回去重一段），偏了 aside */
const lift = (strokes, i, part, along = 0, aside = 0) => {
  const stroke = strokes[i];
  const steps = stroke.slice(1).map((p, k) => Math.hypot(p[0] - stroke[k][0], p[1] - stroke[k][1]));
  const total = steps.reduce((a, b) => a + b, 0);
  const upTo = far => {
    let k = 0, gone = 0;
    while (k < steps.length - 1 && gone + steps[k] < far) gone += steps[k++];
    const t = Math.min(1, Math.max(0, (far - gone) / (steps[k] || 1)));
    return { k, at: [stroke[k][0] + (stroke[k + 1][0] - stroke[k][0]) * t, stroke[k][1] + (stroke[k + 1][1] - stroke[k][1]) * t] };
  };
  const [off, on] = [upTo(total * part), upTo(Math.min(total * 0.98, Math.max(0, total * part + along)))];
  const [from, to] = [stroke[on.k], stroke[on.k + 1]];
  const step = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const [dx, dy] = [-(to[1] - from[1]) / step * aside, (to[0] - from[0]) / step * aside];
  return [...strokes.slice(0, i), [...stroke.slice(0, off.k + 1), off.at], [on.at, ...stroke.slice(on.k + 1)].map(([x, y]) => [x + dx, y + dy]), ...strokes.slice(i + 1)];
};

module.exports = { LEVELS, random, vary, turn, lift };
