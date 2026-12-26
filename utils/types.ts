// Futakoto全体で共有する型。保存データの形は0.2.xと互換を保つ。

export interface Cue {
  start: number;
  end: number;
  text: string;
  trans?: string;
  pending?: boolean;
}

export interface Track {
  lang: string;
  auto?: boolean;
  cc?: boolean;
  forced?: boolean;
  url?: string;
  urls?: string[];
}

export interface Settings {
  enabled: boolean;
  learn: string;
  native: string;
  autoPause: boolean;
  loop: boolean;
  trans: 'show' | 'hover' | 'hide';
  size: number;
  drawer: boolean;
  panelV2?: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true, learn: 'en', native: 'ja', autoPause: false,
  loop: false, trans: 'show', size: 28, drawer: true,
};

export interface WordEntry {
  word: string;
  surface?: string;
  meaning: string;
  ipa: string;
  sentence: string;
  translation: string;
  title: string;
  url: string;
  addedAt: number;
}

export type Words = Record<string, WordEntry>;

// page-hook(MAIN world)から届く診断情報。
export interface HookDiag {
  hookInstalled: boolean;
  installedAt: number;
  site: string;
  capturedTimedtext?: boolean;
  profilesInjected?: number;
  showAllSubDubTracksSet?: number;
  manifestsSeen?: number;
  manifestsWithTracks?: number;
  lastManifest?: {
    movieId: string | null;
    tracksField: string;
    idField: string;
    rawTrackCount: number;
    languages: string[];
    usableTracks: number;
  } | null;
  fetchSniffed?: number;
  xhrSniffed?: number;
  knownMovieIds?: string[];
}

export interface FetchAttempt {
  host: string;
  via: 'background' | 'page';
  status: number;
  bytes?: number;
  error?: string;
}

export type BgMessage =
  | { type: 'lookup'; word: string }
  | { type: 'detail'; word: string }
  | { type: 'fetchText'; url: string };

export interface LookupResult { headword: string; meaning: string; ipa?: string }
export interface DetailResult { ipa: string; definition: string }
export interface FetchTextResult { ok: boolean; status: number; body: string }
