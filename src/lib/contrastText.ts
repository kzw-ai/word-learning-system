/**
 * 辨析讲解的素材是整段文字，格式固定（75 对都一样）。这里拆成一条一条的，页面按条排版：中文、英文、说明各占一行。
 * 拆不开的（以后素材改了写法）原样当一段话显示，不丢内容。网页和 App 各有一份，内容相同
 */
export interface MarkedLine {
  right: boolean;
  /** 错句或正确的句子、搭配 */
  chinese: string;
  /** 错句改对以后的句子 */
  fixed?: string;
  english?: string;
  note?: string;
}

const lines = (text: string | null | undefined): string[] => (text ?? '').split('\n').map(line => line.trim()).filter(Boolean);

/** 例句：「✓ 中文 (英文) 说明」「✗ 错句 → 改句 (英文) 说明」，一行一句 */
export const parseExample = (line: string): MarkedLine | null => {
  const m = /^([✓✔✗✘])\s*([^→(]+?)(?:\s*→\s*([^(]+?))?\s*\(((?:[^()]|\([^()]*\))*)\)\s*(.*)$/.exec(line);
  if (!m) return null;
  return { right: /[✓✔]/.test(m[1]), chinese: m[2], fixed: m[3], english: m[4], note: m[5] || undefined };
};

export const parseExamples = (text: string | null | undefined) => lines(text).map(line => ({ line, example: parseExample(line) }));

/** 搭配：「· 发生事故 ✓ (an accident happens) / 发现事故 ✓ (discover an accident)」，一行里两条 */
export const parsePhrases = (line: string): MarkedLine[] | null => {
  // 英文里也有斜线（「need to consider / should consider」）：没有对错号的一段接回前一条
  const pieces: string[] = [];
  line.replace(/^·\s*/, '').split(/\s+\/\s+/).forEach(piece => {
    if (pieces.length > 0 && !/[✓✔✗✘]/.test(piece)) pieces[pieces.length - 1] += ` / ${piece}`;
    else pieces.push(piece);
  });
  const found = pieces.map((piece): MarkedLine | null => {
    const m = /^([^✓✔✗✘]+?)\s*([✓✔✗✘])\s*([^✓✔✗✘]*)$/.exec(piece);
    if (!m) return null;
    const english = /^\((.*)\)$/.exec(m[3])?.[1] ?? m[3];
    return { right: /[✓✔]/.test(m[2]), chinese: m[1], english: english || undefined };
  });
  return found.length > 0 && found.every(Boolean) ? (found as MarkedLine[]) : null;
};

/**
 * 「The difference」分成讲解和搭配两块。第一行「出现 chūxiàn = to appear…; 发生 fāshēng = to happen…」是两个词的释义，
 * 上面的两张词卡已经写着，不再重复
 */
export const splitDifference = (text: string | null | undefined) => {
  const all = lines(text);
  const body = /^\S+ .+ = .+; \S+ .+ = /.test(all[0] ?? '') && all.length > 1 ? all.slice(1) : all;
  const at = body.findIndex(line => /^Collocations[:：]$/.test(line));
  if (at < 0) return { points: body, phrases: [] };
  const rows = body.slice(at + 1).map(parsePhrases);
  // 有一行拆不开就整块照原样显示
  if (rows.some(row => !row)) return { points: body, phrases: [] };
  return { points: body.slice(0, at), phrases: rows as MarkedLine[][] };
};
