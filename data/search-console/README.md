# data/search-console

サーチコンソールの週次取り込み先。中身の説明と設定手順は `docs/search-console-setup.md`。

- `latest.json` … 最新の取り込みの所在（日別の取り込みの結果は `daily`）
- `report.md` … 週次レポート（管理画面 `/admin/analytics` に表示）
- `changes.json` … サイトの変更の記録（レポートの「変更の前後」のもと。本番に出した変更を人が末尾に足す）
- `YYYYMMDD/` … 取り込み日ごとの 28 日分のデータ（直近12週分を保持）
- `daily/site.json` … サイト全体の日別の数（消さずに貯める。日付は米国太平洋時間）
- `daily/pages-YYYY-MM.json` … ページ別の日別の数（月ごとに 1 ファイル。消さずに貯める）
