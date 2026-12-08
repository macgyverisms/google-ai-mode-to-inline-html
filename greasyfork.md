Google 検索の **AI モード**の会話を、吹き出し・見出し・表などの見た目を保ったまま、`style` 属性だけの HTML に変換します。アメブロのように CSS が使えないブログに貼り付けることを想定し、文字数をできるだけ節約します。LINE などに貼る用のテキストにも変換できます。

## 使い方

AI モードの会話を表示すると、画面の端に「**ログをHTML化**」「**LINE用テキスト**」のボタンが出ます（スマホでは「HTML化」「LINE用」）。

- **ログをHTML化**：変換画面でプレビュー・編集してから、「HTMLをコピー」または「.html で保存」
- **LINE用テキスト**：見出しや表を記号で表したプレーンテキストに変換して、コピー・保存・共有

アメブロでは、記事の編集画面を「HTML 表示」に切り替えてから貼り付けてください。

## 主な機能

- 質問は右寄せの吹き出し、回答の見出し・箇条書き・表・太字・色などを再現
- 本文の書式（文字の大きさ・色）は貼り付け先の既定に任せて文字数を節約
- 数式（KaTeX / MathJax / MathML / `\(…\)`）は、簡単な式は Unicode や `<sup>`/`<sub>`、分数・根号は MathML、ラベル付き矢印は罫線で表現
- 出典（引用元）を入れるかどうかを選択可能
- 画像は入れない設定が既定（アメブロの文字数を消費しないため）

## 対応環境

- Chrome / Edge / Firefox ＋ Tampermonkey
- Mac / iPhone / iPad の Safari ＋ Userscripts

## 権限について

`@connect *` と `GM_xmlhttpRequest` は、回答内の画像を埋め込むときに、別のサイトにある画像を取得するためだけに使います。会話の内容をどこかに送信することはありません。

## 注意

- Google 側の画面構造に依存しているため、Google の仕様変更で動かなくなることがあります。不具合は [ameblo のメッセージ](https://msg.ameba.jp/pub/send/index?toAmebaId=macgyverisms)か，[GitHub の Issues](https://github.com/macgyverisms/google-ai-mode-to-inline-html/issues) か、このページのフィードバックで教えてください。
- アメブロは1記事あたり6万字（全角は2字換算）が上限です。

---

**English:** Converts Google Search *AI Mode* conversations into compact HTML that uses only inline `style` attributes (for blogs that do not allow CSS, such as Ameblo), or into plain text. Click "ログをHTML化" (HTML) or "LINE用テキスト" (plain text) on the AI Mode page. Source: [GitHub](https://github.com/macgyverisms/google-ai-mode-to-inline-html)
