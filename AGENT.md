# AGENT.md — AI前処理フェーズ指示書（`.fig` → `config/fig-mapping.json`）

このリポジトリは、Figma の `.fig` ファイルから **a-blog cms（Twig）への移植を見据えた Nunjucks サイト** を生成する 2 段階パイプラインを採用しています。

- **Phase 1（AI前処理 — 本指示書の担当範囲）**: `tmp/canvas-tree.json` を解析し、デザイナーの自由なレイヤー命名やキャンバス構成から **ページ構成・共通パーツ・繰り返し要素（ループ）・セマンティックHTMLタグ** を判定し、`config/fig-mapping.json` を生成・更新する。
- **Phase 2（決定論的ビルド — Node.js スクリプト担当）**: `design/*.fig` と `config/fig-mapping.json` を入力として、AI を使わずに決定論的に `.njk` / CSS / 画像 / 静的 HTML（`dist/`）を書き出す。

> **重要:** AI エージェントは `src/*.njk` や `src/_includes/*.njk` を直接手書きせず、必ず **`config/fig-mapping.json`** を更新してください（決定論的ビルドで再生成したときに上書きされないようにするため）。

---

## 1. 作業手順

1. まず `npm run parse` が実行され、`tmp/canvas-tree.json` が最新の状態であることを確認する（未生成なら `npm run parse` を実行する）。
2. `tmp/canvas-tree.json` を読み込み、以下を順に分析する：
   - `canvases[]` の一覧（どのキャンバスが本番デザインか）
   - `symbols[]` の一覧（複数箇所で使われているコンポーネント）
   - 本番デザインキャンバス直下（および `SECTION` 内）の `FRAME` 一覧
3. 下記の判定ルールに従って `config/fig-mapping.json` を生成または更新する（スキーマは `config/fig-mapping.schema.json` に厳密準拠すること）。
4. 更新後、`npm run build` を実行してエラーなく静的サイトが生成されること、および Twig 互換構文チェックを通過することを確認する。

---

## 2. 判定ルール

### 2-1. 対象キャンバス（`source.canvasId`）の選定
デザイナーの `.fig` ファイルには、ワイヤーフレーム・旧案・参考サイト・サムネイル・内部コンポーネント用キャンバスが混在します。

- **除外対象:**
  - `Internal Only Canvas`
  - `Thumbnail` / `Thumnail` / `Cover`
  - `参考` / `Reference` / `Moodboard`
  - `Old` / `Archive` / `旧` / `ボツ`
  - `Components` / `Symbols` / `Design System` / `Style Guide`（パーツ定義専用ページ）
  - ワイヤーフレーム専用キャンバス（`WF`, `Wireframe` 等。ただし本番デザインが無い場合のみ対象）
- **優先対象:**
  - `Design`, `Pages`, `PC`, `Site`, `本番` など、最終デザインページが並んでいるキャンバス。

### 2-2. ページ（`pages[]`）の判定
- 選定キャンバス直下（または `SECTION` 直下）にある `type: "FRAME"` のうち、実ページ相当のサイズ（例: 幅 `320px〜2400px`、高さ `400px` 以上）を持つものをページ候補とする。
- ローディング画面・モーダル単体・アイコン一覧・ボタン一覧・カラーパレット用のフレームはページに含めない。
- **スラッグ（`slug`）規則:**
  - 英小文字・数字・ハイフンのみ（例: `index`, `about`, `concept`, `news`, `news-detail`, `access`, `faq`）。
  - トップページ（`Home`, `Top`, `ホーム`, `トップ`, `1_ホーム` 等）は必ず `slug: "index"`, `outputFile: "index.njk"` とする。
  - すべてのページが重複しない `slug` を持つこと。
  - `title` には日本語の分かりやすいページ名を設定する。

### 2-3. 共通パーツ（`includes[]`）の判定
以下の条件に当てはまるノードを共通パーツとして `includes[]` に抽出し、`src/_includes/<name>.njk` として切り出す：

1. **ヘッダー（`header.njk`）:**
   - ページ上部（`y` が小さい位置）に配置され、全幅に近い（幅がページ幅の 70% 以上）フレームまたは `INSTANCE`。
   - 名前ヒント: `header`, `hdr`, `incl-hdr`, `gnav`, `ナビ`, `ヘッダー` 等。
   - `tag: "header"`, `role: "banner"` を指定。
2. **フッター（`footer.njk`）:**
   - ページ最下部に配置され、全幅に近いフレームまたは `INSTANCE`。
   - 名前ヒント: `footer`, `ftr`, `incl-ftr`, `フッター` 等。
   - `tag: "footer"`, `role: "contentinfo"` を指定。
3. **その他の共通パーツ（CTA・パンくず・サイドバー・お問い合わせバナー等）:**
   - `symbols[]` で `usageCount >= 2` かつ複数ページに出現する大きめのコンポーネント（ボタン1個のような極小UIではなく、セクション単位の共通ブロック）。
- **`matchBySymbolId` の活用:**
  - 対象ノードが `INSTANCE` で `symbolId` を持つ場合、`matchBySymbolId` にその `symbolId` を設定すると、全ページ内の同一シンボルインスタンスが自動的に `{% include "<file>" %}` に置換される。
  - シンボル化されていない（ページごとにコピーされた `FRAME` の）場合は、各ページの `replaceNodes[]` で `{ "nodeId": "<該当ノードID>", "include": "header.njk" }` のように明示指定する。

### 2-4. 繰り返し要素（`pages[].loops[]`）の判定
将来的に a-blog cms の `Entry_Summary` / `Entry_List` などのモジュールループへ移行しやすいよう、以下のパターンを `loops[]` として登録する：

- 親ノード（多くは `layout: "HORIZONTAL" | "VERTICAL" | "GRID"`）の直下に、**構造が類似した子フレームが 2 件以上** 並んでいる箇所：
  - お知らせ / ニュース一覧（日付 + カテゴリ + タイトル等）
  - 記事カード / 施設カード / プラン一覧 / ギャラリー / FAQ リスト / スタッフ一覧
- 指定項目:
  - `nodeId`: 繰り返しコンテナ（親）のノード ID
  - `collection`: テンプレートデータ配列名（スネークケース英数字。例: `news_items`, `room_cards`, `faq_items`）
  - `itemVar`: ループ変数名（例: `item`, `news`, `card`）
  - `itemTemplateNodeId`: テンプレートの雛形にする先頭アイテムのノード ID
  - `tag`: 親のHTMLタグ（通常 `"ul"` または `"div"`）
  - `itemTag`: 各アイテムのHTMLタグ（通常 `"li"` または `"article"`）
  - `fields[]`: 雛形アイテム内のテキスト・画像ノードをフィールド名にマッピング（例: `date`, `category`, `title`, `summary`, `image`）

### 2-5. セマンティックタグ・変数・不要ノード除外
- `semanticTags`: 主要な構造ノードに対して `main`, `section`, `article`, `nav`, `aside`, `h1`〜`h3`, `a`, `button` を割り当てる。
- `variables`: サイト名など共通変数にしたいテキストノードは `"<nodeId>": "site.title"` のようにマッピング可能（**フィルタなしの単純なドットパスのみ許可**）。
- `ignoreNodeIds`: デザイン上の注釈メモ、ガイド線、スクリーンリーダー不要の装飾フレーム等を除外する。

---

## 3. `config/fig-mapping.json` 出力スキーマ

完全な JSON Schema は [config/fig-mapping.schema.json](./config/fig-mapping.schema.json) を参照してください。

```json
{
  "version": "1.0",
  "site": {
    "title": "サイトタイトル",
    "lang": "ja",
    "description": "サイト説明",
    "baseLayout": "base.njk"
  },
  "source": {
    "figFile": "example.fig",
    "canvasId": "10:1",
    "canvasName": "Design"
  },
  "includes": [
    {
      "id": "header",
      "name": "header",
      "file": "header.njk",
      "nodeId": "10:100",
      "tag": "header",
      "role": "banner",
      "matchBySymbolId": "1:50"
    },
    {
      "id": "footer",
      "name": "footer",
      "file": "footer.njk",
      "nodeId": "10:900",
      "tag": "footer",
      "role": "contentinfo",
      "matchBySymbolId": "1:90"
    }
  ],
  "pages": [
    {
      "id": "index",
      "slug": "index",
      "outputFile": "index.njk",
      "title": "ホーム",
      "nodeId": "10:10",
      "layout": "base.njk",
      "replaceNodes": [
        { "nodeId": "10:100", "include": "header.njk" },
        { "nodeId": "10:900", "include": "footer.njk" }
      ],
      "loops": [
        {
          "nodeId": "10:300",
          "collection": "news_items",
          "itemVar": "item",
          "itemTemplateNodeId": "10:301",
          "tag": "ul",
          "itemTag": "li",
          "fields": [
            { "nodeId": "10:302", "field": "date", "type": "text" },
            { "nodeId": "10:303", "field": "title", "type": "text" },
            { "nodeId": "10:304", "field": "image", "type": "image" }
          ]
        }
      ],
      "ignoreNodeIds": []
    }
  ],
  "semanticTags": {
    "10:200": "main",
    "10:210": "section",
    "10:211": "h1"
  },
  "variables": {
    "10:101": "site.title"
  },
  "links": {
    "10:105": "/about/"
  }
}
```

---

## 4. Nunjucks / Twig 互換に関する制約（厳守）

生成されるテンプレートは **a-blog cms の Twig テンプレートへ機械的・最小コストで移植できること** を前提としています。

- **許可される構文のみ:**
  - `{{ variable }}`（単純なドットアクセスのみ。フィルタ `|`・関数呼び出し `()` は禁止）
  - `{% extends "base.njk" %}`
  - `{% block name %} ... {% endblock %}`
  - `{% include "header.njk" %}`
  - `{% for item in items %} ... {% endfor %}`
  - `{% if condition %} ... {% else %} ... {% endif %}`
  - `{# comment #}`
- **禁止事項:**
  - `variables` や `collection` にパイプフィルタや式を書かないこと（英数字・アンダースコア・ドットのみ）。
  - Nunjucks 独自の `macro`, `set`, `call`, `asyncEach`, `import` 等は使用禁止（ビルド時の `twig-validator` で自動エラーになります）。

---

## 5. 更新後の検証チェックリスト

`config/fig-mapping.json` を書き換えたら、必ず以下を実行して確認する：

1. `npm run build` が終了コード `0` で完了すること。
2. `dist/index.html` および各ページの HTML と `dist/assets/css/generated.css` が出力されていること。
3. `src/_includes/*.njk` と `src/*.njk` に余計な不要フレーム（メモ・サムネイル等）が混入していないこと。
