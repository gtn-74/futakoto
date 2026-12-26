// 単語帳の書き出し。
import type { WordEntry } from './types';

const COLS = ['word', 'ipa', 'meaning', 'sentence', 'translation', 'title', 'url'] as const;
// 表計算ソフトで数式として実行されないようにする。
const cell = (v: unknown) => {
  const s = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};
export const toCsv = (words: WordEntry[]) =>
  '﻿' + [COLS.join(','), ...words.map((w) => COLS.map((c) => cell(w[c])).join(','))].join('\r\n');
const html = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\t\r\n]+/g, ' ');
export const toAnki = (words: WordEntry[]) => ['#separator:tab', '#html:true', ...words.map((w) => [
  `${html(w.word)}<br><small>${html(w.sentence)}</small>`,
  [w.ipa, w.meaning, w.translation].filter(Boolean).map(html).join('<br>'),
].join('\t'))].join('\n');
