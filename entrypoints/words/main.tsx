import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { toAnki, toCsv } from '../../utils/export';
import type { Settings, WordEntry, Words } from '../../utils/types';
import './style.css';

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function App() {
  const [words, setWords] = useState<WordEntry[]>([]);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const set = (all: Words | undefined) =>
      setWords(Object.values(all ?? {}).sort((a, b) => b.addedAt - a.addedAt));
    void browser.storage.local.get('words').then((r) => set(r.words as Words | undefined));
    const listener = (ch: Record<string, { newValue?: unknown }>) => {
      if (ch.words) set(ch.words.newValue as Words | undefined);
    };
    browser.storage.onChanged.addListener(listener);
    return () => browser.storage.onChanged.removeListener(listener);
  }, []);

  const hits = words.filter((w) =>
    [w.word, w.meaning, w.sentence, w.translation].join(' ').toLowerCase().includes(query.trim().toLowerCase()));

  const remove = async (word: string) => {
    const all = ((await browser.storage.local.get('words')).words ?? {}) as Words;
    delete all[word];
    await browser.storage.local.set({ words: all });
  };

  // 旧版(別フォルダ=別拡張ID)からの移行用に、単語帳と設定をJSONで出し入れできる。
  const exportJson = async () => {
    const stored = await browser.storage.local.get(['words', 'settings']);
    download('futakoto-backup.json', JSON.stringify(stored, null, 2));
  };
  const importJson = async (file: File) => {
    try {
      const data = JSON.parse(await file.text()) as { words?: Words; settings?: Settings };
      if (!data.words || typeof data.words !== 'object') throw new Error('wordsがありません');
      const current = ((await browser.storage.local.get('words')).words ?? {}) as Words;
      const merged = { ...data.words, ...current };
      await browser.storage.local.set({
        words: merged,
        ...(data.settings ? { settings: data.settings } : {}),
      });
      setMessage(`${Object.keys(data.words).length}語を読み込みました(既存の単語は上書きしていません)。`);
    } catch (e) {
      setMessage(`読み込みに失敗しました: ${(e as Error).message}`);
    }
  };

  return (
    <>
      <header>
        <h1>単語帳</h1><span id="count">{words.length}語</span>
        <input
          id="search" type="search" placeholder="単語・意味・例文を検索" aria-label="検索"
          value={query} onChange={(e) => setQuery(e.target.value)}
        />
        <button id="anki" disabled={!words.length} onClick={() => download('futakoto-anki.txt', toAnki(words))}>Anki用に書き出す</button>
        <button id="csv" disabled={!words.length} onClick={() => download('futakoto-words.csv', toCsv(words))}>CSVで書き出す</button>
        <button disabled={!words.length} onClick={() => { void exportJson(); }}>バックアップ(JSON)</button>
        <button onClick={() => fileRef.current?.click()}>バックアップを読み込む</button>
        <input
          ref={fileRef} type="file" accept="application/json" hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void importJson(f); e.target.value = ''; }}
        />
      </header>
      {message && <p className="soft" role="status">{message}</p>}
      <main id="list">
        {hits.map((w) => (
          <article key={w.word}>
            <section><h2>{w.word}</h2><p className="soft">{w.ipa}</p></section>
            <div>
              <p>{w.meaning}</p>
              <p className="sentence">{w.sentence}</p>
              <p className="soft">{w.translation}</p>
              <a className="soft" href={w.url} target="_blank" rel="noreferrer">{w.title || '動画を開く'}</a>
            </div>
            <button aria-label={`${w.word}を削除`} onClick={() => { void remove(w.word); }}>削除</button>
          </article>
        ))}
        {!hits.length && (
          <p className="soft">
            {words.length ? '一致する単語はありません。' : '動画の字幕で単語に重ね、「単語帳に保存」を押すとここに並びます。'}
          </p>
        )}
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
