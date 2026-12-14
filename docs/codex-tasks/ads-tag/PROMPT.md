あなたは hp-vlog（mori-zeirishi.net の Netlify サイト）のリポジトリで作業します。

## やること

`docs/codex-tasks/ads-tag/01-google-ads-tag.md` を最初に全部読み、R1〜R3 を実装し、R4 の試験 1〜7 を作って通してください。

- 作業ブランチはチェックアウト済みです。ブランチを切り替えないでください。
- 指示書の「変更してよいファイル」以外は変えないでください。ついでの整理・書式の変更もしないでください。
- 指示書と実際のコードが食い違っていて判断が要る場合は、勝手に決めず、最終報告に【要判断】として書いてください。

## 環境の注意

- 隔離の中ではネットワークが使えません。`npm ci` は済んでいます。依存パッケージは足さないでください。
- 隔離の中では `.git` に書けないので、コミットはできません。変更を作業ツリーに残して終えてください。
- 隔離の中では子プロセスで node を起動する試験が EPERM で落ちることがあります。それが原因の失敗は、試験名と「隔離による EPERM」と書いて報告してください。

## 確かめること

1. `node scripts/lib/__tests__/test-google-ads-tag.js`
2. 既存の関連試験: `node scripts/lib/__tests__/test-contact-transition.js`、`node scripts/lib/__tests__/test-pickup-links.js`、`node scripts/lib/__tests__/test-service-segments.js`、`node scripts/lib/__tests__/test-seo-structure.js`、`node scripts/lib/__tests__/test-performance-basics.js`
3. `npm run build`（最後に `[build] Google 広告タグ: <件数> ページ` が出ること）と `npm run validate`
4. `git status` と `git diff --stat` で、指示書に無いファイルが変わっていないこと。build が作る git 管理外の生成物は気にしなくてよい。

## 最終報告に書くこと（日本語）

- 変更したファイルの一覧と、R1〜R4 をどこでどう実装したか（1〜3 行ずつ）
- 試験の結果（通った数・落ちた試験の名前とエラー）
- 【要判断】があればその内容
