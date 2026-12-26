// React UI。字幕オーバーレイ+単語ポップアップと、右パネル(字幕一覧)の2つのShadow DOMに描画する。
import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { tokenize, transcriptText } from '../../utils/captions';
import type { Cue, Settings } from '../../utils/types';
import { fk, LANGS } from './controller';

function useChannel(channel: 'panel' | 'overlay' | 'diag' | 'popup') {
  useSyncExternalStore(fk.subscribe(channel), fk.getVersion(channel));
}

const fmtTime = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  const sec = String(Math.floor(s % 60)).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

// ---------- オーバーレイ+ポップアップ ----------
export function OverlayApp() {
  useChannel('overlay');
  useChannel('popup');
  const s = fk.session;
  const cue = s && s.shown && s.shown !== 'none' ? s.shown : null;
  const p = fk.popup;
  return (
    <>
      <div
        className={`fk-overlay${cue ? '' : ' fk-empty'}`}
        hidden={!fk.active}
        data-trans={fk.settings.trans}
        style={{ '--fk-size': `${fk.settings.size}px` } as React.CSSProperties}
        onClick={stop} onDoubleClick={stop} onMouseDown={stop} onPointerDown={stop}
        onMouseLeave={fk.scheduleClose}
        onMouseEnter={fk.cancelClose}
      >
        <div className="fk-line" lang={fk.settings.learn}>
          {cue && tokenize(cue.text).map((t, i) => (t.word ? (
            <span
              key={`${cue.start}-${i}`}
              className={fk.isSaved(t.text) ? 'fk-word fk-saved' : 'fk-word'}
              onMouseEnter={(e) => fk.hoverWord(e.currentTarget, t.text, cue)}
              onMouseLeave={fk.leaveWord}
              onClick={(e) => fk.clickWord(e.currentTarget, t.text, cue)}
            >{t.text}</span>
          ) : <span key={`${cue.start}-${i}`}>{t.text}</span>))}
        </div>
        <div className="fk-trans" lang={fk.settings.native}>{cue?.trans ?? ''}</div>
      </div>
      {p && (
        <div
          className="fk-popup"
          style={{ left: p.left, bottom: p.bottom }}
          onClick={stop} onDoubleClick={stop} onMouseDown={stop} onPointerDown={stop}
          onMouseEnter={fk.cancelClose} onMouseLeave={fk.scheduleClose}
        >
          <div className="fk-pop-head">
            <strong>{p.key}</strong>
            <span className="fk-ipa">{p.ipa}</span>
            <button type="button" className="fk-speak" aria-label="発音を聞く" onClick={() => fk.speak(p.word)}>発音</button>
          </div>
          <p className="fk-meaning">{p.meaning}</p>
          <button type="button" className="fk-save" onClick={() => { void fk.toggleSaveWord(); }}>
            {Object.hasOwn(fk.words, p.key) ? '単語帳から外す' : '単語帳に保存'}
          </button>
        </div>
      )}
    </>
  );
}

// ---------- パネル ----------
function Toggle({ k, label, hint }: { k: 'enabled' | 'autoPause' | 'loop'; label: string; hint: string }) {
  return (
    <button
      type="button" className="fk-toggle" title={hint}
      aria-pressed={fk.settings[k]}
      onClick={() => fk.save({ [k]: !fk.settings[k] })}
    >{label}</button>
  );
}

function SettingSelect({ k, label, options, reload }: {
  k: keyof Settings; label: string; options: Record<string, string>; reload?: boolean;
}) {
  return (
    <label className="fk-field">{label}
      <select
        value={String(fk.settings[k])}
        onChange={(e) => {
          const value = k === 'size' ? Number(e.target.value) : e.target.value;
          fk.save({ [k]: value } as Partial<Settings>);
          if (reload) fk.restart();
        }}
      >
        {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  );
}

const Row = memo(function Row({ cue, index, active, trans }: { cue: Cue; index: number; active: boolean; trans: string }) {
  return (
    <div
      className={`fk-row${active ? ' fk-now' : ''}`}
      data-i={index} role="button" tabIndex={0} title="クリックでこの場面へ"
      onClick={() => fk.goTo(index)}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) fk.goTo(index); }}
    >
      <span className="fk-time">{fmtTime(cue.start)}</span>
      <span className="fk-row-text">{cue.text}</span>
      <button
        type="button" className="fk-copy" title="この文をコピー"
        onClick={(e) => {
          e.stopPropagation();
          void fk.copyText(cue.trans ? `${cue.text}\n${cue.trans}` : cue.text, '文をコピーしました');
        }}
      >コピー</button>
      <span className="fk-row-trans">{trans}</span>
    </div>
  );
});

// 診断はコピーに頼らず、選択可能なテキストとして常に見られるようにする。
function DiagBox() {
  useChannel('diag');
  const [open, setOpen] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const text = fk.diagText();
  const selectAll = () => {
    setOpen(true);
    requestAnimationFrame(() => { areaRef.current?.focus(); areaRef.current?.select(); });
  };
  return (
    <div className="fk-diag">
      <div className="fk-diag-line" title="取得の診断(常時表示)">{fk.diagLine()}</div>
      <details open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary>診断情報</summary>
        <textarea
          ref={areaRef} className="fk-diag-text" readOnly value={text}
          rows={10} aria-label="診断情報(URLの署名は除去済み)"
          onFocus={(e) => e.target.select()}
        />
        <div className="fk-diag-actions">
          <button type="button" className="fk-copyall" onClick={selectAll}>全選択</button>
          <button
            type="button" className="fk-copyall"
            onClick={async () => { if (!await fk.copyText(text, '診断情報をコピーしました')) selectAll(); }}
          >診断情報をコピー</button>
        </div>
      </details>
    </div>
  );
}

export function PanelApp() {
  useChannel('panel');
  const s = fk.session;
  const listRef = useRef<HTMLDivElement>(null);
  const index = s?.index ?? -1;

  // 現在行へ自動スクロール(一覧にマウスが乗っている間は止める)。
  useEffect(() => {
    const list = listRef.current;
    if (!list || index < 0) return;
    const row = list.children[index] as HTMLElement | undefined;
    if (row && !list.matches(':hover')) {
      list.scrollTop = row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2;
    }
  }, [index, s?.cues, fk.tab, fk.settings.drawer]);

  const saved = Object.values(fk.words).sort((a, b) => b.addedAt - a.addedAt);
  const panelHidden = fk.isNetflix && !fk.settings.drawer;

  return (
    <>
      {fk.isNetflix && (
        <button
          type="button" className="fk-tab" aria-expanded={fk.settings.drawer}
          onClick={(e) => { stop(e); fk.save({ drawer: !fk.settings.drawer }); }}
        >字幕一覧</button>
      )}
      <section
        className={`fk-panel${fk.isNetflix ? ' fk-drawer' : ''}`}
        aria-label="Futakoto" hidden={panelHidden}
        onClick={stop} onMouseDown={stop} onPointerDown={stop}
        onKeyDown={(e) => { if ((e.target as HTMLElement).matches('select, textarea, input')) e.stopPropagation(); }}
      >
        <header className="fk-head">
          <strong>Futakoto</strong>
          <Toggle k="enabled" label="字幕" hint="二言語字幕の表示" />
          <Toggle k="autoPause" label="1文停止" hint="1文ごとに止める (Q)" />
          <Toggle k="loop" label="1文リピート" hint="今の文を繰り返す" />
        </header>
        <details className="fk-settings">
          <summary>設定と操作</summary>
          <div className="fk-fields">
            <SettingSelect k="learn" label="学ぶ言語" options={LANGS} reload />
            <SettingSelect k="native" label="訳の言語" options={LANGS} reload />
            <SettingSelect k="trans" label="訳の表示" options={{ show: '常に表示', hover: 'ぼかす(重ねると表示)', hide: '隠す' }} />
            <SettingSelect k="size" label="文字の大きさ" options={{ 22: '小', 28: '中', 36: '大', 44: '特大' }} />
            <label className="fk-field">再生速度
              <select
                defaultValue="1"
                onChange={(e) => { const v = fk.video(); if (v) v.playbackRate = Number(e.target.value); }}
              >
                {[0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].map((v) => <option key={v} value={v}>{v}倍</option>)}
              </select>
            </label>
          </div>
          <p className="fk-keys">A 前の文 / S もう一度 / D 次の文 / Q 1文停止</p>
        </details>
        <div className="fk-tabs" role="tablist">
          <button type="button" className="fk-tabbtn" aria-selected={fk.tab === 'subs'} onClick={() => fk.showTab('subs')}>字幕</button>
          <button type="button" className="fk-tabbtn" aria-selected={fk.tab === 'saved'} onClick={() => fk.showTab('saved')}>保存済み</button>
          <button
            type="button" className="fk-copyall" title="英語全文(訳付き)をコピー"
            onClick={() => { void fk.copyText(transcriptText(s?.cues ?? []), '全文をコピーしました'); }}
          >全文コピー</button>
        </div>
        {fk.statusText && <div className="fk-status" role="status">{fk.statusText}</div>}
        {fk.translateVisible && (
          <button
            type="button" className="fk-translate" disabled={fk.translateDisabled}
            onClick={() => { void fk.startTranslator(); }}
          >Chromeの翻訳で日本語訳を付ける</button>
        )}
        <DiagBox />
        {fk.tab === 'subs' ? (
          <div className="fk-list" ref={listRef}>
            {(s?.cues ?? []).map((cue, i) => <Row key={i} cue={cue} index={i} active={i === index} trans={cue.trans ?? ''} />)}
          </div>
        ) : (
          <div className="fk-list fk-saved-list">
            {saved.length ? saved.map((w) => (
              <div className="fk-saved-row" key={w.word}>
                <strong>{w.word}</strong>
                <span className="fk-saved-meaning">{(w.meaning ?? '').split('\n')[0]}</span>
                <span className="fk-row-trans">{w.sentence ?? ''}</span>
                <button
                  type="button" className="fk-copy" title="例文をコピー"
                  onClick={() => { void fk.copyText(w.sentence ?? w.word, '例文をコピーしました'); }}
                >コピー</button>
              </div>
            )) : <p className="fk-status">保存した単語はまだありません。字幕の単語に重ねて保存できます。</p>}
          </div>
        )}
      </section>
    </>
  );
}
