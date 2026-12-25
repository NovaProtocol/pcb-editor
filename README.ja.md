<p align="center">
  <a href="https://www.trycherryblossom.com">
    <img src="desktop/build/icon.svg" width="100" height="100" alt="Cherry Blossom のアプリアイコン: 白地に五枚の花びらの桜">
  </a>
</p>

<h1 align="center">Cherry Blossom デスクトップ版</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <b>日本語</b> · <a href="README.ko.md">한국어</a>
</p>

<p align="center"><sub>この README は英語版を翻訳したものです。内容に相違がある場合は英語版が優先されます。</sub></p>

> [!NOTE]
> **このフォークについて:** このリポジトリは Cherry Blossom のセルフホスト Web フォークです。セルフホストサーバー、一時エージェントリンク、REST API、MCP、セキュリティ設定は英語版の [Self-hosting (web)](README.md#self-hosting-web) と [Temporary agent link](README.md#temporary-agent-link) にのみ記載しています。このフォークにはホスト版 Sakura、マネージド AI ログイン、アカウント、クラウドプロジェクトや共有、サプライヤー LCSC 検索は含まれません。以下のデスクトップ版・ブラウザ版の説明は上流プロジェクトのもので、参考情報です。

<p align="center">
  <b>手元のコンピューターで動く、AI のために作られたオープンソースのプリント基板設計ツール。</b><br>
  macOS、Windows、Linux 向けの回路図・基板エディタで、オフラインで動作し、プロジェクトはファイルとして保存されます。<br>
  Claude Code、Codex、Gemini CLI、OpenCode、Qwen Code、Goose をアプリの中でそのまま動かせば、部品を選び、回路図を描き、<br>
  基板のレイアウトと配線を行い、自分の仕事をチェックするところまで、リアルタイムにこなします。<br>
  KiCad、Altium、EAGLE のデータを読み込み、ガーバーデータ、KiCad、Altium、STEP で書き出せます。
</p>

<p align="center">
  <img alt="アプリの中で動く、お手持ちの AI エージェント" src="https://img.shields.io/badge/AI-your%20own%20agent-8b5cf6?style=flat-square">
  <img alt="ライセンス: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-e0335e?style=flat-square">
  <img alt="TypeScript（strict）" src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Electron" src="https://img.shields.io/badge/Electron-45-47848f?style=flat-square&logo=electron&logoColor=white">
  <img alt="5,000 件以上のテスト" src="https://img.shields.io/badge/tests-5%2C000%2B-2f8a57?style=flat-square">
  <img alt="ステータス: ベータ" src="https://img.shields.io/badge/status-beta-d69e2e?style=flat-square">
</p>

<h3 align="center">
  ダウンロード:
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg">macOS（Apple シリコン）</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg">macOS（Intel）</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-x64.exe">Windows</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-linux-x86_64.AppImage">Linux</a>
</h3>

<p align="center">
  何もインストールしたくない場合は、<a href="https://www.trycherryblossom.com/app"><b>ブラウザで Cherry Blossom を開く</b></a>こともできます。エージェントの <b>Sakura</b> も内蔵しています。
</p>

<br>

<p align="center">
  <img src="documentation/images/desktop-claude-code.png" alt="macOS で動く Cherry Blossom デスクトップ版。AI パネルで Claude Code が作業している。ESP32 ロボットコントローラのパスコンに関する警告を直すよう頼まれ、C4 をモータードライバの横に配置し、2 つのネットをショートさせる移動を拒否され、2 つの接続を配線してチェックを実行し、チェックに合格している" width="100%">
  <br>
  <sub>AI パネルの Claude Code が、ESP32 ロボットコントローラのパスコンを直しているところ。C4 を動かし、2 つのネットをショートさせる移動は拒否され、配線し直してチェックを実行します。</sub>
</p>

> [!NOTE]
> **1 つのエディタを、2 つの場所で。** このリポジトリは Cherry Blossom デスクトップ版です。
> エディタのすべてがオフラインで動き、プロジェクトは手元のコンピューター上のファイルとして保存され、
> すでにお使いの AI エージェントもアプリの中で動きます。同じエディタがブラウザ上で
> [trycherryblossom.com](https://www.trycherryblossom.com) を動かしており、そちらでは
> **Sakura**（エディタ内蔵の AI エージェント）、共有して共同編集できるクラウド上のプロジェクト、
> バージョン履歴、サプライヤーの部品データが加わります。
> プロジェクトファイルはどちらでも開けます。[比較を見る](#デスクトップ版かブラウザ版か)。

<p align="center">
  <a href="#ダウンロード">ダウンロード</a> ·
  <a href="#お手持ちの-ai-で設計する">お手持ちの AI</a> ·
  <a href="#ブラウザ版-cherry-blossom-と-sakura">ブラウザ版と Sakura</a> ·
  <a href="#主な機能">主な機能</a> ·
  <a href="#機能一覧">機能一覧</a> ·
  <a href="#内部の仕組み">内部の仕組み</a> ·
  <a href="#ソースからビルド">ソースからビルド</a> ·
  <a href="#ライセンスとクレジット">ライセンス</a>
</p>

<br>

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🤖 AI のための設計</h3>
      Claude Code、Codex、Gemini CLI、OpenCode、Qwen Code、Goose のいずれかが、アプリの AI パネルの中で、あなた自身のプランで動きます。アカウントも API キーも不要です。AI が部品を選び、回路図を結線し、基板の部品配置と配線を行い、チェックを実行します。ネットをショートさせる操作はツールが拒否します。
    </td>
    <td width="33%" valign="top">
      <h3>⚡ 配線もチェックも</h3>
      レギュレータの電源段を理解した部品配置、ネットクラス・ネットごとの配線幅・ファインピッチ部品からの引き出しに対応した自動配線、サーマル付きのベタ、そして発注前の DRC と ERC。
    </td>
    <td width="33%" valign="top">
      <h3>📦 どんな設計も読み込み、製造データを出力</h3>
      KiCad、Altium Designer、EAGLE の設計を読み込めます。ガーバー、ドリル、BOM、実装座標データを 1 つの zip にまとめて、または JLCPCB 専用の形式で書き出せるほか、KiCad、Altium、Circuit JSON、STEP として他のツールにも渡せます。
    </td>
  </tr>
</table>

<br>

## ダウンロード

| | ダウンロード | |
|---|---|---|
| **macOS** | [Apple シリコン](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg) · [Intel](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg) | `.dmg`: Cherry Blossom を「アプリケーション」フォルダにドラッグ |
| **Windows** | [x64](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-x64.exe) · [Arm](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-arm64.exe) | Windows 10・11 |
| **Linux** | [AppImage（x64）](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-linux-x86_64.AppImage) | `chmod +x` してから実行 |

すべてのバージョンは[リリースページ](https://github.com/cherryblossomhq/pcb-editor/releases)にあります。

> [!NOTE]
> **macOS アプリは Apple による署名と公証を受けています。** Windows のインストーラーはまだ開発者証明書で
> 署名されていません。SmartScreen で「詳細情報 > 実行」を選んでください。

**プロジェクトの保存場所。** 各プロジェクトは `~/Documents/Cherry Blossom` にある `.json` ファイルで、
エディタの「Project file」ダウンロードと同じ形式です。File > Change Projects Folder… でフォルダを
どこへでも移せ、File > Open Project File… で別の場所にあるファイルを開けます。アプリは他のプログラムが
フォルダに加えた変更に追従するので、フォルダを Dropbox や iCloud Drive、あるいは git に置くこともできます。

## お手持ちの AI で設計する

AI パネル（`⌃L`）は、すでにお持ちのコーディングエージェントを、あなた自身のプランで動かします。
Send の横のメニューでエージェントを選んで、頼むだけです。接続も、サインインも、設定も、API キーの発行も
必要ありません。アプリは手元のコンピューターにインストールされているエージェントを見つけます。

| エージェント | 必要なもの | ピッカーに並ぶモデル |
|---|---|---|
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code/setup) | `claude`。Claude のプランまたは API キーでサインイン済みであること | アカウントで使えるモデルと、その effort と高速モード |
| [Codex](https://developers.openai.com/codex/cli) | `codex`。ChatGPT または API キーでサインイン済みであること | アカウントで使えるモデルと、その effort と高速モード |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `gemini`。サインイン済みであること | エージェントが提供するモデル。一度メッセージに答えると表示されます |
| [OpenCode](https://opencode.ai) | `opencode`。サインイン済みであること | 設定済みのすべてのプロバイダーの、すべてのモデル |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | `qwen`。サインイン済みであること | エージェントが提供するモデル。一度メッセージに答えると表示されます |
| [Goose](https://block.github.io/goose/) | `goose`。プロバイダーを設定済みであること | エージェントが提供するモデル。一度メッセージに答えると表示されます |

インストールされていない、またはサインインしていないエージェントは、コピーできるコマンドを添えて
直し方を示します。準備ができたら、メニューの **Look again** で見つけられます。

エージェントは、開いているプロジェクト上で Sakura のツールを使えます。ブラウザ版アプリのエージェントが
設計に使うのと同じツールです。Sakura の設計ガイドも渡され、エージェント自身の環境もそのまま使えます。
あなたの MCP サーバー、スキル、プラグイン、ツールも一緒です。エージェントはチャットごとに
`~/.cherryblossom/chats` の中にある専用フォルダ（日付と最初のメッセージから名付けられます。例：
`2026-12-16-a-blinky-board-1f3a9c2e`）で作業します。チャットを削除するときは、フォルダもゴミ箱に入れるかを確認し、プロジェクトを削除するときはそのチャットすべてのフォルダについて同じことを確認します（空のフォルダはそのまま消えます）。
エージェントとのチャットは、どのプロジェクトのものもコンピュータに保存され、アプリを開き直してもそのまま残っています。開くと、そのチャットのエージェントで続けられます。チャットの途中でエージェントを替えると、新しいエージェントにそれまでの会話が伝えられます。Sakura とのチャットは Cherry Blossom アカウントにプロジェクトと一緒に保存されます。コンピュータ上のプロジェクトについて初めて Sakura に頼むと、そのプロジェクトはチャットごとアカウントに移り（ファイルはゴミ箱へ移動）、Sakura はそちらで答えます。コンピュータに置いておくプロジェクトは、自分のエージェントで使うためのものです。
モデル選択の横のボタンで、エージェントごとにどこまで任せるかを選べます。
**Full access**（既定）は何も確認しません。
**Ask first** はファイルの変更やコマンドの実行の前に確認します（エージェント自身の設定で許可済みのものを除く）。
確認はパネルで行い、**Allow**、**Always allow**、**Deny** から選んで答えます。
エージェントの編集は作業中もキャンバスにリアルタイムで反映され、どの変更も 1 回で元に戻せます。

プロジェクトを開いて、次のように頼んでください。

> USB-C 給電の LED ドライバを設計して、基板のレイアウトと配線をして、チェックまでしてください。

> 警告を直してから、ガーバーデータを書き出してください。

### AI にできること

- **一文から始める。** プロジェクトを作成し（空のプロジェクト、または既存プロジェクトのコピー）、
  値・パッケージ・型番で部品を探し、ライブラリにない部品を作成します（`create_project`、
  `search_parts`、`create_part`）。
- **回路図を描く。** 部品を配置し、ピンを結線してネットに名前を付け、回路をブロックにまとめ、
  階層シートをまたいで、エンジニアが読める図面へとシートを整えます（`add_component`、
  `connect`、`group_parts`、`tidy_schematic`）。
- **基板をレイアウトして配線する。** 基板外形と層構成を設定し、役割に応じて部品を配置し
  （パスコンはそれぞれ受け持つピンのそばに）、電流に見合った配線幅を決め、自動配線し、
  GND をベタで埋め、要所では配線を手で引きます（`set_board`、`layout_pcb`、`set_net_width`、
  `route_pcb`、`set_pour`、`draw_trace`）。
- **自分の仕事をチェックする。** DRC と ERC を実行し、`look` で回路図、基板、3D ビューを確認します。
  画像とその裏付けとなる数値（重なり、シンボルを横切るワイヤー、未接続のピン、基板から
  はみ出した部品、未配線の接続）が得られるので、報告する前に見つけた問題を直します。
- **ファイルを渡す。** 製造データ、BOM と実装座標データ、KiCad または Altium プロジェクト、
  STEP モデル、Circuit JSON、プロジェクトファイルを、ダウンロードフォルダに書き出します
  （`export_files`）。

ブラウザ版アプリには、Cherry Blossom のサービスを必要とするツールもあります。
サプライヤーのデータから作る部品、AI のためのデータシートの読み取り（`find_part`、`read_datasheet`）、
そしてバージョン履歴（`save_version`、`restore_version`）です。デスクトップ版では、ライブラリにない
チップはエージェントが自分で描き、その部品は未検証として扱われます。大きな作り直しの前には、
エージェントがプロジェクトをコピーします。

### 正しい基板ができる理由

- **ネットは不可侵。** ツールの呼び出しはすべてネットリストと照合されます。誰も頼んでいない
  2 つのネットをつないでしまう編集や、ピンを浮かせてしまう編集は、該当するピンとネットを
  示して拒否され、何も変更されません（[`src/model/merges.ts`](src/model/merges.ts)）。
- **記憶ではなく実在の部品。** 記憶をもとに作った部品は未検証として扱われ、チェックでも
  そのことが示されます。
- **作ったものを自分の目で見る。** `look` はシートや基板をあなたが見ているとおりに描画し、
  チェックは問題ごとに部品、ピン、場所を指し示します。
- **すべての AI に共通の設計ガイド。** Sakura のプロンプト
  （[`src/ai/designGuide.ts`](src/ai/designGuide.ts)）は、お手持ちのエージェントにもそのまま渡されます。
  回路のまとめ方、IC へのパスコンの入れ方、読む人が追えるブロックの結線、基板の配線方法が書かれており、
  お手持ちのエージェントも Sakura と同じルールで設計します。
- **AI の編集はあなたの編集。** あなた自身の編集と同じドキュメントモデル、同じルールで動きます。
  お手持ちのエージェントの編集は共同編集者のようにリアルタイムで反映され、エージェントが作るものは、
  丸ごと受け入れるか捨てるかしかないブラックボックスではありません。

## ブラウザ版 Cherry Blossom と Sakura

同じエディタが **[trycherryblossom.com](https://www.trycherryblossom.com/app)** でも動いており、
インストールは不要です。ブラウザ版では、デスクトップアプリ単体では持てないものが加わります。

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🌸 エディタ内蔵の AI エージェント Sakura</h3>
      プロジェクトを開いて頼むだけです。Sakura は Web を検索してデータシートを読み、ライブラリにない部品はサプライヤーのデータから作成し、シートを結線して整え、基板の部品配置と配線を行い、チェックを実行し、報告する前に自分の仕事を目で見て確かめます。
      <br><br>
      手描きのスケッチやデータシートの PDF、BOM を添付でき、モデルは Claude か GPT を選ぶか、Auto に任せられます。
      <br><br>
      Sakura による変更はすべて、自分の編集と同じように元に戻せます。チャットはプロジェクトごとに保存されます。<b>Pro</b> プラン以上で利用できます。
    </td>
    <td width="50%" valign="top">
      <h3>☁️ クラウド上のプロジェクトを共同編集</h3>
      プロジェクトはアカウントに保存され、どのコンピューターからでも開けます。メールで編集者または閲覧者として共有したり、リンクを知っている人なら誰でも開けるようにしたりでき、プロジェクトを開いている全員に互いのカーソル、選択、編集がリアルタイムで表示されます。
      <br><br>
      バージョンに名前を付けて、どのバージョンにも戻れます。チップはサプライヤーのデータから作られ、そのピンとランドパターンはそのデータと照合済みです。3D ビューではサプライヤーのモデルも描画します。完成した基板は PCBWay や OSH Park に送り、そのサイトで発注できます。
      <br><br>
      エディタはすべて<b>無料</b>で使え、プロジェクトはアカウントに保存されます。Sakura は Pro プランからです。
    </td>
  </tr>
</table>

<p align="center">
  <a href="https://www.trycherryblossom.com/app"><b>アプリを開く →</b></a> ·
  <a href="https://www.trycherryblossom.com/pricing"><b>プラン →</b></a>
</p>

### デスクトップ版かブラウザ版か

| | デスクトップアプリ（このリポジトリ） | ブラウザ版 |
|---|---|---|
| **インストール** | macOS、Windows、Linux | 不要。最新のブラウザならどれでも |
| **価格** | 無料のオープンソース | エディタは無料、Sakura は Pro から |
| **オフラインで動作** | ✅ | — |
| **プロジェクトの保存先** | 手元のコンピューター上のフォルダ内のファイル | アカウント内。どのコンピューターからでも |
| **アプリ内で動くお手持ちの AI エージェント** | ✅ Claude Code、Codex、Gemini CLI、OpenCode、Qwen Code、Goose | — |
| **エディタ内蔵の AI エージェント Sakura** | — | ✅ Pro |
| **共同作業** | 同じコンピューター上のウィンドウ同士が互いに追従 | ✅ メールやリンクで共有、リアルタイム |
| **バージョン履歴** | — | ✅ |
| **サプライヤーの部品データとデータシート** | — | ✅ |
| **KiCad の 3D モデルライブラリ** | ✅ 初回に取得して保存、以後オフラインでも表示 | ✅ |

プロジェクトはファイルとして両者の間を行き来できます。一方でダウンロードし、もう一方でインポートしてください。

## 主な機能

ここに載せたスクリーンショットはすべて、このリポジトリのエディタで、同梱のサンプルを開いたものです。

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/schematic.jpg" alt="ESP32 ロボットコントローラの回路図。クリーム色のシート上で POWER、MCU、MOTOR DRIVER、LINE SENSORS、ENCODERS、OLED、BUTTONS、RECEIVER の各ブロックにまとめられ、部品ライブラリとインスペクタが開いている" width="100%">
      <br>
      <sub>ブロックごとにまとめた回路図。EDA でおなじみのクリーム色のシート。</sub>
      <h3>回路図として読める回路図</h3>
      直交するワイヤー、隣り合うピンに整然と並ぶネットラベル、ジャンクション、動かすとワイヤーがゴムのように追従する部品。部品を名前付きブロックにまとめれば（<code>⌘G</code>）、枠も部品に合わせて動きます。
      <br><br>
      <b>Tidy</b>（<code>T</code>）は、電源入力、レギュレータ、コントローラ、その通信先という信号の流れに沿ってシートを配置し直します。<b>Clean up</b> は、まずバラバラの部品を結線にもとづいてブロックにまとめます。どちらも 1 回で元に戻せる 1 つの操作で、ネットリストとピン単位で照合されます。
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/pcb.jpg" alt="Node-328 LED バーの基板。ATmega328P、74HC595、LM7805 と一列に並んだ LED が、赤の表面銅箔と青の裏面銅箔で配線され、GND ベタとスティッチングビアが入っている" width="100%">
      <br>
      <sub>2 層基板。配線とベタ済みで、リファレンスはパッドにかからない位置に配置。</sub>
      <h3>面倒な作業を引き受けるレイアウト</h3>
      自動配置は、各パスコンを受け持つピンのそばに置き、レギュレータの入出力コンデンサ、インダクタ、帰還用の分圧抵抗をそのピンのそばに配置します。自動配線はすべての銅箔層で A* 探索を行い、ビア、ネットを考慮したクリアランス、KiCad の穴クリアランス、ネットごとの配線幅に対応します。BGA のファンアウト、電源プレーンを分断しない配線、未配線で残った接続を妨げている配線の引き剥がしと再配線も行い、手で引いた配線はそのまま残します。処理はワーカーで動き、残りの接続数を数えながら進むので、高密度の基板でもエディタが固まることはありません。
      <br><br>
      45° 曲げ・円弧・ビアに対応したインタラクティブ配線、セグメントや角のドラッグによる配線の修正、ブラインド/ベリードビア対応の最大 32 層の銅箔層、裏面実装部品、自由な基板外形、取り付け穴、KiCad 独自フォントのテキスト、寸法線、サーマルスポークとスティッチングビア付きのベタとゾーン。
      <br><br>
      作業中のレイヤーは最前面に描かれ、他のレイヤーは薄く、暗く、または非表示に切り替えられます（<code>⇧S</code>）。ベタは塗りつぶし、輪郭のみ、非表示から選べます。配線、パッド、シルクが重なっている場所をダブルクリックすれば、Altium と同じように一覧から目的のものを選べます。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/3d.jpg" alt="デスクトップ版での Node-328 LED バーの 3D 表示。緑の基板上の ATmega328P、74HC595、LM7805、水晶、LED、抵抗、コンデンサが KiCad の 3D モデルで描画され、ミリ目盛り付きの暗いグリッドの上に表示されている" width="100%">
      <br>
      <sub>部品は KiCad 自身の 3D モデルで描画。右下の通知は、KiCad にモデルがない 2 つの部品を示しています。</sub>
      <h3>製造前に完成形を確認</h3>
      光沢のあるレジスト、めっきスルーホール、テンティング/開口ビア、好みの表面処理・レジスト・シルクの色で、基板を 3D 表示します。部品は実在のモデルがある場合にのみ描画し、それらしい形をでっち上げることはしません。
      <br><br>
      レイヤーを分解して層構成を確認したり、1 層だけを表示したり、ネットが通るすべての層をたどったりできます。
      <br><br>
      部品は KiCad 自身の 3D モデルで描画されます。初回に KiCad のライブラリから取得して保存するので、以後はオフラインでも表示できます。それ以外の部品にはモデル（STEP、OBJ、WRL、STL、GLB）をドロップして割り当てられます。STEP ファイルはワーカー上の OpenCascade で読み込むため、データが手元のマシンから出ることはありません。ブラウザ版アプリではサプライヤーのモデルも描画します。
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/checks.jpg" alt="チェックパネルを開いた ESP32 ロボットコントローラの基板。警告が 1 件表示されている: C4 が U2 のピン 24（VM1）から 7.1 mm 離れており、3 mm 未満が目安" width="100%">
      <br>
      <sub>受け持つピンから離れすぎたパスコンを検出し、その場所を指摘。</sub>
      <h3>電子回路を理解したチェック</h3>
      DRC は配線幅、クリアランス、ドリル径、アニュラリング、穴間距離、銅箔と基板端の距離、パッド上のビア、パッドにかかるシルクを検査します。JLCPCB、PCBWay、OSH Park を選べば、そのメーカーの層構成と製造限界がワンクリックで基板とルールに反映され、そのメーカーで製造できる基準で基板をチェックします。
      <br><br>
      ERC も備えています。直列抵抗のない LED、両端子が同じネットにつながった 2 ピン部品、他のどのピンにもないラベルなどを検出します。項目をクリックすれば原因の部品が選択され、誤検出は以後ずっと無視するよう設定できます。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/export.jpg" alt="ESP32 ロボットコントローラの上に開いたエクスポートダイアログ。形式が Manufacturing、Other tools、Mechanical、Project に分類され、Fabrication files が選択されて zip の中身が表示されているほか、DRC エラーも未配線もなくチェックに合格したことが示されている" width="100%">
      <br>
      <sub>基板メーカー、実装業者、他のツールが必要とするものすべてと、基板にまだ足りないものを、ダウンロード前に確認。</sub>
      <h3>どこへでも持ち出せる</h3>
      ベタ・レジスト・メタルマスク（ペースト）層を含む RS-274X ガーバー、長穴対応の Excellon ドリルデータ、BOM、実装座標データ、製造指示書を zip にまとめて出力。JLCPCB 向けには同社独自の形式で、ガーバー、LCSC 型番による BOM、JLCPCB のフットプリントの向きに合わせて各部品の回転を調整した CPL を出力します。ルールとネットクラスを引き継いだ KiCad 9 プロジェクトと Altium Designer プロジェクト（ベータ版）はいずれも部品の 3D モデル付き。tscircuit 向けの Circuit JSON、メカ CAD 向けに基板全体をまとめた STEP アセンブリも出力できます。エクスポートダイアログには各ファイルの中身と、製造前に基板にまだ必要なものが表示されます。
      <br><br>
      <b>KiCad、Altium、EAGLE を読み込み。</b>1 つの Import メニューから、KiCad のプロジェクト・基板・回路図（KiCad 6 以降と、KiCad 4・5 の回路図）、Altium Designer のプロジェクト・基板・回路図、EAGLE の基板と回路図を、シート、バス、ゾーン、ネットクラス、ルールごと読み込めます。エディタがまだ扱えない要素はレポートに明記され、黙って捨てられることはありません。
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/dashboard.jpg" alt="プロジェクトのダッシュボード。Import、Import KiCad、New project のボタンと、空のプロジェクト、プレビュー付きの 5 つのサンプル基板（ESP32 robot controller、Node-328 LED bar、555 LED blinker、3.3 V supply、ATmega328P minimal）が並んでいる" width="100%">
      <br>
      <sub>配線済みの 5 つのサンプルから始められます。開くと自分用のコピーになります。</sub>
      <h3>データはあなたのコンピューターに</h3>
      プロジェクトは作業しながら自動保存されます。どれもバージョン付きの単一ファイルで、ブラウザ版アプリを含め、どこでも開けます。古い形式のファイルは開くときに移行され、より新しいバージョンのファイルは壊さずに読み込みを拒否します。
      <br><br>
      1 つのプロジェクトを 2 つのウィンドウで開くと、互いの編集、カーソル、選択がそれぞれに表示され、元に戻す操作は自分の編集だけを取り消します。ブラウザ版アプリで複数人が使うリアルタイム共同編集と同じ仕組みです。
      <br><br>
      パネルは VS Code のように右側にタブとしてドッキングでき、Inspect、Parts、Rule checks を横に並べることも縦に重ねることもできます。ライト/ダークテーマ、初回のヒント、すべてのツールのショートカット（<code>?</code> で一覧表示）、すべての変更の取り消しに対応。
    </td>
  </tr>
</table>

<br>

## 機能一覧

<table>
  <tr>
    <td width="33%" valign="top">
      <h4>🧰 部品</h4>
      基本部品を内蔵: 抵抗、コンデンサ（セラミック、電解、タンタル）、インダクタ、可変抵抗、水晶振動子、ダイオード、LED、バイポーラトランジスタと MOSFET、電源/GND シンボル、電池・コイン電池ホルダー、スイッチ、リレー、ブザー。
      <br><br>
      それ以外の部品はプロジェクトの部品として、KiCad のシンボル・フットプリント・3D モデルから読み込むか、部品エディタで作成します。検索は値やパッケージを理解するので、<code>10k 0603</code> と入力すれば 10k の 0603 抵抗を配置できます。
    </td>
    <td width="33%" valign="top">
      <h4>✏️ 回路図</h4>
      ワイヤー · ネットラベル · グローバルラベルとポート · 電源/GND シンボル · ジャンクション · 未接続フラグ · ブロック · 階層シート（シンボルは Altium 方式で描画） · 図枠・区分・自動入力される表題欄付きのページ · バス · バリアント · タイトルや注記用のテキスト、線、矢印、多角形、矩形 · コピー、貼り付け、複製 · Tidy · Clean up · ネットを保ったままの回転、反転、ドラッグ。
      <h4>🟥 基板</h4>
      自動配置 · 詰め直し · 全層での自動配線 · BGA ファンアウト · インタラクティブ配線 · 配線の修正 · 円弧 · ビア · 最大 32 層の銅箔層 · ネットクラス · ネットごとの配線幅 · ベタとゾーン · キープアウト · サーマルスポーク · スティッチングビア · 部品と銅箔のロック · 自由な基板外形、切り欠き、取り付け穴 · 寸法線 · 参照画像 · 他レイヤーの表示/減光/非表示 · 重なった箇所での選択リスト · リファレンスの移動/非表示/リセット · 層構成、銅箔厚、表面処理、レジストとシルクの色 · JLCPCB、PCBWay、OSH Park のプロファイル · mm または mil 単位のデザインルール · レイヤーを分解した 3D ビュー。
    </td>
    <td width="33%" valign="top">
      <h4>📤 エクスポート</h4>
      ガーバー RS-274X · Excellon ドリル · BOM（CSV） · 実装座標データ（CSV） · 製造指示書 · JLCPCB 向け BOM と CPL · 3D モデル付き KiCad 9 プロジェクト · 3D モデル付き Altium Designer プロジェクト（ベータ版） · Circuit JSON · STEP AP214 アセンブリ · 3D ビューからの PNG · プロジェクトファイル。
      <h4>⌨️ ショートカット</h4>
      回路図: <code>W</code> ワイヤー · <code>L</code> ラベル · <code>B</code> ブロック · <code>R</code> 回転 · <code>T</code> Tidy · <code>⌘G</code> グループ化。<br>
      基板: <code>W</code> 配線 · <code>V</code> ビア · <code>L</code> レイヤー · <code>F</code> 裏返し · <code>⇧S</code> 他レイヤーの表示。<br>
      共通: <code>⌘Z</code> 元に戻す · <code>⌘B</code> シート · <code>?</code> ショートカット一覧。
    </td>
  </tr>
</table>

<br>

## 内部の仕組み

- **本物のエディタを包むデスクトップアプリ。** [`desktop/`](desktop) は Electron アプリです。
  メインプロセスがプロジェクトフォルダを受け持ってお手持ちのエージェントを動かし、各ページは [`src/`](src) のエディタで、
  Node へのアクセスを持たないサンドボックス内で動きます。同じ `src/` が trycherryblossom.com の
  ブラウザ版アプリも動かしています。
- **書き込むのは 1 つ、ウィンドウはいくつでも。** プロジェクトフォルダに書き込むのはメインプロセスだけです。
  エディタのウィンドウとエージェントのツール呼び出しは、編集で何が変わったかをメインプロセスに送り、
  開いているすべてのウィンドウがそれに追従します。ブラウザ版アプリのタブが共同編集者の編集に追従するのと同じです。
- **ツール呼び出しはエディタ自身のコードで動く。** エージェントの呼び出しは、依頼元のエディタウィンドウの中で
  Sakura 自身の実行エンジンによって動くので、`look` は本物の画像を描き、配線エンジンはそのワーカーで動きます。
  ブラウザ上の Sakura の場合とまったく同じです。
- **独自のドキュメントモデル。** 型付けされた ECAD プロジェクトを純粋関数で編集します。描いたものと
  画面表示の間にコンパイル工程はありません。接続情報、チェック、エクスポートはすべて同じモデルを読みます。
- **ネットは不可侵。** 移動、回転、貼り付け、ドラッグ、Tidy はすべてネットリストと照合されます。
  2 つのネットをショートさせたりピンを切り離したりする編集は、理由を一文で示して拒否され、
  何も変更されません。
- **要所で高速。** 空間インデックス、メモ化された解析、ワーカーで動く自動配線・Tidy・
  STEP 読み込み。3D ビューと KiCad・Altium・EAGLE のコンバーターは、必要になったときにだけ読み込みます。
- **しっかりしたファイル形式。** バージョン付きで、読み込み時に移行され、未知のフィールドも
  受け入れて保存後も保持します。
- **編集は変更として伝わる。** すべての編集はプロジェクトの要素に対する変更のリストとして記述され
  （`host/project-changes.ts`）、開いているすべてのコピーで同じように適用されます。そのため 2 つのウィンドウでも、
  ブラウザ版アプリの 2 人でも、互いに上書きすることなく 1 つのプロジェクトを編集できます。
- **徹底したテスト。** 5,000 件を超えるユニットテスト。ランダムなシートにランダムな編集を加える
  ファザー、Circuit JSON と KiCad を経由するラウンドトリップ、書き出した STEP と KiCad データの
  読み戻し検証、Altium と EAGLE の設計の読み込みと比較、さらにコピーの場所を指定すればオープンソースの
  KiCad 基板約 1,500 枚を読み込むコーパステスト（`npm run test:corpus`）を含みます。加えて、
  アプリを起動し、ウィンドウ内のエディタを操作して MCP サーバーを呼び出す Electron のテストスイートもあります。

## ソースからビルド

**Node 24** が必要です（[`.nvmrc`](.nvmrc) を参照）。

```bash
git clone https://github.com/cherryblossomhq/pcb-editor
cd pcb-editor
npm install && npm --prefix desktop install
npm run desktop        # アプリをビルドして開く
npm run desktop:dev    # 開発ビルド（エディタのテスト用フック付き）
npm run desktop:dist   # この OS 用のインストーラーを desktop/release/ に作成
```

環境変数も API キーも、用意すべき外部サービスも不要です。
アプリ自体のガイドは [`desktop/README.md`](desktop/README.md) にあります。

```bash
npm run check                       # エディタの型チェックとユニットテスト
npm --prefix desktop run check      # デスクトップアプリの型チェック、テスト、ビルド
npm --prefix desktop run test:e2e   # アプリを起動し、エディタと MCP サーバーを操作
```

初めてのコントリビューターと AI エージェントは、まず [`AGENTS.md`](AGENTS.md) を読んでください。
アーキテクチャ、デスクトップアプリ、ファイル形式、ハマりやすい点がまとめてあります。

> [!IMPORTANT]
> **ベータ版です。** 回路図エディタと基板エディタは一通り動作し、サンプルはガーバーデータの
> 出力まで通りますが、粗削りな部分や互換性のない変更があることをご承知おきください。
> 高密度の基板では、自動配線が最後のいくつかの接続を残すことがあり、シミュレーション機能はまだありません。
> Issue を立てる際は、再現手順、使用 OS、そして共有可能であればプロジェクトファイルを添えてください。

## コントリビューション

**現在、プルリクエストは受け付けていません。** プロジェクトはまだ初期段階で、アーキテクチャそのものが
日々変わっています。時間をかけて作っていただいた PR も、レビューされないまま放置されたり、私たちが
書き直している部分と衝突して閉じられたりするかもしれません。あなたの貴重な時間を無駄にしないよう、
先にお伝えしておきます。

バグ報告は本当に助かります。[Issue を作成](https://github.com/cherryblossomhq/pcb-editor/issues)してください。
セキュリティ上の問題を見つけた場合は、公開の場に投稿せず、メンテナーに直接ご連絡ください。

---

## ライセンスとクレジット

[AGPL-3.0-or-later](LICENSE)。商用利用、改変、再配布、これを元にしたビジネスも自由です。
唯一の義務は、改変版を配布する場合、または改変版を他者が利用するネットワークサービスとして運用する
場合に、その利用者へ改変版の完全なソースコードを同じライセンスで提供することです。

このエディタで基板を設計すること（販売する基板を含む）には、一切の義務が生じません。このライセンスが
対象とするのはエディタのソースコードであり、あなたの回路ではありません。

サードパーティのコンポーネントには、それぞれのライセンスが適用されます。
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) を参照してください。「Cherry Blossom」の名称と
桜のロゴは商標であり、ライセンスの対象外です。フォークする場合は名称とブランドを変更してください。

<sub>KiCad、Altium、EAGLE、JLCPCB、PCBWay、OSH Park、Claude、ChatGPT、Codex、Cursor およびその他の製品名は、各所有者の商標です。Cherry Blossom は独立したプロジェクトであり、これらの所有者と提携関係になく、承認も受けていません。これらの名称は、互換性のあるワークフロー、ツール、ファイル形式を説明する目的でのみ使用しています。</sub>

<p align="center">
  <a href="https://www.trycherryblossom.com"><img src="public/logo.svg" width="28" alt="Cherry Blossom"></a><br>
  <sub>ハードウェアコミュニティのために 🌸 を込めて。</sub>
</p>

## スター履歴

[![スター履歴のグラフ](https://api.star-history.com/svg?repos=cherryblossomhq/pcb-editor&type=Date)](https://www.star-history.com/#cherryblossomhq/pcb-editor&Date)
