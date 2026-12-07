# fig-to-njk-starter

Figma の `.fig` ファイルから、将来的な **a-blog cms（Twig）への移植を見据えた Nunjucks 静的サイト** を生成するためのスターター開発基盤です。

解析エンジンに [`openfig-core`](https://github.com/OpenFig-org/openfig-core)、静的サイトジェネレーターおよび開発プレビューサーバーに **Eleventy (11ty)** を採用しています。

---

## 特長（2段階アーキテクチャ）

デザイナーに Figma 上での厳格なレイヤー命名規則を強制せず、実案件の `.fig` ファイルを現実的に扱うため、**AI前処理フェーズ** と **決定論的ビルドフェーズ** を明確に分離しています。

1. **Phase 1: AI前処理フェーズ（[`AGENT.md`](./AGENT.md)）**
   - `npm run parse` で出力された軽量ノードツリー（`tmp/canvas-tree.json`）を AI エージェントが読み込みます。
   - ページ構成・共通パーツ（ヘッダー/フッター等）・繰り返し要素（ニュース/カード一覧ループ）・セマンティックタグを判定し、`config/fig-mapping.json` を生成・更新します。
2. **Phase 2: 決定論的ビルドフェーズ（AIなし・Node.js スクリプト）**
   - `design/*.fig` と `config/fig-mapping.json`（未作成時はフォールバックルールで自動動作）を入力とし、毎回同じ結果になるよう決定論的に以下を生成します。
     - 埋め込み画像アセット（`src/assets/images/`）
     - 共通パーツ・レイアウト（`src/_includes/*.njk`）
     - ページテンプレート（`src/*.njk`）
     - Auto Layout・タイポグラフィ・装飾ベースのスタイルシート（`src/assets/css/`）
     - Eleventy による最終静的サイト（`dist/`）

---

## Nunjucks / Twig（a-blog cms）厳格互換ポリシー

生成されるすべての `.njk` ファイルは、**Nunjucks と Twig の共通構文のみ** に制限されており、ビルド時に `scripts/lib/twig-validator.ts` が自動検証します。

- **使用可能:** `{{ variable }}`, `{% extends %}`, `{% block %}`, `{% include %}`, `{% for item in items %}`, `{% if %}` / `{% else %}` / `{% endif %}`, `{# comment #}`
- **使用禁止:** Nunjucks 独自のフィルタ（`|`）・マクロ（`macro`）・`set`・`call`・非同期タグ・独自関数・テンプレート先頭の front matter

これにより、`.njk` から a-blog cms の Twig テンプレートへ最小限の書き換えで移行できます。

---

## セットアップ手順

### 前提環境
- Node.js 22.22 以上（推奨: Node.js 24）
- npm 11 以上

### インストール
```bash
git clone https://github.com/hz-3stone/fig-to-njk-starter.git
cd fig-to-njk-starter
npm install
```

### 初期動作確認（ダミーデータによるビルド）
`.fig` ファイルを配置する前でも、同梱のダミーデータ（`fixtures/sample-parsed.json`）を使ってビルドとテストを実行できます。

```bash
npm run build
npm run test:fixture
```

---

## `AGENT.md` を使った運用フロー

### 1. `.fig` ファイルを配置する
Figma から書き出した `.fig` ファイルを `design/` ディレクトリに配置します（`design/*.fig` は `.gitignore` 対象です）。

```bash
cp /path/to/your-site.fig design/site.fig
```

※ 環境変数 `FIG_FILE=/path/to/file.fig` または `--input /path/to/file.fig` オプションで外部パスの `.fig` を直接指定することも可能です。

### 2. `.fig` を解析して軽量ツリーと画像を抽出する
```bash
npm run parse
```
以下が出力されます：
- `tmp/canvas-tree.json`（AI エージェント向けの軽量ノードツリー・コンポーネント利用サマリ）
- `tmp/images-manifest.json`（画像ハッシュとファイル名の対応表）
- `src/assets/images/*`（マジックバイトから拡張子を自動判定して抽出した埋め込み画像）

### 3. AI エージェントで `config/fig-mapping.json` を生成・更新する
お好みの AI コーディングエージェント（Claude Code / Codex / Gemini 等）に、リポジトリルートの [`AGENT.md`](./AGENT.md) を参照させて以下のように指示します。

> 「`AGENT.md` のルールに従って `tmp/canvas-tree.json` を解析し、`config/fig-mapping.json` を作成してください。」

生成される設定ファイルは [`config/fig-mapping.schema.json`](./config/fig-mapping.schema.json) に準拠します（記入例は [`config/fig-mapping.example.json`](./config/fig-mapping.example.json) を参照）。

※ `config/fig-mapping.json` を作らずにそのまま `npm run build` / `npm run dev` を実行した場合は、決定論的なフォールバックルールでページ・ヘッダー・フッター候補を自動抽出して動作します。

### 4. 開発サーバーでプレビューする
```bash
npm run dev
```
`design/*.fig` と `config/fig-mapping.json` の変更を `chokidar` で監視し、更新時に自動で `.njk` / CSS を再生成して Eleventy の開発サーバー（デフォルト `http://localhost:8080`）に即時反映します。

### 5. 本番用の静的ファイルをビルドする
```bash
npm run build
```
`.fig` とマッピング設定からテンプレート・CSS・画像を生成し、`dist/` へ静的 HTML 一式を書き出します。

---

## ライブラリとして使う（`.fig` の読み取りだけを使う）

`.fig` を読む部分（`scripts/lib/fig-parser.ts`）は、npm に公開したパッケージとして、ほかのリポジトリから使えます。パッケージには、JavaScript に変換済みのファイル（`dist-lib/`）だけが入っています。

```bash
npm install --save-dev fig-to-njk-starter@^0.3.0
```

```js
import { loadFigDocument, parseFigFile, extractImagesToDir, nodeId } from "fig-to-njk-starter/fig-parser";

// 整えたノードの木（非表示のノードは除く。インスタンスはシンボルの中身を展開する）
const parsed = parseFigFile("design/site.fig");

// .fig に入っているままのノード（非表示のノード・元の transform・インスタンスの上書きのデータを含む）
const raw = loadFigDocument("design/site.fig");
raw.nodeMap.get("450:5197");
```

| 書き出す名前 | 内容 |
| --- | --- |
| `parseFigFile(path, options)` | `.fig` を読み、整えたノードの木（`ParsedFigDocument`）を返す |
| `loadFigDocument(path)` | `.fig` を読み、openfig-core のそのままのドキュメント（`nodeMap`・`childrenMap` など）を返す |
| `extractImagesToDir(doc, dir, write)` | 埋め込み画像を `<ハッシュ>.<拡張子>` の名前で書き出す |
| `findFigFile(root, path)` | `design/*.fig` などから `.fig` の場所を探す |
| `nodeId(node)` | ノードの ID（`450:5197` の形）を返す |

型は `fig-to-njk-starter/types` から読み込めます。

### 新しい版を公開する手順

公開できるのは、npm の `fig-to-njk-starter` に権限があるアカウントだけです。

1. `package.json` の `version` を上げて、main にマージする
2. main を最新にして（`git switch main && git pull`）、`npm publish` を実行する（`prepack` が `dist-lib/` を作ってから公開する。npm の二段階認証は、ブラウザで承認する）
3. `git tag v<版>` を付けて push する
4. GitHub でそのタグのリリースを作る。リリースを公開すると、GitHub Actions（`publish-github-packages.yml`）が同じ版を GitHub Packages にも `@hz-3stone/fig-to-njk-starter` の名前で公開する（リポジトリの「Packages」に出すため。使う側は npmjs.com の `fig-to-njk-starter` を入れればよい）

---

## npm scripts 一覧

| コマンド | 説明 |
| --- | --- |
| `npm run parse` | `.fig` を展開・デコードし、`tmp/canvas-tree.json` と `src/assets/images/` を出力 |
| `npm run generate` | `.fig` と `config/fig-mapping.json` から `src/` 配下の `.njk` / CSS / JSON データを再生成 |
| `npm run dev` | `design/*.fig`・`config/fig-mapping.json` を監視し、変更時に自動再生成しつつ Eleventy 開発サーバーを起動 |
| `npm run build` | `.njk` / CSS / 画像の生成から Eleventy による `dist/` 書き出しまでを一括実行 |
| `npm run test:fixture` | ダミーデータによるエンドツーエンドビルド検証および Twig 互換構文チェックを実行 |
| `npm run typecheck` | TypeScript の型チェックを実行 |
| `npm run build:lib` | `.fig` の読み取りの部分を、ライブラリとして `dist-lib/` に変換（`npm pack`・`npm publish` のときに自動で実行） |

---

## ディレクトリ構成

```text
fig-to-njk-starter/
├── AGENT.md                        # AI前処理フェーズ指示書（判定ルール・出力スキーマ）
├── README.md                       # 本ドキュメント
├── eleventy.config.js              # Eleventy (11ty) 設定
├── package.json
├── tsconfig.json
├── config/
│   ├── fig-mapping.schema.json     # config/fig-mapping.json の JSON Schema
│   ├── fig-mapping.example.json    # マッピング設定の記入例
│   └── fig-mapping.json            # （運用時に作成）AIが生成・更新するマッピング設定
├── design/
│   └── *.fig                       # （運用時に配置・gitignore対象）Figma デザインファイル
├── fixtures/
│   ├── sample-parsed.json          # 動作確認用ダミーデータ
│   └── sample-mapping.json         # 動作確認用マッピング設定
├── scripts/
│   ├── lib/
│   │   ├── types.ts                # 共通型定義
│   │   ├── fig-parser.ts           # openfig-core ラッパー（解析・画像抽出・INSTANCE展開）
│   │   ├── fallback-mapping.ts     # fig-mapping.json 未存在時のフォールバックルール
│   │   ├── css-generator.ts        # Auto Layout / スタイル -> CSS 生成
│   │   ├── njk-generator.ts        # Twig互換 Nunjucks テンプレート生成
│   │   └── twig-validator.ts       # Nunjucks / Twig 共通構文バリデータ
│   ├── parse.ts                    # npm run parse エントリポイント
│   ├── generate.ts                 # npm run generate エントリポイント
│   ├── dev.ts                      # npm run dev エントリポイント
│   ├── build.ts                    # npm run build エントリポイント
│   └── test-fixture.ts             # ダミーデータ検証スクリプト
├── src/
│   ├── _data/                      # サイトメタ情報・ループ用抽出データ（JSON）
│   ├── _includes/                  # ベースレイアウト（base.njk）および共通パーツ（*.njk）
│   ├── assets/
│   │   ├── css/                    # 生成CSS（reset.css, generated.css）
│   │   └── images/                 # .fig から抽出された画像（gitignore対象）
│   └── *.njk                       # 生成された各ページテンプレート
├── tmp/                            # （gitignore対象）canvas-tree.json 等の中間ファイル
└── dist/                           # （gitignore対象）最終ビルド出力（HTML/CSS/画像）
```

---

## ライセンス

MIT
