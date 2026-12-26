// 按字取笔画数据：打包子集（hanziIndex）→ 本地缓存（AsyncStorage）→ 网站下载并缓存。
// 下载失败抛错，调用方（手写判分、笔顺动画）回退或静默。
import { getLocal, setLocal } from './storage';
import type { CharacterData } from './handwriting';
import { bundledHanzi } from './hanziIndex';
import { fetchWithTimeout } from './fetchWithTimeout';

// 与网站同域名（Flask 的 CORS 已放行），按需下载没打包的字
const DOWNLOAD_BASE = 'https://learnchinese.kzwbelieve.top/hanzi-data';
const CACHE_PREFIX = 'hanziData:';

const cache = new Map<string, Promise<CharacterData>>();

/** 取回来的是不是完整的笔画数据：不完整的（{}、没有 medians、一笔只有一个点）画不出来也判不了，当成没取到 */
const isCharacterData = (data: unknown): data is CharacterData => {
  const { strokes, medians } = (data ?? {}) as Partial<CharacterData>;
  return Array.isArray(strokes) && Array.isArray(medians) && medians.length > 0 && strokes.length === medians.length
    && strokes.every(outline => typeof outline === 'string' && outline.length > 0)
    && medians.every(stroke => Array.isArray(stroke) && stroke.length > 1 && stroke.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])));
};

const readCache = async (char: string): Promise<CharacterData | null> => {
  const raw = await getLocal(CACHE_PREFIX + char);
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(raw);
    return isCharacterData(data) ? data : null;
  } catch {
    return null;
  }
};

const writeCache = async (char: string, data: CharacterData) => {
  await setLocal(CACHE_PREFIX + char, JSON.stringify(data));
};

const downloadFromWeb = async (char: string): Promise<CharacterData> => {
  // 有时限：弱网下挂住的话，判分一直等、退不回打字输入（失败后缓存会删掉，下次再下）
  const resp = await fetchWithTimeout(`${DOWNLOAD_BASE}/${encodeURIComponent(char)}.json`, { credentials: 'omit' });
  if (!resp.ok) throw new Error(`no stroke data for ${char}`);
  const data: unknown = await resp.json();
  // 坏的不存进本机：存了就一直用坏的
  if (!isCharacterData(data)) throw new Error(`no stroke data for ${char}`);
  await writeCache(char, data);
  return data;
};

export const loadCharacterData = (char: string): Promise<CharacterData> => {
  if (!cache.has(char)) {
    const request = (async () => {
      // 1. 打包子集（离线可用）
      if (bundledHanzi[char]) return bundledHanzi[char];
      // 2. 本地缓存（此前下载过的字）
      const cached = await readCache(char);
      if (cached) return cached;
      // 3. 网站下载并缓存
      return downloadFromWeb(char);
    })();
    request.catch(() => cache.delete(char));
    cache.set(char, request);
  }
  return cache.get(char)!;
};
