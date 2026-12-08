# vendor/tesseract（画像の文字読み取りの部品）【STEP 7-2】

「📷 画像から入力」で、画像の文字を**この端末の中で**読み取るための部品です。
すべてこのフォルダから読み込み、外部のサーバー（CDN など）には通信しません。

## 入手元（npm 公式 registry.npmjs.org・2026-12-07 に取得）

| パッケージ | バージョン | ライセンス | 取得したファイル（sha512 は npm の公表値と一致を確認済み） |
|---|---|---|---|
| tesseract.js | 7.0.0 | Apache-2.0 | tesseract.js-7.0.0.tgz（sha512-exPBkd+z+wM1BuMkx/Bjv43OeLBxhL5kKWsz/9JY+DXcXdiBjiAch0V49QR3oAJqCaL5qURE0vx9Eo+G5YE7mA==） |
| tesseract.js-core | 7.0.0 | Apache-2.0 | tesseract.js-core-7.0.0.tgz（sha512-WnNH518NzmbSq9zgTPeoF8c+xmilS8rFIl1YKbk/ptuuc7p6cLNELNuPAzcmsYw450ca6bLa8j3t0VAtq435Vw==） |
| @tesseract.js-data/jpn | 1.0.0 | MIT | jpn-1.0.0.tgz（sha512-nUq2xHUjiWE6FRqkvLIIbByLZ39B8qNaBSOnVP4XIKGPKtZ1e0hiRnK7WhPfl8A+Fe7aNE1u/QoXXUym3TbSCA==） |

## このフォルダのファイル

| ファイル | 元のファイル | 内容 |
|---|---|---|
| tesseract.esm.min.js | tesseract.js/dist/tesseract.esm.min.js | 読み取りを始める部品（アプリから読み込む） |
| worker.min.js | tesseract.js/dist/worker.min.js | 裏で読み取りを行う部品（Web Worker） |
| core/tesseract-core-*-lstm.wasm.js | tesseract.js-core/ | 読み取りエンジン。端末の性能（SIMD）に合わせて、3つのうち1つだけを読み込む |
| lang/jpn.traineddata.gz | @tesseract.js-data/jpn/4.0.0_best_int/ | 日本語（英数字を含む）の文字データ |
| LICENSE-tesseract.js.md・*.LICENSE.txt | tesseract.js | ライセンス（Apache-2.0。中に含まれる部品の MIT・BSD 表記） |
| core/LICENSE-tesseract.js-core | tesseract.js-core | ライセンス（Apache-2.0） |
| lang/package-tesseract.js-data-jpn.json | @tesseract.js-data/jpn | パッケージの情報（ライセンス：MIT） |

- ファイルの中身は変更していません。
- 文字データは、初めて読み取るときにブラウザの中（IndexedDB の `keyval-store`）にも保存され、2回目からはそこから読みます。家計簿のデータ（`my-money`）とは別の場所です。
- 料金はかかりません。APIキーも不要です。
