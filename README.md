# Futakoto

YouTubeとNetflixに二言語字幕、単語の意味調べ、1文ごとの停止、単語帳を追加するChrome拡張機能です。
WXT + TypeScript + React版(0.3.0)。

注: アイコン画像(`public/icon/16.png` / `48.png` / `128.png`)はこのリポジトリに含まれていません。
ビルド・読み込み自体は可能ですが、アイコンを表示したい場合は上記パスにPNGを置いてください。

## 入れ方(開発版)
1. `npm install && npm run build`
2. Chromeで `chrome://extensions` を開き、右上の「デベロッパーモード」をオンにする
3. 「パッケージ化されていない拡張機能を読み込む」で `.output/chrome-mv3` フォルダを選ぶ
4. Language Reactorをオフにし、開いているYouTube・Netflixのタブを再読み込みする

zip(`futakoto-wxt-0.3.0.zip`)を使う場合は、展開して中身のフォルダを同じ手順で読み込む。

注意: 読み込むフォルダが変わると拡張機能IDが変わり、単語帳・設定は引き継がれません。
旧版の単語帳ページで「バックアップ(JSON)」を書き出し、新版の単語帳ページで
「バックアップを読み込む」と移行できます(保存キーは `settings` / `words` で互換)。

## 操作
A 前の文 / S もう一度 / D 次の文 / Q 1文停止のオン・オフ。単語に重ねると意味、クリックで発音。ツールバーのアイコンで単語帳を開く。

右側の字幕一覧はNetflixでも最初から開きます。「字幕」タブで全文を眺め、行クリックでその場面へ移動、行の「コピー」でその文、「全文コピー」で英語全文(訳付き)をコピーできます。「保存済み」タブには保存した単語と例文が出ます。

字幕が取得できないときは、一覧の上に理由と診断の1行表示(hook応答/マニフェスト検出数/言語/fetchステータス/DOM字幕の有無)が出ます。「診断情報」を開くと、URLの署名を除いたJSONを選択可能なテキストで確認できます。Netflixでは画面の字幕を拾って一覧に表示します(フォールバック。字幕一覧が届けば自動で本物に差し替わります)。

## データの扱い
設定と単語帳はこのブラウザの中だけに保存。英和辞書は同梱(`public/dict/`)。同梱の辞書に意味か発音記号がない英単語だけ、dictionaryapi.devへ問い合わせる(文は送らない)。

## 開発
- `npm run dev` 開発ビルド(HMR)
- `npm run build` 本番ビルド(`.output/chrome-mv3`)
- `npm run zip` 配布zip
- `npm run compile` 型チェック
- `npm test` 単体テスト(vitest)

構成: `entrypoints/page-hook.content.ts`(MAIN world、document_startでNetflix/YouTubeの字幕情報を捕捉)、
`entrypoints/content/`(ロジック=controller.ts、React UI=ui.tsx、Shadow DOMにマウント)、
`entrypoints/background.ts`(辞書・字幕取得)、`entrypoints/words/`(単語帳ページ)、
`utils/`(字幕解析・見出し語・書き出し)。

辞書データ: [EJDict-hand](https://github.com/kujirahand/EJDict)(パブリックドメイン)
