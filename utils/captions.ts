// 字幕の解析と、2言語の字幕の時間合わせ。DOMに依存しない。
import type { Cue, Track } from './types';

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

function finish(cues: Cue[]): Cue[] {
  cues.sort((a, b) => a.start - b.start);
  const out: Cue[] = [];
  for (const c of cues) {
    const prev = out[out.length - 1];
    if (prev && prev.start === c.start) {
      prev.text = clean(prev.text + ' ' + c.text);
      prev.end = Math.max(prev.end, c.end);
    } else out.push({ ...c });
  }
  out.forEach((c, i) => { const next = out[i + 1]; if (next) c.end = Math.min(c.end, next.start); });
  return out;
}

interface Json3Event { tStartMs: number; dDurationMs?: number; aAppend?: number; segs?: { utf8?: string }[] }

// YouTubeのjson3形式。時刻は秒に直す。
export function parseJson3(data: { events?: Json3Event[] }): Cue[] {
  const cues: Cue[] = [];
  for (const e of data?.events ?? []) {
    if (!e.segs || e.aAppend) continue;
    const text = clean(e.segs.map((s) => s.utf8 ?? '').join(''));
    if (text) cues.push({ start: e.tStartMs / 1000, end: (e.tStartMs + (e.dDurationMs ?? 2000)) / 1000, text });
  }
  return finish(cues);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' };
const decode = (s: string) => s.replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
  .replace(/&(\w+);/g, (all, n: string) => ENTITIES[n] ?? all);
const vttTime = (s: string) => s.split(':').reduce((acc, p) => acc * 60 + parseFloat(p), 0);

export function parseVtt(src: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of src.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const m = lines[i]!.match(/([\d:.]+)\s*-->\s*([\d:.]+)/);
    if (!m) continue;
    const text = clean(decode(lines.slice(i + 1).join(' ').replace(/<[^>]*>/g, '')));
    if (text) cues.push({ start: vttTime(m[1]!), end: vttTime(m[2]!), text });
  }
  return finish(cues);
}

// NetflixのDFXP/TTML形式。begin/end か begin/dur、tickRate指定にも対応する。
export function parseTtml(src: string): Cue[] {
  const tickRate = Number(src.match(/tickRate="(\d+)"/)?.[1] ?? 0);
  const time = (v: string | undefined): number => {
    if (!v) return NaN;
    if (v.includes(':')) return vttTime(v.replace(',', '.'));
    const m = v.match(/^([\d.]+)(ms|s|m|h|t|f)?$/);
    if (!m) return NaN;
    const n = parseFloat(m[1]!);
    const table: Record<string, number> = { ms: n / 1000, s: n, m: n * 60, h: n * 3600, t: tickRate ? n / tickRate : NaN, f: NaN };
    return table[m[2] ?? 's'] ?? NaN;
  };
  const cues: Cue[] = [];
  for (const m of src.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/g)) {
    const attr = (name: string) => m[1]!.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
    const start = time(attr('begin'));
    const end = attr('end') ? time(attr('end')) : start + time(attr('dur'));
    const text = clean(decode(m[2]!.replace(/<br\b[^>]*\/?>/g, ' ').replace(/<[^>]*>/g, '')));
    if (text && Number.isFinite(start) && Number.isFinite(end) && end > start) cues.push({ start, end, text });
  }
  return finish(cues);
}

// 形式を中身から判別する。Netflixは要求した形式と違うものを返すことがある。
export function parseCaptions(body: string): Cue[] {
  const head = body.slice(0, 512).trimStart();
  if (head.startsWith('WEBVTT') || head.includes('-->')) return parseVtt(body);
  if (head.startsWith('<')) return parseTtml(body);
  if (head.startsWith('{')) return parseJson3(JSON.parse(body));
  return [];
}

// 自動生成字幕は細切れなので、文の切れ目か一定の長さまでつなげる。
export function mergeShort(cues: Cue[], maxLen = 90, maxGap = 0.8): Cue[] {
  const out: Cue[] = [];
  for (const c of cues) {
    const p = out[out.length - 1];
    if (p && c.start - p.end < maxGap && !/[.?!。？！]["'”’)]?$/.test(p.text) &&
        p.text.length + c.text.length < maxLen) {
      p.text += ' ' + c.text;
      p.end = c.end;
    } else out.push({ ...c });
  }
  return out;
}

// 英日で字幕の区切りや表示タイミングがずれることが多いので、重なりは緩めに見る。
// どの訳とも十分重ならない文は、最も重なった訳を1つだけ拾う(無訳よりましなため)。
export function align(cues: Cue[], translated: Cue[]): Cue[] {
  let from = 0;
  return cues.map((c) => {
    while (from < translated.length && translated[from]!.end <= c.start - 1) from++;
    const hits: string[] = [];
    let best: Cue | null = null, bestOverlap = 0;
    for (let i = from; i < translated.length && translated[i]!.start < c.end + 1; i++) {
      const t = translated[i]!;
      const overlap = Math.min(c.end, t.end) - Math.max(c.start, t.start);
      if (overlap <= 0) continue;
      if (overlap > bestOverlap) { bestOverlap = overlap; best = t; }
      const shorter = Math.min(c.end - c.start, t.end - t.start);
      if (overlap >= 0.25 * shorter || overlap >= 0.8) hits.push(t.text);
    }
    if (!hits.length && best && bestOverlap >= 0.2) hits.push(best.text);
    return { ...c, trans: hits.join(' ') };
  });
}

// 時刻tまでに始まった最後の字幕の番号。なければ-1。
export function findCue(cues: Cue[], t: number): number {
  let lo = 0, hi = cues.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid]!.start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

const LANG3: Record<string, string> = { eng: 'en', jpn: 'ja', kor: 'ko', zho: 'zh', chi: 'zh', spa: 'es', fra: 'fr', fre: 'fr', deu: 'de', ger: 'de' };
export const baseLang = (l: unknown): string => {
  const b = String(l ?? '').toLowerCase().split(/[-_]/)[0];
  return (b && LANG3[b]) || b || '';
};

// 同じ言語の候補を良い順に全部返す。1つ目が取得失敗したら次を試せるように。
export function pickTracks(tracks: Track[], lang: string): Track[] {
  const score = (t: Track) => (t.auto ? 0 : 4) + (String(t.lang).toLowerCase() === lang.toLowerCase() ? 2 : 0)
    + (t.cc ? 0 : 1) - (t.forced ? 8 : 0);
  return tracks.filter((t) => baseLang(t.lang) === baseLang(lang)).sort((a, b) => score(b) - score(a));
}
export function pickTrack(tracks: Track[], lang: string): Track | null {
  return pickTracks(tracks, lang)[0] ?? null;
}

// 一覧の「全文コピー」用。訳があれば次の行に付ける。
export function transcriptText(cues: Cue[]): string {
  return cues.map((c) => (c.trans ? `${c.text}\n${c.trans}` : c.text)).join('\n');
}

// 再生プレイヤー自身が使ったURLから、足りない認証用パラメータだけを補う。
export function timedtextUrl(base: string, captured: string | null, tlang?: string): string {
  const url = new URL(base, 'https://www.youtube.com');
  if (captured) {
    for (const [k, v] of new URL(captured, 'https://www.youtube.com').searchParams) {
      if (!['lang', 'tlang', 'kind', 'name', 'fmt'].includes(k) && !url.searchParams.has(k)) url.searchParams.set(k, v);
    }
  }
  url.searchParams.set('fmt', 'json3');
  if (tlang) url.searchParams.set('tlang', tlang);
  return url.href;
}

const WORD = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu;
export interface Token { text: string; word: boolean }
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  for (const m of text.matchAll(WORD)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), word: false });
    out.push({ text: m[0], word: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), word: false });
  return out;
}

// ---------- Netflixマニフェスト ----------
// 2026年6月にNetflixがフィールド名を変更した:
// timedtexttracks->textTracks, ttDownloadables->downloadables,
// movieId->viewableId, downloadUrls->urls。新旧どちらでも読む。
export const NF_PROFILES = ['webvtt-lssdh-ios8', 'dfxp-ls-sdh', 'simplesdh', 'imsc1.1', 'dfxp-isd'];

type AnyObj = Record<string, any>;

export function nfTrackUrls(t: AnyObj): string[] {
  const d: AnyObj = t.downloadables ?? t.ttDownloadables ?? {};
  const keys = [...NF_PROFILES, ...Object.keys(d).filter((k) => !NF_PROFILES.includes(k))];
  const urls: (string | undefined)[] = [];
  for (const k of keys) {
    const entry = d[k];
    if (!entry) continue;
    // 新形式: urls は [{url}] か文字列配列。旧形式: downloadUrls は {id: url}。
    for (const u of entry.urls ?? []) urls.push(typeof u === 'string' ? u : u?.url);
    for (const u of Object.values(entry.downloadUrls ?? {})) urls.push(typeof u === 'string' ? u : (u as AnyObj)?.url);
    if (typeof entry.url === 'string') urls.push(entry.url);
  }
  return [...new Set(urls.filter((u): u is string => Boolean(u)))];
}

export interface NetflixManifest {
  movieId: string | null;
  tracks: Track[];
  fields: { tracksField: string; idField: string; rawTrackCount: number; languages: string[] };
}

// マニフェストらしきオブジェクト1つから {movieId, tracks, fields} を取り出す。違えばnull。
export function extractNetflixManifest(m: unknown): NetflixManifest | null {
  if (!m || typeof m !== 'object') return null;
  const obj = m as AnyObj;
  const list = obj.textTracks ?? obj.timedtexttracks;
  if (!Array.isArray(list)) return null;
  const movieId = obj.viewableId ?? obj.movieId ?? obj.id ?? null;
  const tracks: Track[] = list
    .filter((t) => t && !t.isNoneTrack)
    .map((t): Track => ({
      lang: t.language ?? t.languageCode ?? t.bcp47 ?? '',
      auto: false,
      cc: t.rawTrackType === 'closedcaptions',
      forced: Boolean(t.isForcedNarrative),
      urls: nfTrackUrls(t),
    }))
    .map((t) => ({ ...t, url: t.urls?.[0] }))
    .filter((t) => t.lang && t.urls?.length);
  return {
    movieId: movieId == null ? null : String(movieId),
    tracks,
    fields: {
      tracksField: obj.textTracks ? 'textTracks' : 'timedtexttracks',
      idField: obj.viewableId != null ? 'viewableId' : obj.movieId != null ? 'movieId' : 'none',
      rawTrackCount: list.length,
      languages: [...new Set(list.map((t) => t?.language ?? t?.languageCode ?? '?'))],
    },
  };
}

// JSON.parseの結果のどこかにマニフェストが埋まっていても拾う。
export function findNetflixManifests(value: unknown, depth = 0, out: NetflixManifest[] = []): NetflixManifest[] {
  if (!value || typeof value !== 'object' || depth > 6 || out.length > 4) return out;
  const hit = extractNetflixManifest(value);
  if (hit) { out.push(hit); return out; }
  for (const v of Object.values(value as AnyObj)) findNetflixManifests(v, depth + 1, out);
  return out;
}

// ---------- DOMフォールバック ----------
// Netflix自身の字幕表示を拾って一覧を組み立てる。同じ文の再表示は1行にまとめる。
export function mergeDomCue(cues: Cue[], text: string, t: number): Cue[] {
  const cleanText = clean(text ?? '');
  if (!cleanText) return cues;
  // 巻き戻しで過去に戻っても開始時刻順を保つ(findCueが二分探索のため)。
  const dup = cues.find((c) => c.text === cleanText && t >= c.start - 2 && t <= c.end + 0.5);
  if (dup) { dup.end = Math.max(dup.end, t + 0.5); return cues; }
  const cue: Cue = { start: t, end: t + 2, text: cleanText, trans: '' };
  const at = cues.findIndex((c) => c.start > t);
  if (at < 0) cues.push(cue); else cues.splice(at, 0, cue);
  return cues;
}

// 診断情報から署名付きURLのクエリ等を落とす。
export function sanitizeDiag(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/https?:\/\/[^\s"']+/g, (u) => {
      try { const x = new URL(u); return x.origin + x.pathname; } catch { return '[url]'; }
    });
  }
  if (Array.isArray(value)) return value.map(sanitizeDiag);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as AnyObj).map(([k, v]) => [k, sanitizeDiag(v)]));
  }
  return value;
}
