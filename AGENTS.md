# AGENTS.md ─ このリポジトリで作業するエージェントへ

AI Frontier News JP (AFNJP) の公式サイトと、それに付随する自動化。
**詳しい仕様は README.md にある。** ここには「知らずに触ると壊すこと」だけを書く。

## 全体像

```text
Discord（記事はここに人が投稿する）
   │  毎時 :17 UTC  update-channels.yml
   ▼
sync-discord.mjs      posts.json / posts-archive.json / 画像を更新
   ▼
generate-seo.mjs      index.html のマーカー区間 / posts/*.html / archive.html
                      / feed.xml / sitemap.xml を生成
   ▼
GitHub Pages（main ブランチ直下から配信）

別系統: 5分ごと  web-watch.yml → web-watch.mjs
        各社の公式ブログの新着を Discord #一次情報ウォッチ へ流す
          └ 終わるたび  articles.yml → article-flow.mjs / write-article.mjs
            ✅ が付いた新着を記事にして #記事下書き へ。承認されたら部屋へ投稿する

別系統: 1日4回（毎時の同期が終わったあと）  arena.yml → arena-watch.mjs
        Arena の公開データを読み、arena-ai の順位表を直す。✅ を待たない唯一の自動投稿
```

**時刻どおりに起こしているのは Cloudflare Worker の cron。** GitHub の schedule は混雑すると
数時間おきにしか動かない（実測で 3〜7時間おき）。`push-worker` の `scheduled()` が
5分ごと・毎時17分に `workflow_dispatch` を叩いている。ワークフロー側の schedule は
Worker が止まったときの予備として残してある。cron の式は `wrangler.toml` の `crons` と
`worker.js` の `DISPATCH` のキーで**同じ文字列**にしておくこと。

時刻が要る処理を足すときは schedule に頼らず、この2つのどちらかの `workflow_run` につなぐ。

## 絶対に守ること

### 1. 自動生成物を手で編集しない

次のファイルは Bot が毎時上書きする。手で直しても消える。

```text
posts.json  posts-archive.json  channels.json  assets/posts/
posts/*.html  archive.html  feed.xml  sitemap.xml  search.json
.x-drafted.json  .x-posted.json  .push-sent.json
```

`index.html` の中でも、**`LEAD` / `POSTS` / `CHANNELS` / `ARCHIVE` / `STATS` のマーカー区間は自動生成**。

```html
<!-- POSTS:START 自動生成。この区間は手で編集しないこと -->
...
<!-- POSTS:END -->
```

マーカーの**外側**は自由に編集してよい。生成スクリプトは区間の外を1文字も変えない
(変わっていないことを検証してから書き込む)。

見た目を変えたいときは、生成している側 (`scripts/generate-seo.mjs`) を直す。

### 2. 秘密情報をリポジトリに書かない

| 置き場所 | 中身 |
|---|---|
| GitHub Secrets | `DISCORD_BOT_TOKEN` / `PUSH_SEND_TOKEN` / `TYPESAFE_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` |
| Cloudflare Worker Secrets | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` / `SEND_TOKEN` / `GH_DISPATCH_TOKEN` |

`push-config.json` に入れてよいのは **Worker の URL だけ**。鍵は入れない
(公開鍵すら書かない。Worker の `/key` から取る)。

過去に VAPID の公開鍵と秘密鍵を取り違えて登録し、`/key` が秘密鍵を公開した事故がある。
以後 `/key` は 65バイト・`0x04` 始まりを検証してからでないと値を返さない。
**公開鍵は87文字で `B` 始まり、秘密鍵は43文字**。

`articles.yml` の3つの工程は、**秘密を混ぜないために分けてある**。外部のページを読む `write` に
`DISCORD_BOT_TOKEN` を渡さないこと。まとめて1つの job にしないこと。

### 3. main に直接コミットしない

main は保護されている。**ブランチを切って PR** にすること。

### 4. リークを狙わない

`web-watch.mjs` が拾うのは**公開済みのブログ記事だけ**。未公開ページ(sitemap にだけ現れる
URL など)は対象外にしている。「一次情報を確認して書く」という運営方針に沿わせるための
線引きで、これは技術的制約ではなく**意図的な判断**。勝手に広げないこと。

例外は `leak-watch.mjs` だけ。TestingCatalog が**記事として公開したもの**を、#リークウォッチ に「未確認」と付けて出す。
この部屋は参加者にも見える(2026-12-27 に決めた)。記事になるのは、承認できる人が ✅ を2回付けたものだけ。
未公開ページやアプリの中身を自分で探しに行くこと、情報源を足すこと、#一次情報ウォッチ に混ぜることはしない。
リークの記事には確度の行(`withConfidence`)が必ず付く。外さないこと。

同じ理由で、**bot 対策を回避しない**。x.ai が 403 を返すのは既知だが、UA を偽装するなどの
回避はしない方針で対象外にしてある。

## 触る前に走らせるもの

```bash
npm test                                  # 署名・切り詰め・記事の流れの検証（偽の Discord を使う。通信しない）
node scripts/article-flow.mjs --judge-rooms 200   # 部屋の順位付けを過去の記事で測る（通信しない）
node scripts/generate-seo.mjs             # 生成物を作り直す。検証を通らなければ何も書かない
node scripts/web-watch.mjs --dry-run      # 全ソースが実際に取得できるか
node scripts/web-watch.mjs --volume       # 各ソースが1日何件出しているか
```

`web-watch.mjs` には副作用のないモードがある。**本番の状態を壊さずに試せる**。

| フラグ | 何をするか |
|---|---|
| `--dry-run` | 取得できるかだけ見る。Discord も状態も触らない |
| `--volume` | 流量を数える。同上 |
| `--ping` | テスト投稿を1件出す。状態は触らない |
| `--preview` | 各社の最新1件を本番と同じ見た目で投稿。状態は触らない |
| `--judge N` | 記事化ずみの判定が当たるかを実データで測る。Discord も状態も触らない |
| `--classify N` | 発表の種類と「AIの話か」の判定を実データで測る。Discord も状態も触らない（ワークフローの mode=classify でも動く） |

`post-x-drafts.mjs --dry-run N` と `tag-posts.mjs --dry-run` も同じく副作用が無い。

## Jev（判断だけを任せるモデル）

`TYPESAFE_API_KEY` があるときだけ動く。**無ければ全部スキップされ、挙動は導入前と同じ**。
使っているのは3か所で、いずれも「コードでは書けないが答えが一意に決まる判断」だけ。

| どこ | 何を判断させているか |
|---|---|
| `web-watch.mjs` | URL が一致しない新着について、同じ発表の記事がアーカイブにあるか／重要度／AI関連か／発表の種類 |
| `tag-posts.mjs` | 記事の「発表の種類」（モデル公開・機能追加・企業動向…） |
| `post-x-drafts.mjs` | 下書きの要約が途中で切れていないか／記事より強く読めないか |

守ること。

- **AI以外の新着を流さないのは、`watch-sources.json` で `mixed: true` のソースだけ。** AI 専業の会社は何を出しても AI の話なので、判定の取り違えで落とす危険だけが残る。重要度が 🔥 の線を超えるものも落とさない
- **方針はコードが持つ。**「載せるべきか」をモデルに聞かない。生の判断を残しておけば、
  基準を変えても推論をやり直さずに済む
- **同じ state への独立した問いは1回の呼び出しにまとめる。** 分けると同じ state を
  二重に課金する。出力トークンは無料なので、問いを増やしても増えるのは state のぶんだけ
- **判断が取れなくても本処理は止めない。** `jev.ask()` は例外を投げず null を返す。
  そのぶん鍵が死んでも気づけないので、`jev-health.yml` が毎日 `scripts/check-jev.mjs` で
  鍵を確かめ、通らなければワークフローを失敗させる（GitHub が持ち主にメールする）
- **閾値は実データで測ってから決める。** `web-watch.mjs --judge 30` の結果
  （正解29 / 見つけられず1 / 誤り0）を根拠に置いてある。監視先や記事の傾向が変わったら測り直す
- `scripts/lib/jev.mjs` の `MAX_CALLS_PER_RUN`（既定40・`JEV_MAX_CALLS` で変更）が
  1回の実行あたりの上限。5分ごとに動くものがあるので、この歯止めは外さない

費用は入力 $0.042/1M トークン・出力無料で、**無料枠は無い**。実測で1件あたり
約 1,400 トークン ＝ $0.00006。記事208件への初回タグ付けが $0.008、
毎時の運用は月 $0.2 程度。

ワークフローの手動実行からも `mode` で選べる (`normal` / `ping` / `preview`)。

## 過去に踏んだ罠

同じところで詰まらないように残す。

**Jev の鍵は黙って死ぬ**
2026-10-08 から4日間、TypeSafe が 401 を返し続け、種類のラベル・重要度・AI以外の除外・
記事の種類付けがすべて止まっていた。どの処理も落ちないので誰も気づかなかった。
コンソールでは鍵は「アクティブ」、残高もあり、GitHub Secrets も 9/21 のまま変わっていなかった。
以後 `jev-health.yml` で毎日確かめている。

**posts.json には kind が無い**
種類は `tag-posts.mjs` が posts-archive.json に付ける。`sync-discord.mjs` が posts.json を毎時
作り直すので、`tag-posts.mjs` の最後で毎回 posts.json に写している（Jev は使わない）。
トップのカードと受信機は posts.json を読むので、これが無いと種類が出ない。

**日本語の文を空白で切ってはいけない**
X の下書きを 280 字に収めるとき、空白を文の切れ目として扱うと「GPT Live」の
途中で切れて「…GPT…」になる。日本語では空白は語の区切りにならない。
逆に句点だけを切れ目にすると戻しすぎて、279字の下書きが199字になった。
**句読点のうちいちばん後ろにあるものを採る**のが正解。`scripts/lib/text.mjs`。

**`:has()` の中に `:has()` は書けない**
仕様で禁止されていて、ブラウザはその規則を**丸ごと捨てる**（エラーも出ない）。
`archive.html` で「空の `ol` の直前の `h2`」を隠そうとして踏んだ。
月ごとを `<section>` で包み、`section:not(:has(li[data-k="…"]))` の1段で済ませている。

**生成物の検査はマークアップを変えると落ちる**
`generate-seo.mjs` は `archive.html` の行数を数えて記事ページ数と突き合わせている。
`<li>` に属性を足したら、数え方（正規表現）も一緒に直すこと。
落ちると**1ファイルも書かれない**ので本番は壊れないが、原因に気づきにくい。

**Discord API には専用の User-Agent が要る**
クローラー用の `Mozilla/5.0 (compatible; ...)` を使い回すと 403 (`code 40333`) で弾かれる。
`DiscordBot (URL, version)` 形式でなければならない。`DISCORD_UA` を使うこと。

**sitemap はアルファベット順**
`items[0]` は最新ではない。`<lastmod>` を読んで並べ替える必要がある。
ただし `lastmod` は「最終更新日」であって公開日ではない。サイト全体の再ビルドで
全URLが同じ日時になるところもある (Runway が該当) ので、表示ではそう断っている。

**初回実行では投稿しない**
`web-watch.mjs` も `notify-push.mjs` も `post-x-drafts.mjs` も、初回はその時点の内容を
「既読」として登録するだけ。これをしないと過去記事が数百〜数千件流れる。
**件数を絞って登録してはいけない。** 溢れたぶんが延々と新着として出続ける
(実際に Anthropic の過去記事372件で踏んだ)。

**投稿してから既読にする**
先に既読へ入れると、投稿に失敗したぶんや上限で溢れたぶんが二度と流れない。
必ず「投稿できたものだけ」を既読にする。

**プッシュ通知は1件につき1通・タグを分ける**
同じ `tag` だと通知が積み上がらず置き換わる。記事IDをタグに含めること。

**Service Worker の更新は即時ではない**
`sw.js` を直しても、各端末が次にサイトを開くまで古いものが動く。
テストで「直したはずなのに変わらない」ときはこれを疑う。

**`assets/article.css` を直したら `sw.js` の `VERSION` を上げる**
CSS はキャッシュ優先なので、上げ忘れると**すでにサイトを開いたことがある人にだけ**
古い CSS が配られ続ける。新規の訪問者では再現しないので気づきにくい。
PR #33 で記事一覧に種類バッジを足したとき、これを忘れてバッジの字が折り返した。
**CSS の変更とセットで必ず上げること。**

**✅ は誰でも付けられる**
#一次情報ウォッチ は参加者にも見えるので、✅ の有無だけを見ると、誰でも記事を書かせられる。
`article-flow.mjs` は、印を付けた人がサーバーの所有者か `ARTICLE_APPROVERS` の人かを必ず確かめる。
Bot が自分で付けた印（選びやすいように先に付けてある）も、承認に数えない。

**Actions の `env:` に渡した値は、公開の実行記録にそのまま出る**
最初の版では、下書きの本文が `draft` のログから誰でも読めた（2026-12-26）。
投稿前の文章を工程のあいだで渡すときは `lib/seal.mjs` で封をする。ログにも見出しを出さず、URLで書く。

**記事の投稿に `flags: 4` を付けない**
参考文献のリンクのプレビューが、そのままサイトのカバー画像になる（`sync-discord.mjs` の `coverUrlOf`）。
X の下書きと同じつもりで埋め込みを抑制すると、カバーの無い記事になる。

**arena-ai の順位表は `📊 Arena ` で始まる名前で見分けている**
`sync-discord.mjs` はこの名前の投稿を記事から除いている。名前を変えると、順位表がサイトの記事になり、
プッシュ通知と X の下書きにも流れる。モデル名の書き方はデータ側で一斉に変わることがある
(2026-10-15 に `gemini-4-argon-high` → `Gemini 4 Argon (High)`)ので、比べるときは必ず `modelKey` を通すこと。

## 状態の置き場所

**5分ごとに動くものはリポジトリにコミットしない。** 履歴が使い物にならなくなる。

| 何 | どこ |
|---|---|
| web-watch の既読URL・🔴のまま残っている投稿 | Cloudflare KV (`/watch/state`) |
| リークの候補をどこまで出したか | #リークウォッチ に出したメッセージ |
| Arena のどの公開日まで載せたか | 順位表の投稿のフッター |
| 記事の受け付け・下書き・投稿ずみ | Discord のメッセージに付けた Bot の印と、#記事下書き の操作盤 |
| プッシュ購読者 | Cloudflare KV |
| 通知ずみ記事ID・X下書きの記録 | リポジトリ (毎時なので許容) |

Worker: `https://afnjp-push.big32on.workers.dev`
`GET /selftest` で鍵まわりが健全か確認できる (真偽値だけ返す。鍵は返さない)。

## 意図的にやっていないこと

**X への自動投稿** — コードは `scripts/post-to-x.mjs` にあるが**無効**。
X API は2026年2月に無料枠を廃止し、**URL付き投稿が $0.200/件**。AFNJP の下書きは必ず
記事リンクを含むため全件が該当し、1日約7本で月$40前後になる。割に合わないと判断した。
鍵を Secrets に入れない限り何も起きない (`post-to-x.mjs` は何もせず正常終了する)。

**Perplexity の監視** — GitHub Actions の実行IPからは 0件が返る (ローカルでは取れる)。
毎回警告が出るが他32ソースは正常なので放置している。

## 埋まっていない穴

- **日本国内が弱い。** Sakana AI などを監視していない。
  中国勢は、DeepSeek と MiniMax は公式サイトの sitemap、DeepSeek・Moonshot・Z.ai・Tencent・MiniMax・Qwen は
  Hugging Face の公式アカウントで拾う。重みを公開しない発表(API だけのモデルなど)は、Moonshot・Z.ai・Tencent では拾えない
- **Meta AI 本体** (`ai.meta.com`) にフィードが無い。`about.fb.com/news` で代替しているが
  AI 以外の記事も混ざる
- ~~**記事化ずみの判定が甘い。**~~ 対処ずみ。2段構えにした。
  (1) `sync-discord.mjs` が参考文献の**全URL**を `source_urls` に入れるようにした
  (以前は最初の1本だけだった)。同じ発表が `deepmind.google` と `blog.google` の
  ように別ドメインで出ても、記事が両方を挙げていればURL一致で片付く
  (2) それでも一致しないものだけ Jev に「同じ発表の記事があるか」を問い、
  見つかったら 🟡 として記事リンクを添える。**🔴 からは外さない**
  (外すと「まだ書いていない発表」の一覧から消えてしまうため)
  → 残っている制約: アーカイブは 2026-08-12 以降しかない。
  また `source_urls` が入るのは Discord のアクティブ一覧に残っている記事だけなので、
  古い記事は `source_url` 1本のまま (Jev 側で拾う)
- **Search Console のサイトマップ**が「読み込めませんでした」のまま。
  ファイル側は検証ずみで正常 (application/xml・BOMなし・パース可)

## 生成スクリプトの安全設計

`generate-seo.mjs` は**壊れた HTML を絶対に公開しない**ことを最優先にしている。

- マーカーがちょうど1組ずつ無ければ何も書かずに終了
- 件数・閉じタグ・制御文字・XMLの妥当性・記事ページと sitemap の一致を検査
- **1つでも通らなければ1ファイルも書かない**
- すべて通ってから一時ファイル経由で rename

この設計は崩さないこと。壊れた index.html が本番に出ると、サイト全体が死ぬ。

**トップのカードは2か所で組み立てている**
`index.html` の記事（いちばん新しい記事の大枠・カード）は、`generate-seo.mjs` の
`leadHtml` / `cardHtml` が毎時焼き込み、ページを開くとブラウザ側の同名の関数が
`posts.json` から描き直す。**マークアップを変えるときは両方を直すこと。**
違いは日付だけ（静的版は `2026.09.26`、ブラウザ側は「2日前」）。
