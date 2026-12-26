import { describe, expect, test } from 'vitest';
import * as C from '../utils/captions';
import { candidates } from '../utils/lemma';
import * as FKExport from '../utils/export';

// node:test + assert からの移植。assert互換の薄いラッパーで元の検証をそのまま使う。
const assert = {
  deepEqual: (a: unknown, b: unknown) => expect(a).toEqual(b),
  equal: (a: unknown, b: unknown) => expect(a).toBe(b),
  ok: (v: unknown, msg?: string) => expect(v, msg).toBeTruthy(),
  match: (s: string, re: RegExp) => expect(s).toMatch(re),
};
const FKLemma = { candidates };
test('json3: 改行だけの行を除き、重なりを切る', () => {
  const cues = C.parseJson3({ events: [{ tStartMs: 0, dDurationMs: 3000, segs: [{ utf8: 'hi ' }, { utf8: 'there' }] }, { tStartMs: 1000, aAppend: 1, segs: [{ utf8: '\n' }] }, { tStartMs: 2000, dDurationMs: 1000, segs: [{ utf8: 'bye' }] }] });
  assert.deepEqual(cues, [{ start: 0, end: 2, text: 'hi there' }, { start: 2, end: 3, text: 'bye' }]);
});
test('vtt: 時刻・タグ・実体参照', () => {
  const cues = C.parseVtt('WEBVTT\n\n1\n01:00:01.500 --> 01:00:03.000 position:50%\n<c.x>Tom &amp; Ann</c>\nleft.&lrm;\n\n2\n00:05.000 --> 00:06.000\nA');
  assert.deepEqual(cues, [{ start: 5, end: 6, text: 'A' }, { start: 3601.5, end: 3603, text: 'Tom & Ann left.' }]);
});
test('細切れの結合は文末で止まる', () => {
  const m = C.mergeShort([{ start: 0, end: 1, text: 'so we' }, { start: 1, end: 2, text: 'went home.' }, { start: 2, end: 3, text: 'then' }]);
  assert.deepEqual(m.map((c) => c.text), ['so we went home.', 'then']);
});
test('訳の対応: 1対2と2対1', () => {
  const a = C.align([{ start: 0, end: 2, text: 'a' }, { start: 2, end: 4, text: 'b' }, { start: 5, end: 9, text: 'c' }], [{ start: 0, end: 4, text: 'AB' }, { start: 5, end: 7, text: 'C1' }, { start: 7, end: 9, text: 'C2' }]);
  assert.deepEqual(a.map((c) => c.trans), ['AB', 'AB', 'C1 C2']);
});
test('トラック選択は手動・字幕優先', () => {
  assert.equal(C.pickTrack([{ lang: 'en', auto: true, url: '1' }, { lang: 'en-US', url: '2' }], 'en')!.url, '2');
  assert.equal(C.pickTrack([{ lang: 'fr' }], 'en'), null);
});
test('URLは不足分だけ補う', () => {
  const u = new URL(C.timedtextUrl('/api/timedtext?v=x&lang=ja', 'https://www.youtube.com/api/timedtext?v=x&lang=en&kind=asr&pot=P&fmt=json3', 'fr'));
  assert.deepEqual([u.searchParams.get('lang'), u.searchParams.get('pot'), u.searchParams.has('kind'), u.searchParams.get('tlang')], ['ja', 'P', false, 'fr']);
});
test('見出し語の候補', () => {
  const pairs: [string, string][] = [['running', 'run'], ['stories', 'story'], ['made', 'make'], ['making', 'make'], ["didn't", 'do'], ["it's", 'it'], ['happiest', 'happy'], ['stopped', 'stop'], ['watches', 'watch'], ['left', 'leave'], ['constructor', 'constructor']];
  for (const [w, b] of pairs)
    assert.ok(FKLemma.candidates(w).includes(b), `${w} -> ${b}: ${FKLemma.candidates(w)}`);
});
test('単語分割は元の文を保つ', () => {
  const s = "Don't stop, well-known café!";
  const t = C.tokenize(s);
  assert.equal(t.map((x) => x.text).join(''), s);
  assert.deepEqual(t.filter((x) => x.word).map((x) => x.text), ["Don't", 'stop', 'well-known', 'café']);
});
test('ttml: DFXP形式と数値実体参照', () => {
  const src = '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div>'
    + '<p begin="00:00:01.000" end="00:00:03.500"><span>It&#39;s fine.</span><br/>Really.</p>'
    + '<p begin="4s" dur="2s">次です。</p></div></body></tt>';
  assert.deepEqual(C.parseCaptions(src), [
    { start: 1, end: 3.5, text: "It's fine. Really." },
    { start: 4, end: 6, text: '次です。' },
  ]);
});
test('訳の対応: タイミングがずれていても拾う', () => {
  const a = C.align(
    [{ start: 0, end: 2, text: 'a' }, { start: 2, end: 4, text: 'b' }],
    [{ start: 0.8, end: 3.4, text: 'AB訳' }, { start: 3.4, end: 5, text: 'B訳' }]);
  assert.equal(a[0]!.trans, 'AB訳');
  assert.match(a[1]!.trans!, /AB訳/);
});
test('トラック選択: 3文字コードと強制字幕の後回し', () => {
  const tracks = [
    { lang: 'jpn', forced: true, url: 'forced' },
    { lang: 'ja-JP', url: 'full' },
    { lang: 'eng', url: 'en' },
  ];
  assert.deepEqual(C.pickTracks(tracks, 'ja').map((t) => t.url), ['full', 'forced']);
  assert.equal(C.pickTrack(tracks, 'en')!.url, 'en');
});
test('全文コピーの形', () => {
  assert.equal(C.transcriptText([{ start: 0, end: 1, text: 'Hi.', trans: 'やあ。' }, { start: 1, end: 2, text: 'Bye.', trans: '' }]), 'Hi.\nやあ。\nBye.');
});
test('書き出しのエスケープ', () => {
  assert.match(FKExport.toCsv([{ word: '=1+1', meaning: 'a"b' } as any]), /"'=1\+1",.*"a""b"/);
  assert.match(FKExport.toAnki([{ word: '<b>', sentence: 'x\ty', meaning: 'm' } as any]), /&lt;b&gt;<br><small>x y<\/small>\tm$/);
});
test('netflix新形式: textTracks/downloadables/viewableId', () => {
  const m = { result: { viewableId: 81234567, textTracks: [
    { language: 'en', rawTrackType: 'closedcaptions', downloadables: { 'webvtt-lssdh-ios8': { urls: [{ url: 'https://cdn.example/en.vtt?sig=x' }] }, simplesdh: { urls: ['https://cdn.example/en.sdh'] } } },
    { language: 'ja', rawTrackType: 'subtitles', downloadables: { 'dfxp-ls-sdh': { urls: [{ url: 'https://cdn.example/ja.ttml' }] } } },
    { language: 'ja', isForcedNarrative: true, downloadables: { 'dfxp-ls-sdh': { urls: [{ url: 'https://cdn.example/ja-forced.ttml' }] } } },
    { isNoneTrack: true, language: 'none', downloadables: {} },
  ] } };
  const [hit] = C.findNetflixManifests(m) as [NonNullable<ReturnType<typeof C.extractNetflixManifest>>];
  assert.equal(hit.movieId, '81234567');
  assert.equal(hit.fields.tracksField, 'textTracks');
  assert.deepEqual(hit.tracks.map((t) => t.lang), ['en', 'ja', 'ja']);
  assert.equal(hit.tracks[0]!.cc, true);
  assert.equal(hit.tracks[0]!.url, 'https://cdn.example/en.vtt?sig=x');
  assert.equal(C.pickTracks(hit.tracks, 'ja')[0]!.url, 'https://cdn.example/ja.ttml');
});
test('netflix旧形式: timedtexttracks/ttDownloadables/downloadUrls', () => {
  const m = { movieId: 123, timedtexttracks: [
    { language: 'en', ttDownloadables: { 'webvtt-lssdh-ios8': { downloadUrls: { a: 'https://cdn.example/en.vtt' } } } },
  ] };
  const hit = C.extractNetflixManifest(m)!;
  assert.equal(hit.movieId, '123');
  assert.equal(hit.tracks[0]!.url, 'https://cdn.example/en.vtt');
  assert.equal(C.extractNetflixManifest({ foo: 1 }), null);
});
test('DOMフォールバックの行結合', () => {
  const cues: import('../utils/types').Cue[] = [];
  C.mergeDomCue(cues, 'Stay back,', 10);
  C.mergeDomCue(cues, 'Stay back,', 11);
  C.mergeDomCue(cues, 'danger comes', 13);
  assert.deepEqual(cues.map((c) => [c.start, c.text]), [[10, 'Stay back,'], [13, 'danger comes']]);
});
test('診断情報から署名クエリを落とす', () => {
  const d = C.sanitizeDiag({ url: 'https://cdn.example/a.vtt?sig=secret&e=1', nested: [{ u: 'see https://x.example/p?q=1 end' }] });
  assert.equal((d as any).url, 'https://cdn.example/a.vtt');
  assert.equal((d as any).nested[0].u, 'see https://x.example/p end');
});
test('DOMフォールバック: 長い字幕が重複しない', () => {
  const cues: import('../utils/types').Cue[] = [];
  for (const t of [10, 11, 12, 13, 14]) C.mergeDomCue(cues, 'A long subtitle stays.', t);
  assert.equal(cues.length, 1);
  C.mergeDomCue(cues, 'Next line.', 16);
  assert.equal(cues.length, 2);
});
