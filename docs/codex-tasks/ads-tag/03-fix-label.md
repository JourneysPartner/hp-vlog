# 03 フォーム送信完了のコンバージョンラベルを正しい値に直す（PR #838 修正 2 回目）

作業ブランチ: チェックアウト済み。切り替えない。

## 背景

PR #838 のフォーム送信完了のラベルが写し間違いで、Google 広告のアカウントに存在しない。2026-12-14 にアカウント画面（コンバージョンアクション名「リードフォームの送信」）で読んだ正しい send_to は次のとおり。

```
AW-11052229990/4RiFCIfymp4cEObKjpYp
```

見間違いやすい文字を避けるため、`/` より後ろのラベル部分の文字コード（10 進）を示す。

```
52,82,105,70,67,73,102,121,109,112,52,99,69,79,98,75,106,112,89,112
```

古い（間違った）ラベルは 5〜7 文字目が `C`,`F`,小文字の `l`（67,70,108）。正しいラベルは `F`,`C`,大文字の `I`（70,67,73）。

`data/google-ads.json` と `docs/codex-tasks/ads-tag/01-google-ads-tag.md` は直してある。

## 要件

### L1 `scripts/lib/__tests__/test-google-ads-tag.js`

定数 `CONTACT_LABEL` の値を `'AW-11052229990/4RiFCIfymp4cEObKjpYp'` に変える。この 1 行だけを変える。ほかの試験・行は変えない・消さない・弱めない。

書いたあと、次のコマンドで値の文字コードが上の並びと一致することを確かめる。

```
node -e "const s=require('fs').readFileSync('scripts/lib/__tests__/test-google-ads-tag.js','utf8');const m=s.match(/CONTACT_LABEL = '([^']+)'/);console.log([...m[1].split('/')[1]].map(c=>c.charCodeAt(0)).join(','))"
```

## 変更してよいファイル

- `scripts/lib/__tests__/test-google-ads-tag.js`

上に無いファイルはすべて変えない。依存パッケージは足さない。
