# vendor/chartjs（グラフを描く部品）【STEP 9-2】

「📊 グラフ・分析」の画面で、グラフを**この端末の中で**描くための部品です。
このフォルダから読み込み、外部のサーバー（CDN など）には通信しません。

## 入手元（npm 公式 registry.npmjs.org・2026-12-08 に取得）

| パッケージ | バージョン | ライセンス | 取得したファイル（sha512 は npm の公表値と一致を確認済み） |
|---|---|---|---|
| chart.js | 4.6.3 | MIT | chart.js-4.6.3.tgz（1,689,859 バイト・sha512-KbF9XJ3USE/eqhh5yNJh5fNIu/yDtVabYaNk2SueG86wpmN4XPAp+EAiOsTMQWdvnhUEDfvqd3RJuM37cWEKXg==） |

## このフォルダのファイル

| ファイル | 元のファイル | 内容 |
|---|---|---|
| chart.umd.min.js | chart.js/dist/chart.umd.min.js（222,343 バイト） | グラフを描く部品（中に @kurkle/color 0.6.6・MIT を含む） |
| LICENSE.md | chart.js/LICENSE.md | ライセンス（MIT） |

- ファイルの中身は変更していません。
- 料金はかかりません。APIキーも不要です。通信もしません（ファイルの中の URL は、著作権表示のコメントだけです）。
- ファイルの最後に `sourceMappingURL=chart.umd.min.js.map` という開発者向けの1行があります。ブラウザの開発者ツールを開いたときだけ、同じフォルダの .map を探しに行くことがあります（このフォルダには置いていないので、見つからないだけで動作には影響しません）。
- グラフの画面を開いたときだけ読み込みます。ほかの画面では読み込みません。
