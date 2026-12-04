## 変更概要

<!-- この PR で何を解決・改善したかを簡潔に記載してください -->

## 関連 Issue

<!-- 例: Closes #12 -->

## 変更内容
- 

## 動作確認
- [ ] `npm run typecheck` がエラーなく通過する
- [ ] `npm run build` がエラーなく通過する
- [ ] `npm run test:fixture` が PASS する

## 品質・セキュリティチェックリスト
- [ ] 生成される `.njk` は Nunjucks / Twig 共通構文のみ（`twig-validator` 通過）を維持している
- [ ] AI前処理（`AGENT.md` / `config/fig-mapping.json`）と決定論的ビルド（`scripts/`）の責務分離を維持している
- [ ] 実案件・クライアントの `.fig` ファイル、抽出画像（`src/assets/images/`）、非公開テキストがコミットに含まれていない
- [ ] 必要に応じて `README.md` / `AGENT.md` / `config/fig-mapping.schema.json` を更新した
