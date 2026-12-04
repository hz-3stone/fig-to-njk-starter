# コントリビューションについて（Contributing）

Issue や Pull Request の投稿は歓迎していますが、個人メンテナンスのため、確認・返信・マージにお時間をいただいたり、対応できない場合があります。

テンプレートとして利用（Use this template）したり、フォークしてご自身の環境に合わせて自由にカスタマイズして使っていただくのも大歓迎です。

---

## PR を送る場合に意識してほしい方針

1. **AI前処理と決定論的ビルドの分離**
   - 構造判定（ページ構成・共通パーツ・ループ判定など）は [AGENT.md](./AGENT.md) と `config/fig-mapping.json` 側で扱う。
   - `scripts/` 配下のビルド処理は、AI に依存せず同じ入力から同じ出力を返すように保つ。
2. **Nunjucks / Twig 共通構文の維持**
   - 生成する `.njk` は Nunjucks と Twig の共通構文のみ（`{{ variable }}`, `{% extends %}`, `{% block %}`, `{% include %}`, `{% for %}`, `{% if %}` / `{% else %}` / `{% endif %}`, `{# comment #}`）に留める（[scripts/lib/twig-validator.ts](./scripts/lib/twig-validator.ts) でチェックされます）。
3. **機密データ・クライアント素材の非混入**
   - 実案件の `.fig` ファイルや抽出画像（`src/assets/images/`）、非公開テキストはコミットしないでください。

---

## ローカルでの確認コマンド

```bash
npm install
npm run typecheck
npm run build
npm run test:fixture
```

実 `.fig` ファイルで試した場合は、コミット前に抽出画像を消してから `git status` を確認しておくと安心です。

```bash
find src/assets/images -type f ! -name '.gitkeep' -delete
npm run test:fixture
```

---

## 行動規範

やり取りの際は [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) のマナーを心がけてください。
