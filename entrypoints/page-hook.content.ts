// ページ側(MAIN world)で動く部分。プレイヤーが読み込む字幕の情報を拡張機能へ渡し、操作を受け取る。
// document_startで仕掛けないと、Netflixのマニフェスト取得に間に合わない。
import { findNetflixManifests, type NetflixManifest } from '../utils/captions';
import type { HookDiag, Track } from '../utils/types';

export default defineContentScript({
  matches: ['https://www.youtube.com/*', 'https://www.netflix.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    const emit = (type: string, data: Record<string, unknown>) =>
      window.postMessage({ fk: 'evt', type, ...data }, location.origin);
    const commands: Record<string, (data: any) => void> = {};
    window.addEventListener('message', (e) => {
      if (e.source === window && e.data?.fk === 'cmd' && Object.hasOwn(commands, e.data.type)) {
        commands[e.data.type]!(e.data);
      }
    });
    // 診断用。字幕が取れないとき、どこで止まったかを拡張機能側へ伝える。
    const diag: HookDiag = { hookInstalled: true, installedAt: Date.now(), site: location.hostname };

    if (location.hostname === 'www.youtube.com') {
      const captured = new Map<string, string>(); // videoId -> プレイヤーが使った字幕URL
      const note = (raw: unknown) => {
        try {
          const url = new URL(String(raw), location.origin);
          if (url.pathname !== '/api/timedtext') return;
          const videoId = url.searchParams.get('v') ?? '';
          captured.set(videoId, url.href);
          emit('timedtext', { videoId, url: url.href });
        } catch { /* 字幕以外のURL */ }
      };
      const open = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method: string, url: string | URL, ...rest: any[]) {
        note(url);
        return (open as any).call(this, method, url, ...rest);
      };
      const nativeFetch = window.fetch;
      window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
        note(input instanceof Request ? input.url : input);
        return nativeFetch.call(this, input, init);
      };

      const player = () => document.getElementById('movie_player') as any;
      commands.tracks = ({ videoId }: { videoId: string }) => {
        emit('diag', { videoId, diag: { ...diag, capturedTimedtext: captured.has(videoId) } });
        const res = player()?.getPlayerResponse?.();
        if (res?.videoDetails?.videoId !== videoId) return;
        const list = res.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
        emit('tracks', {
          videoId, title: res.videoDetails.title,
          tracks: list.map((t: any): Track => ({ lang: t.languageCode, auto: t.kind === 'asr', url: t.baseUrl })),
        });
        if (captured.has(videoId)) emit('timedtext', { videoId, url: captured.get(videoId) });
      };
      // 字幕を一度オンにして、プレイヤー自身に字幕を読み込ませる。
      commands.trigger = ({ lang, auto }: { lang: string; auto?: boolean }) => {
        const p = player();
        p?.loadModule?.('captions');
        p?.setOption?.('captions', 'track', {});
        setTimeout(() => p?.setOption?.('captions', 'track', { languageCode: lang, ...(auto && { kind: 'asr' }) }), 300);
      };
      commands.seek = ({ time }: { time: number }) => player()?.seekTo?.(time, true);
    } else {
      // Netflix: マニフェストはMSL暗号化されて届き、プレイヤーが復号してJSON.parseする。
      // そのJSON.parseと、要求側のJSON.stringifyを捕まえるのが唯一の入口。
      // 2026年6月にフィールド名が変わった(textTracks/downloadables/viewableId)ため新旧両対応。
      const PROFILES = ['webvtt-lssdh-ios8', 'dfxp-ls-sdh'];
      const manifests = new Map<string, Track[]>(); // movieId -> tracks
      const parse = JSON.parse;
      const stringify = JSON.stringify;
      Object.assign(diag, {
        profilesInjected: 0, showAllSubDubTracksSet: 0,
        manifestsSeen: 0, manifestsWithTracks: 0, lastManifest: null,
        fetchSniffed: 0, xhrSniffed: 0,
      });

      // 要求側: テキスト形式の字幕も返してもらい、全言語のURLを最初から揃える。
      // supportsPartialHydrationがある要求では showAllSubDubTracks を立てないと
      // 選択中の1言語しかURLが入ってこない(Language Reactorと同じ手)。
      const tweakRequest = (o: any, depth = 0): void => {
        if (!o || typeof o !== 'object' || depth > 8) return;
        if ('supportsPartialHydration' in o && !o.showAllSubDubTracks) {
          o.showAllSubDubTracks = true;
          diag.showAllSubDubTracksSet = (diag.showAllSubDubTracksSet ?? 0) + 1;
        }
        if (Array.isArray(o.profiles) && o.profiles.some((p: unknown) => typeof p === 'string' && /dfxp|webvtt|imsc|simplesdh/.test(p))) {
          let added = false;
          for (const p of [...PROFILES].reverse()) {
            if (!o.profiles.includes(p)) { o.profiles.unshift(p); added = true; }
          }
          if (added) diag.profilesInjected = (diag.profilesInjected ?? 0) + 1;
        }
        for (const k of Object.keys(o)) tweakRequest(o[k], depth + 1);
      };
      JSON.stringify = function (value: any, ...rest: any[]) {
        try { if (value && typeof value === 'object') tweakRequest(value); } catch { /* 元の処理を優先 */ }
        return (stringify as any).call(this, value, ...rest);
      };

      const noteManifest = ({ movieId, tracks, fields }: NetflixManifest) => {
        diag.manifestsSeen = (diag.manifestsSeen ?? 0) + 1;
        diag.lastManifest = { movieId, ...fields, usableTracks: tracks.length };
        // 診断は字幕URLが無くても必ず送る(どこで止まったか分かるように)。
        emit('diag', { videoId: movieId, diag: { ...diag, knownMovieIds: [...manifests.keys()] } });
        if (!movieId || !tracks.length) return;
        diag.manifestsWithTracks = (diag.manifestsWithTracks ?? 0) + 1;
        // 後から届いたマニフェストの方が言語が多いことがあるので、置き換えずに統合する。
        const prev = manifests.get(movieId) ?? [];
        const key = (t: Track) => `${t.lang}|${t.cc}|${t.forced}`;
        const merged = new Map(prev.map((t) => [key(t), t]));
        for (const t of tracks) merged.set(key(t), t);
        manifests.set(movieId, [...merged.values()]);
        // 再生中なら待たせずに渡す(content側がvideoIdで照合する)。
        emit('tracks', { videoId: movieId, title: document.title, tracks: manifests.get(movieId) });
        emit('diag', { videoId: movieId, diag: { ...diag, knownMovieIds: [...manifests.keys()] } });
      };
      const scan = (v: unknown) => {
        try { for (const m of findNetflixManifests(v)) noteManifest(m); } catch { /* 元の処理を優先 */ }
      };
      JSON.parse = function (...args: any[]) {
        const v = (parse as any).apply(this, args);
        // 大きなJSON全部を走査すると重いので、字幕らしい文字列があるときだけ。
        if (typeof args[0] === 'string' && /textTracks|timedtexttracks/.test(args[0])) scan(v);
        return v;
      };
      // response.json() は上のJSON.parse差し替えを通らないことがあるため、
      // 通信の応答そのものからもマニフェストを探す(MSL暗号化時はここでは読めない)。
      const sniff = (text: string, kind: 'fetchSniffed' | 'xhrSniffed') => {
        if (!text || !/textTracks|timedtexttracks/.test(text)) return;
        diag[kind] = (diag[kind] ?? 0) + 1;
        try { scan(parse(text)); } catch { /* JSONでなければ無視 */ }
      };
      const nativeFetch = window.fetch;
      window.fetch = function (...args: any[]) {
        const p = (nativeFetch as any).apply(this, args);
        p.then((res: Response) => {
          try {
            const type = res.headers.get('content-type') ?? '';
            const len = Number(res.headers.get('content-length') ?? 0);
            if (/json|text/.test(type) && len < 5_000_000) {
              res.clone().text().then((t) => sniff(t, 'fetchSniffed'), () => {});
            }
          } catch { /* 読めなくても再生は続く */ }
        }, () => {});
        return p;
      };
      const xhrSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (...args: any[]) {
        this.addEventListener('load', () => {
          try {
            const type = this.getResponseHeader('content-type') ?? '';
            if (/json|text/.test(type) && typeof this.responseText === 'string' && this.responseText.length < 5_000_000) {
              sniff(this.responseText, 'xhrSniffed');
            }
          } catch { /* responseType次第で読めない */ }
        });
        return (xhrSend as any).apply(this, args);
      };
      commands.tracks = ({ videoId }: { videoId: string }) => {
        emit('diag', { videoId, diag: { ...diag, knownMovieIds: [...manifests.keys()] } });
        if (manifests.has(videoId)) {
          emit('tracks', { videoId, title: document.title, tracks: manifests.get(videoId) });
        }
      };
      // Netflixはvideo要素を直接シークするとエラーになるため、プレイヤーのAPIを使う。
      commands.seek = ({ time }: { time: number }) => {
        const api = (window as any).netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
        const ids: string[] = api?.getAllPlayerSessionIds?.() ?? [];
        const id = ids.filter((s) => s.startsWith('watch')).at(-1) ?? ids[0];
        if (id) api.getVideoPlayerBySessionId(id).seek(Math.round(time * 1000));
      };
    }
  },
});
