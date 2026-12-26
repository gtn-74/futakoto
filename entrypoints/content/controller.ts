// content scriptの状態とロジック。UI(React)はこのストアを購読して描画するだけ。
import { browser } from 'wxt/browser';
import {
  align, findCue, mergeDomCue, mergeShort, parseCaptions, pickTracks,
  sanitizeDiag, timedtextUrl, transcriptText,
} from '../../utils/captions';
import { candidates } from '../../utils/lemma';
import {
  DEFAULT_SETTINGS, type BgMessage, type Cue, type FetchAttempt,
  type HookDiag, type LookupResult, type Settings, type Track, type Words,
} from '../../utils/types';

export const LANGS: Record<string, string> = {
  en: '英語', ja: '日本語', ko: '韓国語', zh: '中国語', es: 'スペイン語', fr: 'フランス語', de: 'ドイツ語',
};

export interface Session {
  id: string;
  tracks: Track[] | null;
  captured: string | null;
  cues: Cue[];
  domCues: Cue[];
  fallback: boolean;
  diag: HookDiag | null;
  fetchAttempts: FetchAttempt[];
  domSeen: boolean;
  index: number;
  held: number | null;
  prevT: number | null;
  shown: Cue | 'none' | null;
  title: string;
  loadStartedAt: number;
}

export interface PopupState {
  key: string;
  word: string;
  ipa: string;
  meaning: string;
  cue: Cue;
  left: number;
  bottom: number;
}

type Channel = 'panel' | 'overlay' | 'diag' | 'popup';

class Controller {
  readonly isNetflix = location.hostname === 'www.netflix.com';
  settings: Settings = { ...DEFAULT_SETTINGS };
  words: Words = {};
  savedForms = new Set<string>();
  session: Session | null = null;
  statusText = '';
  tab: 'subs' | 'saved' = 'subs';
  popup: PopupState | null = null;
  translateVisible = false;
  translateDisabled = false;

  // index.tsx がShadow DOMホストを作ったらここに入れる。mount()で付け替える。
  overlayHost: HTMLElement | null = null;
  panelHost: HTMLElement | null = null;
  panelContainer: HTMLElement | null = null;
  onNeedUi: (() => void) | null = null;

  private versions: Record<Channel, number> = { panel: 0, overlay: 0, diag: 0, popup: 0 };
  private listeners: Record<Channel, Set<() => void>> = {
    panel: new Set(), overlay: new Set(), diag: new Set(), popup: new Set(),
  };
  private hoverTimer: ReturnType<typeof setTimeout> | undefined;
  private closeTimer: ReturnType<typeof setTimeout> | undefined;
  private popupToken = 0;
  private pausedByHover = false;
  private translator: any = null;
  private domObserver: MutationObserver | null = null;
  private lastDomCollect = 0;

  subscribe = (channel: Channel) => (fn: () => void) => {
    this.listeners[channel].add(fn);
    return () => { this.listeners[channel].delete(fn); };
  };
  getVersion = (channel: Channel) => () => this.versions[channel];
  private notify(...channels: Channel[]) {
    for (const c of channels) {
      this.versions[c]++;
      this.listeners[c].forEach((fn) => fn());
    }
  }
  private notifyAll() { this.notify('panel', 'overlay', 'diag', 'popup'); }

  // ---------- 基本ヘルパー ----------
  private send = (type: string, data: Record<string, unknown>) =>
    window.postMessage({ fk: 'cmd', type, ...data }, location.origin);
  private ask = async <T>(msg: BgMessage): Promise<T | null> => {
    try { return await browser.runtime.sendMessage(msg) as T; } catch { return null; }
  };
  private sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  video = () => document.querySelector<HTMLVideoElement>(
    this.isNetflix ? '.watch-video video, video' : '#movie_player video');
  private playerBox = () => (this.isNetflix
    ? document.querySelector('.watch-video') ?? this.video()?.parentElement
    : document.getElementById('movie_player'));
  private currentId = () => (this.isNetflix
    ? location.pathname.match(/^\/watch\/(\d+)/)?.[1]
    : location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null) ?? null;

  save = (patch: Partial<Settings>) => {
    Object.assign(this.settings, patch);
    void browser.storage.local.set({ settings: this.settings });
    this.applySettings();
    this.notify('panel', 'overlay');
  };

  status = (text: string) => {
    if (this.statusText !== text) { this.statusText = text; this.notify('panel'); }
  };

  // ---------- 字幕の読み込み ----------
  private onPageEvent = (e: MessageEvent) => {
    if (e.source !== window || e.data?.fk !== 'evt' || !this.session) return;
    if (e.data.type === 'diag') {
      // 自分の動画か分からない診断も、hook応答の有無として拾う。
      this.session.diag = e.data.diag as HookDiag;
      this.notify('diag');
      return;
    }
    if (e.data.videoId !== this.session.id) return;
    if (e.data.type === 'tracks') {
      // 後から言語の多い一覧が届くことがあるので、多い方を採用する。
      if (!this.session.tracks || e.data.tracks.length >= this.session.tracks.length) {
        this.session.tracks = e.data.tracks;
        this.session.title = e.data.title;
        this.notify('diag');
      }
    }
    if (e.data.type === 'timedtext') this.session.captured = e.data.url;
  };

  // まず拡張機能側(service worker)で取り、だめならページ側で取る。
  private async fetchBody(url: string): Promise<string> {
    const host = (() => { try { return new URL(url).hostname; } catch { return '?'; } })();
    const viaBg = await this.ask<{ ok: boolean; status: number; body: string }>({ type: 'fetchText', url });
    this.session?.fetchAttempts.push({ host, via: 'background', status: viaBg?.status ?? 0, bytes: viaBg?.body?.length ?? 0 });
    this.notify('diag');
    if (viaBg?.ok && viaBg.body) return viaBg.body;
    let res: Response;
    try { res = await fetch(url); } catch (e) {
      this.session?.fetchAttempts.push({ host, via: 'page', status: 0, error: String((e as Error)?.message ?? e) });
      this.notify('diag');
      throw e;
    }
    this.session?.fetchAttempts.push({ host, via: 'page', status: res.status });
    this.notify('diag');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  private async getCuesFrom(urls: string[]): Promise<Cue[]> {
    let lastError: unknown = null;
    for (const url of urls) {
      try {
        const body = await this.fetchBody(url);
        const cues = body ? parseCaptions(body) : [];
        if (cues.length) return cues;
      } catch (e) { lastError = e; }
    }
    if (lastError) throw lastError;
    return [];
  }

  // 字幕が取れないとき、どの段階で止まったかを画面に出す。
  diagStage(s: Session): string {
    if (!this.isNetflix) return '診断情報を確認してください。';
    const d = s.diag;
    if (!d) return 'ページ側の仕掛け(hook)から応答がありません。拡張機能を更新した直後は、Netflixのタブを再読み込みしてください。';
    if (!d.manifestsSeen) return 'Netflixの字幕マニフェストをまだ捕まえられていません。再生を始めて数秒待つか、ページを再読み込みしてください。';
    if (!d.manifestsWithTracks) return `マニフェストは見えましたが使える字幕URLがありません(言語: ${(d.lastManifest?.languages ?? []).join(', ') || '不明'})。`;
    return `字幕一覧は取得済みです(言語: ${(d.lastManifest?.languages ?? []).join(', ')})。取得に失敗している場合は診断情報を確認してください。`;
  }

  // パネルに常時出す1行診断。取得失敗の切り分け用。
  diagLine(): string {
    const s = this.session;
    if (!s) return '';
    const d = s.diag;
    const parts: string[] = [];
    parts.push(`hook:${d ? '応答あり' : '応答なし'}`);
    if (this.isNetflix) {
      parts.push(`マニフェスト:検出${d?.manifestsSeen ?? 0}/字幕URLあり${d?.manifestsWithTracks ?? 0}`);
      const langs = d?.lastManifest?.languages;
      if (langs?.length) parts.push(`言語:${langs.join(',')}`);
      if (d?.lastManifest) parts.push(`形式:${d.lastManifest.tracksField}`);
    } else if (d) {
      parts.push(`timedtext捕捉:${d.capturedTimedtext ? 'あり' : 'なし'}`);
    }
    parts.push(`トラック:${s.tracks ? `${s.tracks.length}件` : '未着'}`);
    if (s.fetchAttempts.length) {
      parts.push('fetch:' + s.fetchAttempts.map((a) => `${a.via === 'background' ? 'bg' : 'page'} ${a.status}${a.bytes != null ? `/${a.bytes}B` : ''}`).join(' '));
    }
    parts.push(`DOM字幕:${s.domSeen ? `あり(${s.domCues.length}行)` : 'なし'}`);
    parts.push(`字幕:${s.cues.length}行${s.fallback ? '(フォールバック)' : ''}`);
    return parts.join(' / ');
  }

  diagText(): string {
    const s = this.session;
    return JSON.stringify(sanitizeDiag({
      version: browser.runtime.getManifest().version,
      site: this.isNetflix ? 'netflix' : 'youtube',
      videoId: s?.id, fallback: Boolean(s?.fallback),
      hook: s?.diag ?? null,
      tracks: (s?.tracks ?? []).map((t) => ({
        lang: t.lang, cc: t.cc, forced: t.forced,
        urlCount: (t.urls ?? (t.url ? [t.url] : [])).length,
      })),
      fetchAttempts: s?.fetchAttempts ?? [],
      cueCount: s?.cues.length ?? 0,
      domCueCount: s?.domCues.length ?? 0,
      domSubtitleSeen: Boolean(s?.domSeen),
      userAgent: navigator.userAgent,
    }), null, 2);
  }

  private trackSig = (s: Session) =>
    (s.tracks ?? []).map((t) => `${t.lang}:${(t.urls ?? [t.url]).join(',')}`).join('|');

  // フォールバック表示に切り替えつつ、裏で字幕一覧の更新を待って本物に差し替える。
  private enterFallback(s: Session, message: string) {
    s.fallback = true;
    s.cues = s.domCues;
    this.refreshShown(s);
    this.status(message);
    this.applySettings();
    this.notifyAll();
    const sig = this.trackSig(s);
    void (async () => {
      while (this.session === s && s.fallback) {
        this.send('tracks', { videoId: s.id });
        await this.sleep(2000);
        if (this.session === s && s.tracks && this.trackSig(s) !== sig
            && pickTracks(s.tracks, this.settings.learn).some((t) => !t.forced)) {
          s.fallback = false;
          void this.load(s);
          return;
        }
      }
    })();
  }

  private async load(s: Session): Promise<void> {
    const live = () => this.session === s;
    this.status('字幕を探しています…');
    // 無限に待たない。画面の字幕が拾えているなら6秒でフォールバック表示に切り替え、
    // 裏では一覧の到着を待ち続けて、来たら本物の字幕に差し替える。
    for (let i = 0; live() && !s.tracks && i < 48; i++) {
      this.send('tracks', { videoId: s.id });
      if (i > 0 && i % 4 === 0) this.status(`字幕を探しています…(${Math.round(i / 2)}秒)`);
      if (this.isNetflix && i >= 12 && s.domCues.length > 0) {
        this.enterFallback(s, `字幕一覧がまだ届かないため、画面の字幕を拾って表示しています。${this.diagStage(s)}`);
        return;
      }
      await this.sleep(500);
    }
    if (!live()) return;
    if (!s.tracks) {
      this.enterFallback(s, this.isNetflix
        ? `字幕一覧を取得できないため、画面の字幕を拾って表示しています。${this.diagStage(s)}`
        : `字幕一覧を取得できません。${this.diagStage(s)}`);
      return;
    }
    // 部分的にしかURLが入っていない一覧が先に届くことがある。学ぶ言語・訳の言語が
    // 揃うまで少し待つ。
    const missing = () => !pickTracks(s.tracks!, this.settings.learn).some((t) => !t.forced)
      || (this.isNetflix && !pickTracks(s.tracks!, this.settings.native).length);
    for (let i = 0; live() && this.isNetflix && missing() && i < 12; i++) {
      this.send('tracks', { videoId: s.id });
      await this.sleep(500);
    }
    if (!live()) return;
    const learnTracks = pickTracks(s.tracks, this.settings.learn).filter((t) => !t.forced);
    const track = learnTracks[0];
    if (!track) {
      this.enterFallback(s, this.isNetflix
        ? `${LANGS[this.settings.learn]}字幕のURLがまだ届いていないため、画面の字幕を拾って表示しています。${this.diagStage(s)}`
        : `この動画には${LANGS[this.settings.learn]}の字幕がありません。`);
      return;
    }
    const nativeTracks = pickTracks(s.tracks.filter((t) => !t.auto), this.settings.native);

    const urlsOf = (t: Track, tlang?: string) => (this.isNetflix
      ? (t.urls ?? (t.url ? [t.url] : []))
      : [timedtextUrl(t.url ?? '', s.captured, tlang)]);
    // 候補トラックを順に試す。日本語は複数あることがあるので全部当たる。
    const tryTracks = async (list: Track[], tlang?: string) => {
      let error: Error | null = null;
      for (const t of list) {
        try {
          const got = await this.getCuesFrom(urlsOf(t, tlang));
          if (got.length) return { cues: got, track: t, error: null as Error | null };
        } catch (e) { error = e as Error; }
      }
      return { cues: [] as Cue[], track: null as Track | null, error };
    };

    let { cues } = await tryTracks(learnTracks);
    if (!this.isNetflix && !cues.length && live()) {
      if (!s.captured) this.send('trigger', { lang: track.lang, auto: track.auto });
      for (let i = 0; live() && !s.captured && i < 100; i++) {
        if (i === 40) this.status('プレイヤーの字幕ボタン(CC)を一度オンにしてください。');
        await this.sleep(200);
      }
      if (!live()) return;
      ({ cues } = await tryTracks(learnTracks));
    }
    if (!live()) return;
    if (!cues.length) {
      this.enterFallback(s, this.isNetflix
        ? `字幕ファイルの読み込みに失敗したため、画面の字幕を拾って表示しています。${this.diagStage(s)}`
        : `字幕ファイルの読み込みに失敗しました。${this.diagStage(s)}`);
      return;
    }
    if (track.auto) cues = mergeShort(cues);
    s.cues = cues.map((c) => ({ ...c, trans: '' }));
    this.refreshShown(s);
    this.notifyAll();

    // 訳は原文と並行ではなく後追いでよいが、失敗理由は画面に出す(無言で英語だけにしない)。
    let transResult = nativeTracks.length
      ? await tryTracks(nativeTracks)
      : { cues: [] as Cue[], track: null as Track | null, error: null as Error | null };
    if (!transResult.cues.length && !this.isNetflix) transResult = await tryTracks([track], this.settings.native);
    if (!live()) return;
    if (transResult.cues.length) {
      s.cues = align(cues, transResult.cues);
      this.refreshShown(s);
      this.notifyAll();
      this.status(transResult.track?.forced
        ? `${LANGS[this.settings.native]}は強制字幕(看板など一部だけ)しかありません。` : '');
    } else if (nativeTracks.length) {
      this.status(`${LANGS[this.settings.native]}字幕はありますが取得に失敗しました${transResult.error ? `(${transResult.error.message})` : ''}。ページを再読み込みしてみてください。`);
    } else {
      this.status(`この作品には${LANGS[this.settings.native]}字幕がありません。Chromeの翻訳が使える場合は下のボタンで訳を付けられます。`);
    }
    if (s.cues.some((c) => !c.trans)) void this.offerTranslator();
  }

  // cues配列が差し替わったとき、表示中の文を新しいオブジェクトに合わせる(消さない)。
  private refreshShown(s: Session) {
    if (s.shown && s.shown !== 'none') {
      const t = this.video()?.currentTime ?? s.shown.start;
      s.index = findCue(s.cues, t);
      const cue = s.cues[s.index];
      s.shown = cue && t < cue.end + 0.4 ? cue : 'none';
    }
  }

  // ---------- Chrome内蔵の翻訳(訳の字幕がないとき) ----------
  private pair = () => ({ sourceLanguage: this.settings.learn, targetLanguage: this.settings.native });
  private async offerTranslator() {
    const Translator = (self as any).Translator;
    if (!Translator || this.settings.learn === this.settings.native) return;
    const state = await Translator.availability(this.pair()).catch(() => 'unavailable');
    if (state === 'available') await this.startTranslator();
    else if (state !== 'unavailable') { this.translateVisible = true; this.notify('panel'); }
  }
  startTranslator = async () => {
    const Translator = (self as any).Translator;
    if (!Translator) return;
    this.translateDisabled = true;
    this.notify('panel');
    try {
      this.translator = await Translator.create(this.pair());
      this.translateVisible = false;
    } catch { this.status('翻訳の準備に失敗しました。'); }
    this.translateDisabled = false;
    this.notifyAll();
  };
  private async fillTranslation(s: Session, i: number) {
    const cue = s.cues[i];
    if (!this.translator || !cue || cue.trans || cue.pending) return;
    cue.pending = true;
    cue.trans = await this.translator.translate(cue.text).catch(() => '');
    cue.pending = false;
    if (this.session !== s || !cue.trans) return;
    this.notify('panel', 'overlay');
  }

  // ---------- コピー(失敗したら選択可能なテキスト表示に逃がす) ----------
  copyText = async (text: string, done: string): Promise<boolean> => {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      this.status(done);
      return true;
    } catch { /* フォールバックへ */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      (this.panelContainer ?? document.body).append(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) { this.status(done); return true; }
    } catch { /* 下で失敗を伝える */ }
    this.status('コピーできませんでした。下の診断情報を開いて、テキストを選択してコピーしてください。');
    return false;
  };

  copyTranscript = () => { void this.copyText(transcriptText(this.session?.cues ?? []), '全文をコピーしました'); };

  // ---------- DOMフォールバック(Netflix) ----------
  // マニフェストが取れない間、Netflix自身が表示している字幕を拾って一覧にする。
  private static DOM_SUB_SELECTORS = [
    '.player-timedtext-text-container',
    '[data-uia="player-timedtext-text-container"]',
    '[class*="timedtext-text"]',
    '[data-uia*="timedtext"]',
    '.player-timedtext',
  ];
  private domSubtitleText(): string {
    for (const sel of Controller.DOM_SUB_SELECTORS) {
      for (const node of document.querySelectorAll(sel)) {
        const lines = [...node.querySelectorAll('span')]
          .map((n) => n.textContent?.trim() ?? '').filter(Boolean);
        const text = (lines.length ? [...new Set(lines)].join(' ') : node.textContent ?? '')
          .replace(/\s+/g, ' ').trim();
        // プレイヤーのUI文言を拾わないよう、字幕らしい長さだけ受ける。
        if (text && text.length <= 300) return text;
      }
    }
    return '';
  }
  private collectDom = () => {
    const s = this.session;
    if (!s || !this.isNetflix) return;
    const now = performance.now();
    if (now - this.lastDomCollect < 200) return;
    this.lastDomCollect = now;
    const text = this.domSubtitleText();
    const v = this.video();
    if (!text || !v) return;
    const seenBefore = s.domSeen;
    s.domSeen = true;
    // 待ち時間の間も集めておき、フォールバックになったらそのまま使う。
    const before = s.domCues.length;
    mergeDomCue(s.domCues, text, v.currentTime);
    if (!seenBefore) this.notify('diag');
    if (s.fallback && s.domCues.length !== before) {
      s.cues = s.domCues;
      this.applySettings();
      this.notify('panel', 'overlay', 'diag');
    }
  };
  private startDomFallback() {
    this.domObserver?.disconnect();
    this.domObserver = null;
    if (!this.isNetflix) return;
    this.domObserver = new MutationObserver(this.collectDom);
    this.domObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    this.collectDom();
  }

  // ---------- 画面の付け替え・設定反映 ----------
  mount = () => {
    const box = this.playerBox();
    if (!this.session || !box) return;
    if (this.overlayHost && this.overlayHost.parentElement !== box) box.append(this.overlayHost);
    if (this.isNetflix) {
      if (this.panelHost && this.panelHost.parentElement !== box) box.append(this.panelHost);
    } else {
      const side = document.querySelector('#secondary-inner') ?? document.querySelector('#secondary');
      if (side && this.panelHost && this.panelHost.parentElement !== side) side.prepend(this.panelHost);
    }
  };

  get active(): boolean {
    return Boolean(this.session && this.settings.enabled && this.session.cues.length);
  }

  private applySettings() {
    document.documentElement.classList.toggle('fk-active', this.active);
    if (!this.active) this.closePopup();
  }

  showTab = (name: 'subs' | 'saved') => { this.tab = name; this.notify('panel'); };

  isSaved = (w: string) => candidates(w).some((c) => this.savedForms.has(c));

  // ---------- 単語の意味 ----------
  cancelClose = () => clearTimeout(this.closeTimer);
  scheduleClose = () => {
    clearTimeout(this.hoverTimer);
    clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(this.closePopup, 250);
  };
  closePopup = () => {
    this.popupToken++;
    if (this.popup) { this.popup = null; this.notify('popup'); }
    if (this.pausedByHover) { this.pausedByHover = false; void this.video()?.play(); }
  };
  hoverWord = (node: HTMLElement, word: string, cue: Cue) => {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = setTimeout(() => { void this.openPopup(node, word, cue); }, 180);
  };
  leaveWord = () => clearTimeout(this.hoverTimer);
  speak = (text: string) => {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = this.settings.learn === 'en' ? 'en-US' : this.settings.learn;
    speechSynthesis.speak(u);
  };
  clickWord = (node: HTMLElement, word: string, cue: Cue) => {
    void this.openPopup(node, word, cue);
    this.speak(word);
  };

  private place(node: HTMLElement): { left: number; bottom: number } {
    const box = this.playerBox()?.getBoundingClientRect();
    if (!box || !node.isConnected) return { left: 8, bottom: 80 };
    const r = node.getBoundingClientRect();
    const width = 300;
    const left = r.left + r.width / 2 - box.left - width / 2;
    return {
      left: Math.max(8, Math.min(left, Math.max(8, box.width - width - 8))),
      bottom: box.bottom - r.top + 6,
    };
  }

  private async openPopup(node: HTMLElement, word: string, cue: Cue) {
    clearTimeout(this.hoverTimer);
    this.cancelClose();
    const token = ++this.popupToken;
    const v = this.video();
    if (v && !v.paused) { v.pause(); this.pausedByHover = true; }

    const english = this.settings.learn === 'en';
    const found = (english && await this.ask<LookupResult>({ type: 'lookup', word }))
      || { headword: word.toLowerCase(), meaning: '', ipa: '' };
    if (token !== this.popupToken) return;
    let meaning = this.settings.native === 'ja' ? found.meaning : '';
    if (!meaning && this.translator) meaning = await this.translator.translate(word).catch(() => '');
    if (token !== this.popupToken) return;

    const key = found.headword;
    this.popup = {
      key, word, cue, ipa: found.ipa ?? '',
      meaning: meaning || (english ? '調べています…' : '意味が見つかりませんでした。'),
      ...this.place(node),
    };
    this.notify('popup');

    if (english && (!meaning || !found.ipa)) {
      const d = await this.ask<DetailResult>({ type: 'detail', word: key });
      if (token !== this.popupToken || !this.popup) return;
      this.popup = {
        ...this.popup,
        ipa: this.popup.ipa || d?.ipa || '',
        meaning: meaning || d?.definition || '意味が見つかりませんでした。',
      };
      this.notify('popup');
    }
  }

  toggleSaveWord = async () => {
    const p = this.popup;
    const s = this.session;
    if (!p || !s) return;
    const latest = ((await browser.storage.local.get('words')).words ?? {}) as Words;
    if (Object.hasOwn(latest, p.key)) delete latest[p.key];
    else {
      latest[p.key] = {
        word: p.key, surface: p.word.toLowerCase(),
        meaning: p.meaning === '調べています…' ? '' : p.meaning, ipa: p.ipa,
        sentence: p.cue.text, translation: p.cue.trans ?? '', title: s.title ?? '',
        url: this.isNetflix
          ? `https://www.netflix.com/watch/${s.id}?t=${Math.floor(p.cue.start)}`
          : `https://www.youtube.com/watch?v=${s.id}&t=${Math.floor(p.cue.start)}s`,
        addedAt: Date.now(),
      };
    }
    await browser.storage.local.set({ words: latest });
    this.setWords(latest);
    this.notify('popup');
  };

  private setWords(next: Words) {
    this.words = next;
    this.savedForms = new Set(Object.values(next).flatMap((w) => [w.word, w.surface ?? '']));
    this.notify('overlay', 'panel');
  }

  // ---------- 再生との同期 ----------
  private seek(time: number) {
    if (this.session) this.session.prevT = null;
    this.send('seek', { time });
  }
  goTo = (i: number) => {
    const s = this.session;
    if (!s?.cues.length) return;
    const n = Math.max(0, Math.min(i, s.cues.length - 1));
    this.pausedByHover = false;
    this.closePopup();
    s.held = null;
    this.seek(s.cues[n]!.start + 0.01);
    void this.video()?.play();
  };

  private tick = () => {
    this.collectDom();
    const s = this.session, v = this.video();
    if (!s?.cues.length || !v) return;
    if (document.querySelector('#movie_player.ad-showing')) { s.prevT = null; return; }
    const t = v.currentTime;
    if (!v.paused || (s.held != null && Math.abs(t - s.cues[s.held]!.end) > 0.5)) s.held = null;

    // 文の終わりを通過した瞬間だけ反応する。シークで飛んだときは対象外。
    const cur = s.cues[s.index];
    const step = s.prevT == null ? -1 : t - s.prevT;
    if (this.settings.enabled && cur && !v.paused && step > 0 && step < 1) {
      const edge = cur.end - 0.05;
      if (s.prevT != null && s.prevT < edge && t >= edge) {
        if (this.settings.loop) { this.seek(cur.start + 0.01); return; }
        if (this.settings.autoPause) { v.pause(); s.held = s.index; }
      }
    }
    s.prevT = t;
    const nextIndex = s.held ?? findCue(s.cues, t);
    const indexChanged = nextIndex !== s.index;
    s.index = nextIndex;

    const cue = s.cues[s.index];
    const visible = cue && (s.held != null || t < cue.end + 0.4) ? cue : null;
    if (s.shown !== (visible ?? 'none')) {
      s.shown = visible ?? 'none';
      this.leaveWord();
      this.notify('overlay');
      if (this.settings.enabled) {
        void this.fillTranslation(s, s.index);
        void this.fillTranslation(s, s.index + 1);
      }
    }
    if (indexChanged) this.notify('panel');
  };

  private onKeydown = (e: KeyboardEvent) => {
    const s = this.session;
    if (!s?.cues.length || !this.settings.enabled || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return;
    const target = e.composedPath()[0] as HTMLElement | undefined;
    if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    const action: Record<string, () => void> = {
      KeyA: () => this.goTo(s.index - 1),
      KeyS: () => this.goTo(s.index),
      KeyD: () => this.goTo(s.index + 1),
      KeyQ: () => this.save({ autoPause: !this.settings.autoPause }),
    };
    const fn = action[e.code];
    if (!fn) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) fn();
  };

  restart = () => {
    const id = this.currentId();
    this.closePopup();
    this.translator?.destroy?.();
    this.translator = null;
    this.translateVisible = false;
    this.session = id ? {
      id, tracks: null, captured: null, cues: [], domCues: [], fallback: false,
      diag: null, fetchAttempts: [], domSeen: false, index: -1, held: null,
      prevT: null, shown: null, title: '', loadStartedAt: Date.now(),
    } : null;
    if (!this.session) {
      this.overlayHost?.remove();
      this.panelHost?.remove();
      document.documentElement.classList.remove('fk-active');
      this.notifyAll();
      return;
    }
    this.onNeedUi?.();
    this.statusText = '';
    this.mount();
    this.applySettings();
    this.notifyAll();
    this.startDomFallback();
    void this.load(this.session);
  };

  async init() {
    // Netflix/YouTube自身の字幕を隠すCSSはShadow DOMの外に要る。
    const style = document.createElement('style');
    style.textContent = '.fk-active .ytp-caption-window-container, .fk-active .player-timedtext { display: none !important; }';
    (document.head ?? document.documentElement).append(style);

    window.addEventListener('message', this.onPageEvent);
    window.addEventListener('keydown', this.onKeydown, true);

    const stored = await browser.storage.local.get(['settings', 'words']);
    this.settings = { ...DEFAULT_SETTINGS, ...(stored.settings as Partial<Settings> | undefined) };
    // 0.2.0: Netflixでも字幕一覧を最初から開く(一度だけ)。
    if (!this.settings.panelV2) {
      this.settings.panelV2 = true;
      this.settings.drawer = true;
      void browser.storage.local.set({ settings: this.settings });
    }
    this.setWords((stored.words as Words | undefined) ?? {});
    browser.storage.onChanged.addListener((ch) => {
      if (ch.words) this.setWords((ch.words.newValue as Words | undefined) ?? {});
      if (ch.settings) {
        this.settings = { ...DEFAULT_SETTINGS, ...(ch.settings.newValue as Partial<Settings> | undefined) };
        this.applySettings();
        this.notify('panel', 'overlay');
      }
    });
    setInterval(this.tick, 50);
    setInterval(() => {
      if (this.currentId() !== (this.session?.id ?? null)) this.restart();
      else this.mount();
    }, 500);
    this.restart();
  }
}

export const fk = new Controller();
