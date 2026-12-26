import { browser } from 'wxt/browser';
import { candidates } from '../utils/lemma';
import type { BgMessage, DetailResult, FetchTextResult, LookupResult } from '../utils/types';

export default defineBackground(() => {
  const shards = new Map<string, Promise<Record<string, string>>>();
  function shard(letter: string) {
    if (!shards.has(letter)) {
      shards.set(letter, fetch(browser.runtime.getURL(`/dict/${letter}.json` as never))
        .then((r) => r.json()).catch(() => ({})));
    }
    return shards.get(letter)!;
  }

  const POS: Record<string, string> = { 他: '他動', 自: '自動', 名: '名', C: '名', U: '名', 形: '形', 副: '副', 前: '前', 接: '接', 代: '代', 助: '助', 間: '間' };

  // 辞書の記号を整理し、発音記号と主な意味に分ける。
  function tidy(raw: string): { ipa: string; meaning: string } {
    const ipa = raw.match(/【([^】|]+)/)?.[1]?.trim() ?? '';
    const senses = raw.replace(/【[^】]*】/g, '').split(' / ').map((s) => {
      const pos = POS[s.match(/^《([^》]+)》/)?.[1] ?? ''] ?? '';
      const text = s.replace(/《[^》]*》/g, '').replace(/[『』]/g, '').trim();
      return { pos, text };
    }).filter((s) => s.text);
    let last = '';
    const lines = senses.slice(0, 6).map((s) => {
      const head = s.pos && s.pos !== last ? `[${s.pos}] ` : '';
      last = s.pos || last;
      return `${head}${s.text}`;
    });
    return { ipa: ipa ? `/${ipa}/` : '', meaning: lines.join('\n') };
  }

  async function find(word: string): Promise<string | null> {
    if (!/^[a-z]/.test(word)) return null;
    const dict = await shard(word[0]!);
    return Object.hasOwn(dict, word) ? dict[word]! : null;
  }

  async function lookup(word: string): Promise<LookupResult> {
    for (const c of candidates(word)) {
      const raw = await find(c);
      if (!raw) continue;
      // 「keepの過去・過去分詞」のような項目は元の単語を引く。
      const base = raw.replace(/《[^》]*》|【[^】]*】|[『』]/g, '').trim()
        .match(/^([a-z]+)\s*の(?:過去|複数|現在|三人称|比較|最上|\()/)?.[1];
      const baseRaw = base ? await find(base) : null;
      return baseRaw && base ? { headword: base, ...tidy(baseRaw) } : { headword: c, ...tidy(raw) };
    }
    return { headword: word.toLowerCase(), meaning: '', ipa: '' };
  }

  const details = new Map<string, DetailResult>();
  async function detail(word: string): Promise<DetailResult> {
    if (!details.has(word)) {
      const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
      if (!res.ok) return { ipa: '', definition: '' };
      const data = await res.json();
      details.set(word, {
        ipa: data.flatMap((e: any) => [e.phonetic, ...(e.phonetics ?? []).map((p: any) => p.text)]).find(Boolean) ?? '',
        definition: data[0]?.meanings?.[0]?.definitions?.[0]?.definition ?? '',
      });
    }
    return details.get(word)!;
  }

  // 字幕ファイルはCDNから来るため、ページ側のfetchだとCORSで弾かれることがある。
  // 許可した配信元だけ、拡張機能側で取得して本文を返す。
  const CAPTION_HOSTS = [/(^|\.)nflxvideo\.net$/, /(^|\.)netflix\.com$/, /(^|\.)youtube\.com$/, /(^|\.)googlevideo\.com$/];
  async function fetchText(url: string): Promise<FetchTextResult> {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !CAPTION_HOSTS.some((re) => re.test(u.hostname))) {
      return { ok: false, status: 0, body: '' };
    }
    const res = await fetch(u.href);
    const body = res.ok ? (await res.text()).slice(0, 12_000_000) : '';
    return { ok: res.ok, status: res.status, body };
  }

  browser.runtime.onMessage.addListener((msg: BgMessage, _sender, reply) => {
    if (msg.type === 'lookup') lookup(msg.word).then(reply);
    else if (msg.type === 'detail') detail(msg.word).then(reply, () => reply({ ipa: '', definition: '' }));
    else if (msg.type === 'fetchText') fetchText(msg.url).then(reply, () => reply({ ok: false, status: 0, body: '' }));
    else return false;
    return true;
  });

  browser.action.onClicked.addListener(() => {
    void browser.tabs.create({ url: browser.runtime.getURL('/words.html' as never) });
  });
});
