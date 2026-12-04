# コントリビューションガイドライン（Contributing）

`fig-to-njk-starter` へのコントリビューション（Issue 報告、改善提案、Pull Request）を歓迎します。

---

## 設計原則（変更時に必ず維持してほしい方針）

本リポジトリは「デザイナーに Figma 上での厳格な命名規則を強制せず、実案件の `.fig` から a-blog cms（Twig）へ移植しやすいテンプレートを安全に生成する」ことを目的としています。変更時は以下を守ってください。

1. **AI前処理と決定論的ビルドの分離**
   - 曖昧な構造判定（ページ構成・共通パーツ・ループ判定など）は [AGENT.md](./AGENT.md) と `config/fig-mapping.json` に閉じ込める。
   - `scripts/` 配下のビルド処理は、AI 呼び出しに依存せず同じ入力から常に同じ出力を生成する（決定論的である）こと。
2. **Nunjucks / Twig 厳格互換の維持**
   - 生成する `.njk` は Nunjucks と Twig の共通構文のみ（`{{ variable }}`, `{% extends %}`, `{% block %}`, `{% include %}`, `{% for %}`, `{% if %}` / `{% else %}` / `{% endif %}`, `{# comment #}`）に制限する。
   - フィルタ（`|`）、マクロ、独自関数、front matter をテンプレート出力へ混入させないこと（[scripts/lib/twig-validator.ts](./scripts/lib/twig-validator.ts) で自動検証されます）。
3. **機密データ・著作権素材の非混入**
   - 実案件やクライアントの `.fig` ファイル、そこから抽出した画像（`src/assets/images/`）、クライアント固有のテキストを含む生成ファイルは **絶対にコミットしないでください**。
   - 再現テストが必要な場合は、ダミーデータ（`fixtures/`）または最小限の匿名サンプルで再現してください。

---

## 開発環境のセットアップ

```bash
git clone https://github.com/hz-3stone/fig-to-njk-starter.git
cd fig-to-njk-starter
npm install
```

- 推奨環境: Node.js 22 以上

---

## 変更後のローカル検証

Pull Request を作成する前に、以下のコマンドがすべてエラーなく通ることを確認してください。

```bash
npm run typecheck
npm run build
npm run test:fixture
```

実 `.fig` ファイルを使ってローカルで動作確認した場合は、コミット前に抽出画像や生成物が残っていないことを確認してください：

```bash
find src/assets/images -type f ! -name '.gitkeep' -delete
npm run test:fixture
git status
```

---

## Pull Request の手順

1. リポジトリをフォーク（またはブランチ作成）し、作業用ブランチを切ってください（例: `feat/css-grid-support`, `fix/instance-override`）。
2. 変更は可能な限り目的ごとに小さくまとめてください。
3. PR テンプレートのチェックリストを確認・記入して Pull Request を提出してください。

---

## 行動規範

本プロジェクトのすべての参加者は [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) に同意・遵守するものとします。
