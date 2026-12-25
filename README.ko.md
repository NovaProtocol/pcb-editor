<p align="center">
  <a href="https://www.trycherryblossom.com">
    <img src="desktop/build/icon.svg" width="100" height="100" alt="Cherry Blossom 앱 아이콘: 흰 바탕에 꽃잎 다섯 장의 벚꽃">
  </a>
</p>

<h1 align="center">Cherry Blossom 데스크톱</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <b>한국어</b>
</p>

<p align="center"><sub>이 README는 영어 원문을 번역한 것입니다. 내용이 서로 다르면 영어판을 따릅니다.</sub></p>

> [!NOTE]
> **이 포크 안내:** 이 저장소는 Cherry Blossom의 셀프 호스팅 웹 포크입니다. 셀프 호스팅 서버, 임시 에이전트 링크, REST API, MCP, 보안 설정은 영어 README의 [Self-hosting (web)](README.md#self-hosting-web)과 [Temporary agent link](README.md#temporary-agent-link)에만 문서화되어 있습니다. 이 포크에는 호스트형 Sakura, 관리형 AI 로그인, 계정, 클라우드 프로젝트/공유, 공급사 LCSC 조회가 없습니다. 아래 데스크톱 및 브라우저 앱 설명은 업스트림 프로젝트의 내용으로 참고용입니다.

<p align="center">
  <b>AI를 위해 만든, 내 컴퓨터에서 하는 오픈소스 PCB 설계.</b><br>
  오프라인에서 동작하고 프로젝트를 파일로 보관하는 macOS, Windows, Linux용 회로도·PCB 에디터입니다.<br>
  Claude Code, Codex, Gemini CLI, OpenCode, Qwen Code 또는 Goose를 앱 안에서 바로 실행하면, 에이전트가 실시간으로 부품을 고르고 회로도를 그리며,<br>
  보드를 배치·배선하고, 스스로 결과를 검사합니다.<br>
  KiCad, Altium, EAGLE 설계를 가져오고, 거버 파일, KiCad, Altium, STEP으로 내보낼 수 있습니다.
</p>

<p align="center">
  <img alt="앱 안의 내 AI 에이전트" src="https://img.shields.io/badge/AI-your%20own%20agent-8b5cf6?style=flat-square">
  <img alt="라이선스: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-e0335e?style=flat-square">
  <img alt="TypeScript strict 모드" src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Electron" src="https://img.shields.io/badge/Electron-45-47848f?style=flat-square&logo=electron&logoColor=white">
  <img alt="테스트 5,000개 이상" src="https://img.shields.io/badge/tests-5%2C000%2B-2f8a57?style=flat-square">
  <img alt="상태: 베타" src="https://img.shields.io/badge/status-beta-d69e2e?style=flat-square">
</p>

<h3 align="center">
  다운로드:
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg">macOS (Apple 실리콘)</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg">macOS (Intel)</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-x64.exe">Windows</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-linux-x86_64.AppImage">Linux</a>
</h3>

<p align="center">
  아무것도 설치하고 싶지 않으신가요? <a href="https://www.trycherryblossom.com/app"><b>브라우저에서 Cherry Blossom을 여세요</b></a>. 저희 내장 에이전트 <b>Sakura</b>가 함께합니다.
</p>

<br>

<p align="center">
  <img src="documentation/images/desktop-claude-code.png" alt="macOS에서 실행한 Cherry Blossom 데스크톱과 AI 패널에서 작업 중인 Claude Code: ESP32 로봇 컨트롤러의 디커플링 경고를 고쳐 달라는 요청을 받고, C4를 모터 드라이버 옆에 배치했으며, 두 넷을 단락시킬 이동은 거부당했고, 연결 2개를 배선한 뒤 검사를 실행해 통과함" width="100%">
  <br>
  <sub>AI 패널에서 ESP32 로봇 컨트롤러의 디커플링을 고치는 Claude Code: C4를 옮기고, 두 넷을 단락시킬 이동은 거부당한 뒤, 다시 배선하고 검사를 실행합니다.</sub>
</p>

> [!NOTE]
> **하나의 에디터, 두 가지 실행 방법.** 이 저장소는 Cherry Blossom 데스크톱입니다.
> 오프라인에서 동작하는 에디터 전체에, 내 컴퓨터에 파일로 저장되는 프로젝트를 갖췄고, 이미
> 쓰고 있는 AI 에이전트가 앱 안에 내장되어 있습니다. 같은 에디터가 브라우저에서
> [trycherryblossom.com](https://www.trycherryblossom.com)을 구동하며, 그곳에서는
> **Sakura**(에디터 안의 AI 에이전트), 공유하고 함께 편집하는 클라우드 프로젝트,
> 버전 기록, 공급사 부품 데이터가 더해집니다. 프로젝트 파일은 양쪽에서
> 모두 열립니다. [둘을 비교해 보세요](#데스크톱-아니면-브라우저).

<p align="center">
  <a href="#다운로드">다운로드</a> ·
  <a href="#내-ai로-설계하기">내 AI</a> ·
  <a href="#브라우저에서-쓰는-cherry-blossom-sakura와-함께">브라우저에서, Sakura와 함께</a> ·
  <a href="#기능">기능</a> ·
  <a href="#전체-기능-목록">전체 기능 목록</a> ·
  <a href="#내부-구조">내부 구조</a> ·
  <a href="#소스에서-빌드하기">소스에서 빌드하기</a> ·
  <a href="#라이선스-및-크레딧">라이선스</a>
</p>

<br>

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🤖 AI를 위해 만든 에디터</h3>
      Claude Code, Codex, Gemini CLI, OpenCode, Qwen Code 또는 Goose가 내 플랜으로 앱의 AI 패널에서 실행됩니다. 계정도, API 키도 필요 없습니다. AI가 부품을 고르고, 회로도를 연결하고, PCB를 배치·배선하고, 검사까지 실행합니다. 도구 자체가 넷 단락을 거부합니다.
    </td>
    <td width="33%" valign="top">
      <h3>⚡ 배선과 검사까지</h3>
      레귤레이터 전원단을 이해하는 배치, 넷 클래스·넷별 트레이스 폭·파인 피치 이스케이프 배선을 지원하는 오토라우터, 서멀 릴리프를 갖춘 카퍼 푸어, 그리고 주문 전 디자인 룰 체크(DRC)와 전기 규칙 검사(ERC).
    </td>
    <td width="33%" valign="top">
      <h3>📦 어떤 설계든 가져오고, 제조 파일로 내보내기</h3>
      KiCad, Altium Designer, EAGLE 설계를 가져올 수 있습니다. 거버, 드릴, BOM, 픽앤플레이스를 zip 하나로 묶거나, JLCPCB 전용 파일로, 또는 다른 도구용(KiCad, Altium, Circuit JSON, STEP)으로 보드를 내보냅니다.
    </td>
  </tr>
</table>

<br>

## 다운로드

| | 다운로드 | |
|---|---|---|
| **macOS** | [Apple 실리콘](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg) · [Intel](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg) | `.dmg`: Cherry Blossom을 응용 프로그램 폴더로 끌어다 놓으세요 |
| **Windows** | [x64](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-x64.exe) · [Arm](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-arm64.exe) | Windows 10 및 11 |
| **Linux** | [AppImage (x64)](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-linux-x86_64.AppImage) | `chmod +x`로 실행 권한을 준 뒤 실행하세요 |

모든 버전은 [릴리스 페이지](https://github.com/cherryblossomhq/pcb-editor/releases)에 있습니다.

> [!NOTE]
> **macOS 앱은 Apple의 서명과 공증을 받았습니다.** Windows 설치 파일은 아직 개발자
> 인증서로 서명되지 않았습니다. SmartScreen에서 추가 정보 > 실행을 선택하세요.

**프로젝트가 저장되는 곳.** 각 프로젝트는 `~/Documents/Cherry Blossom` 안의 `.json`
파일이며, 에디터의 "Project file" 다운로드와 같은 형식입니다. File > Change Projects
Folder…로 폴더를 원하는 곳으로 옮기고, File > Open Project File…로 다른 곳에 있는
파일을 열 수 있습니다. 앱은 다른 프로그램이 폴더에 만든 변경도 따라가므로, 폴더를
Dropbox나 iCloud Drive, 또는 git 안에 둘 수 있습니다.

## 내 AI로 설계하기

AI 패널(`⌃L`)은 이미 갖고 있는 코딩 에이전트를 내 플랜으로 실행합니다. Send 옆
메뉴에서 에이전트를 고르고 요청하면 됩니다. 연결하거나 로그인하거나 설정할 것도,
만들 API 키도 없습니다. 앱이 내 컴퓨터에 설치된 에이전트를 찾아 줍니다.

| 에이전트 | 필요한 것 | 선택기에 나오는 모델 |
|---|---|---|
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code/setup) | `claude`, Claude 플랜 또는 API 키로 로그인된 상태 | 내 계정의 모델과 각 모델의 effort, fast mode |
| [Codex](https://developers.openai.com/codex/cli) | `codex`, ChatGPT 또는 API 키로 로그인된 상태 | 내 계정의 모델과 각 모델의 effort, fast mode |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `gemini`, 로그인된 상태 | 에이전트가 제공하는 모델, 메시지에 한 번 답한 뒤부터 |
| [OpenCode](https://opencode.ai) | `opencode`, 로그인된 상태 | 설정해 둔 모든 프로바이더의 모든 모델 |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | `qwen`, 로그인된 상태 | 에이전트가 제공하는 모델, 메시지에 한 번 답한 뒤부터 |
| [Goose](https://block.github.io/goose/) | `goose`, 프로바이더 설정 완료 | 에이전트가 제공하는 모델, 메시지에 한 번 답한 뒤부터 |

설치되지 않았거나 로그인되지 않은 에이전트는 복사할 명령과 함께 해결 방법을 알려
주며, 준비가 끝나면 메뉴의 **Look again**으로 다시 찾을 수 있습니다.

에이전트는 열려 있는 프로젝트에서 Sakura의 도구, 즉 브라우저 앱의 에이전트가 설계할
때 쓰는 바로 그 도구와 Sakura의 설계 가이드를 받으며, 자신의 환경도 그대로 유지합니다.
여러분의 MCP 서버, 스킬, 플러그인, 도구가 함께 따라옵니다. 에이전트는 채팅마다
`~/.cherryblossom/chats` 안의 전용 폴더(날짜와 첫 메시지로 이름이 붙습니다. 예:
`2026-12-16-a-blinky-board-1f3a9c2e`)에서 작업합니다. 채팅을 지울 때 폴더도 휴지통으로 옮길지 묻고, 프로젝트를 지울 때는 그 채팅들의 폴더 모두에 대해 같은 것을 묻습니다(빈 폴더는 그냥 지워집니다).
에이전트와의 채팅은 어느 프로젝트의 것이든 컴퓨터에 저장되어, 앱을 다시 열어도 그대로 남아 있습니다. 채팅을 열면 그 채팅의 에이전트로 이어서 진행합니다. 채팅 도중 에이전트를 바꾸면 새 에이전트에게 그때까지의 대화가 전달됩니다. Sakura와의 채팅은 Cherry Blossom 계정에 프로젝트와 함께 저장됩니다. 컴퓨터에 있는 프로젝트에 대해 처음으로 Sakura에게 요청하면 그 프로젝트가 채팅과 함께 계정으로 옮겨지고(파일은 휴지통으로 이동) Sakura는 그곳에서 답합니다. 컴퓨터에 두는 프로젝트는 내 에이전트와 쓰기 위한 것입니다.
모델 선택기 옆 버튼으로 에이전트마다 얼마나 자유롭게 일할지 고릅니다.
**Full access**(기본값)는 아무것도 묻지 않습니다.
**Ask first**는 파일을 바꾸거나 명령을 실행하기 전에 묻습니다(에이전트 자신의 설정이 이미 허용한 것은 제외).
질문은 패널에서 **Allow**, **Always allow**, **Deny**로 답합니다. 에이전트가 작업하는 동안 그 편집이
캔버스에 실시간으로 나타나고, 모든 변경은 실행 취소 한 번으로 되돌릴 수 있습니다.

프로젝트를 열고 이렇게 요청해 보세요.

> USB-C 전원 LED 드라이버를 설계하고, 보드를 배치하고 배선한 다음 검사해 줘.

> 경고를 고친 다음 거버 파일을 내보내 줘.

### AI가 할 수 있는 일

- **한 문장에서 시작합니다.** 프로젝트를 만들고(빈 프로젝트 또는 기존 프로젝트의
  사본), 값·패키지·부품 번호로 부품을 찾고, 라이브러리에 없는 부품은 직접 만듭니다
  (`create_project`, `search_parts`, `create_part`).
- **회로도를 그립니다.** 부품을 배치하고, 핀을 연결하고, 넷 이름을 붙이고, 회로를
  블록으로 묶고, 계층 시트 전체에 걸쳐 엔지니어가 읽을 수 있는 도면으로 시트를
  정리합니다(`add_component`, `connect`, `group_parts`, `tidy_schematic`).
- **보드를 배치하고 배선합니다.** 외곽선과 적층 구조(스택업)를 정하고, 부품을 역할에
  따라 배치하고(디커플링 커패시터는 각자 담당하는 핀 옆에), 전류에 맞춰 트레이스 폭을
  정하고, 자동 배선하고, GND 카퍼 푸어를 깔고, 중요한 곳은 트레이스를 직접 그립니다
  (`set_board`, `layout_pcb`, `set_net_width`, `route_pcb`, `set_pour`,
  `draw_trace`).
- **스스로 결과를 검사합니다.** 디자인 룰 체크와 전기 규칙 검사를 실행하고, `look`으로
  회로도, 보드 또는 3D 보기를 봅니다. 이미지와 함께 그 뒤의 수치(겹침, 심볼을 관통하는
  와이어, 연결되지 않은 핀, 보드 밖으로 나간 부품, 미배선 연결)를 받으므로, 보고하기
  전에 눈에 보이는 문제를 고칩니다.
- **파일을 건네줍니다.** 제조 파일, BOM과 픽앤플레이스, KiCad 또는 Altium 프로젝트,
  STEP 모델, Circuit JSON 또는 프로젝트 파일을 다운로드 폴더에 저장합니다
  (`export_files`).

브라우저 앱에는 Cherry Blossom의 서비스가 필요한 도구도 있습니다. 공급사 데이터로
만드는 부품, AI를 위해 읽어 주는 데이터시트(`find_part`, `read_datasheet`), 그리고
버전 기록(`save_version`, `restore_version`)입니다. 데스크톱에서는 라이브러리에 없는
칩을 에이전트가 직접 그리며, 그 부품은 미검증으로 표시됩니다. 큰 재작업 전에는
에이전트가 프로젝트를 복사해 둡니다.

### 보드가 제대로 나오는 이유

- **넷은 신성불가침입니다.** 모든 도구 호출은 넷리스트와 대조해 검사됩니다. 아무도
  요청하지 않은 두 넷을 합치거나 핀을 떠 있게 만드는 편집은 해당 핀과 넷을 명시하며
  거부되고, 아무것도 바뀌지 않습니다
  ([`src/model/merges.ts`](src/model/merges.ts)).
- **기억이 아닌 실제 부품.** 기억에 의존해 만든 부품은 미검증으로 표시되고, 검사에서도
  그렇게 알려 줍니다.
- **자기가 만든 결과를 직접 봅니다.** `look`은 사용자가 보는 그대로 시트나 보드를 그려
  주고, 검사는 각 문제를 부품, 핀, 위치로 짚어 줍니다.
- **모든 AI에 하나의 설계 가이드.** Sakura의 프롬프트
  ([`src/ai/designGuide.ts`](src/ai/designGuide.ts))가 내 에이전트에게도 그대로
  주어집니다. 회로를 묶는 법, 칩을 디커플링하는 법, 읽는 사람이 따라갈 수 있게 블록을
  연결하는 법, 보드를 배선하는 법이 담겨 있어, 내 에이전트도 Sakura와 같은 규칙으로
  설계합니다.
- **AI의 편집이 곧 내 편집입니다.** 내 편집과 같은 문서 모델, 같은 규칙을 씁니다.
  에이전트의 편집은 공동 작업자의 편집처럼 실시간으로 반영되며, 에이전트가 만든
  결과물은 통째로 받아들이거나 버려야 하는 블랙박스가 아닙니다.

## 브라우저에서 쓰는 Cherry Blossom, Sakura와 함께

같은 에디터가 <b>[trycherryblossom.com](https://www.trycherryblossom.com/app)</b>에서
설치 없이 실행됩니다. 브라우저에서는 데스크톱 앱 혼자서는 가질 수 없는 것들이
더해집니다.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🌸 에디터 속 AI 에이전트, Sakura</h3>
      프로젝트를 열고 물어보면 됩니다. Sakura는 웹을 검색하고 데이터시트를 읽고, 라이브러리에 없는 부품은 공급사 데이터로 만들고, 시트를 연결하고 정리하며, 보드를 배치·배선하고, 검사를 실행하고, 보고하기 전에 자기 결과물을 직접 살펴봅니다.
      <br><br>
      스케치, 데이터시트 PDF, BOM을 첨부할 수 있고, 모델은 Claude나 GPT 중에서 고르거나 Auto에 맡길 수 있습니다.
      <br><br>
      Sakura가 한 모든 변경은 내 편집처럼 실행 취소할 수 있고, 채팅은 프로젝트별로 저장됩니다. <b>Pro</b> 플랜부터 포함됩니다.
    </td>
    <td width="50%" valign="top">
      <h3>☁️ 함께 편집하는 클라우드 프로젝트</h3>
      프로젝트는 계정에 저장되어 어느 컴퓨터에서든 열 수 있습니다. 이메일로 편집자나 뷰어를 초대해 공유하거나, 링크가 있는 누구에게나 공개할 수 있으며, 프로젝트를 열어 둔 모든 사람이 서로의 커서, 선택, 편집을 실시간으로 봅니다.
      <br><br>
      버전에 이름을 붙이고 언제든 그 버전으로 되돌아갈 수 있습니다. 칩은 공급사 데이터로 만들어지고 핀과 랜드 패턴도 그 데이터와 대조해 검사되며, 3D 보기는 공급사 모델도 그려 줍니다. 완성한 보드를 PCBWay나 OSH Park로 보내 그곳에서 주문할 수도 있습니다.
      <br><br>
      에디터 전체는 계정에 프로젝트를 저장하는 것까지 <b>무료</b>이며, Sakura는 Pro부터입니다.
    </td>
  </tr>
</table>

<p align="center">
  <a href="https://www.trycherryblossom.com/app"><b>앱 열기 →</b></a> ·
  <a href="https://www.trycherryblossom.com/pricing"><b>플랜 →</b></a>
</p>

### 데스크톱, 아니면 브라우저?

| | 데스크톱 앱 (이 저장소) | 브라우저에서 |
|---|---|---|
| **설치** | macOS, Windows, Linux | 필요 없음: 최신 브라우저라면 어느 것이든 |
| **가격** | 무료 오픈소스 | 에디터는 무료, Sakura는 Pro부터 |
| **오프라인 동작** | ✅ | — |
| **내 프로젝트** | 내 컴퓨터 폴더 안의 파일 | 내 계정에, 어느 컴퓨터에서든 |
| **앱 안의 내 AI 에이전트** | ✅ Claude Code, Codex, Gemini CLI, OpenCode, Qwen Code, Goose | — |
| **에디터 속 AI 에이전트 Sakura** | — | ✅ Pro |
| **함께 작업하기** | 내 컴퓨터의 창끼리 서로의 편집을 따라감 | ✅ 이메일이나 링크로 공유, 실시간 |
| **버전 기록** | — | ✅ |
| **공급사 부품 데이터와 데이터시트** | — | ✅ |
| **KiCad 3D 모델 라이브러리** | ✅ 처음 한 번 받아 저장, 이후 오프라인에서도 표시 | ✅ |

프로젝트는 파일로 둘 사이를 오갑니다. 한쪽에서 다운로드해 다른 쪽에서 가져오면
됩니다.

## 기능

아래 스크린샷은 모두 이 저장소의 에디터로 기본 제공 예제를 연 화면입니다.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/schematic.jpg" alt="ESP32 로봇 컨트롤러의 회로도: 크림색 시트 위에 POWER, MCU, MOTOR DRIVER, LINE SENSORS, ENCODERS, OLED, BUTTONS, RECEIVER 블록으로 묶여 있고, 부품 라이브러리와 Inspector가 열려 있음" width="100%">
      <br>
      <sub>고전적인 크림색 EDA 시트 위, 블록으로 묶인 회로도.</sub>
      <h3>회로도다운 회로도</h3>
      직각 와이어, 이웃한 핀에 나란히 놓이는 넷 레이블, 접합점, 움직이면 와이어가 고무줄처럼 따라오는 부품. 부품을 이름 붙인 블록으로 묶으면(<code>⌘G</code>) 프레임이 부품을 따라갑니다.
      <br><br>
      <b>Tidy</b>(<code>T</code>)는 신호 흐름에 따라 시트를 다시 배치합니다. 전원 입력, 레귤레이션, 컨트롤러, 그리고 컨트롤러와 통신하는 부분 순입니다. <b>Clean up</b>은 그에 앞서 흩어진 부품을 연결 관계에 따라 블록으로 묶습니다. 둘 다 실행 취소 한 번으로 되돌릴 수 있고, 둘 다 넷리스트와 핀 단위로 대조해 검사합니다.
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/pcb.jpg" alt="Node-328 LED 바의 PCB: ATmega328P, 74HC595, LM7805와 LED 한 줄이 빨간색 상단 동박과 파란색 하단 동박으로 배선되어 있고, GND 푸어와 스티칭 비아가 있음" width="100%">
      <br>
      <sub>2층 보드, 배선과 카퍼 푸어 완료. 부품 번호는 패드를 피해 배치.</sub>
      <h3>귀찮은 일은 레이아웃이 알아서</h3>
      자동 배치는 디커플링 커패시터를 각자 담당하는 핀 옆에, 레귤레이터의 커패시터·인덕터·피드백 분압 저항은 레귤레이터 핀 옆에 놓습니다. 오토라우터는 모든 동박 레이어에서 비아를 써 가며 A*로 배선하고, 넷별 클리어런스, KiCad의 홀 클리어런스, 넷별 트레이스 폭을 지키며, BGA를 팬아웃하고, 전원 플레인을 끊지 않고, 남은 연결을 막고 있는 배선은 걷어 내고 다시 깔며, 직접 배선한 동박은 그대로 둡니다. 워커에서 실행되며 남은 연결 수를 세어 가며 진행하므로, 밀집한 보드에서도 에디터가 멈추지 않습니다.
      <br><br>
      45° 꺾임·아크·비아를 지원하는 인터랙티브 배선, 세그먼트와 코너를 드래그해 모양을 바꾸는 트레이스, 블라인드/베리드 비아를 포함한 최대 32층 동박, 하단 실장 부품, 자유로운 보드 외곽선, 마운팅 홀, KiCad 자체 폰트의 텍스트, 치수, 그리고 서멀 릴리프와 스티칭 비아를 갖춘 푸어와 존.
      <br><br>
      작업 중인 레이어는 맨 앞에 그려지고, 나머지 레이어는 옅게, 어둡게 또는 숨김으로 표시됩니다(<code>⇧S</code>). 푸어는 채움, 외곽선, 끔 중에서 고를 수 있습니다. 트랙, 패드, 실크스크린이 겹친 곳을 더블클릭하면 Altium처럼 목록에서 원하는 항목을 고를 수 있습니다.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/3d.jpg" alt="데스크톱 앱에서 3D로 본 Node-328 LED 바: 녹색 보드 위의 ATmega328P, 74HC595, LM7805, 크리스털, LED, 저항, 커패시터가 KiCad 3D 모델로 그려져 있고, 밀리미터 눈금이 있는 어두운 그리드 위에 있음" width="100%">
      <br>
      <sub>부품을 KiCad의 3D 모델로 그립니다. 오른쪽 아래 안내는 KiCad에 모델이 없는 부품 두 개를 알려 줍니다.</sub>
      <h3>만들기 전에 미리 보기</h3>
      광택 있는 솔더 마스크, 도금 홀, 텐팅 또는 오픈 비아, 그리고 원하는 표면 처리·솔더 마스크·실크스크린 색상으로 보드를 3D로 봅니다. 부품은 실제 모델이 있을 때만 그리며, 지어낸 형상은 절대 쓰지 않습니다.
      <br><br>
      레이어를 펼쳐 적층 구조를 보거나, 한 레이어만 따로 보거나, 넷 하나가 지나가는 모든 레이어를 따라가 볼 수 있습니다.
      <br><br>
      부품은 KiCad의 3D 모델로 그려집니다. 처음 한 번 KiCad 라이브러리에서 받아 저장하므로 이후에는 오프라인에서도 보입니다. 그 밖의 부품에는 모델(STEP, OBJ, WRL, STL, GLB)을 끌어다 놓을 수 있습니다. STEP 파일은 워커 안의 OpenCascade가 읽으므로, 어떤 데이터도 내 컴퓨터 밖으로 나가지 않습니다. 브라우저 앱은 공급사 모델도 그려 줍니다.
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/checks.jpg" alt="검사(Checks) 패널이 열린 ESP32 로봇 컨트롤러 PCB. 경고 1건: C4가 U2 24번 핀(VM1)에서 7.1 mm 떨어져 있음, 3 mm 이내 권장" width="100%">
      <br>
      <sub>담당 핀에서 너무 멀리 떨어진 디커플링 커패시터를 찾아 위치를 짚어 줍니다.</sub>
      <h3>전자 회로를 아는 검사</h3>
      트레이스 폭, 클리어런스, 드릴, 애뉼러 링, 홀 간 간격, 동박과 보드 외곽 간 간격, 패드 내 비아, 패드 위 실크스크린을 확인하는 디자인 룰 체크. JLCPCB, PCBWay, OSH Park 중 하나를 고르면 클릭 한 번으로 그 제조사의 적층 구조와 공정 한계가 보드와 룰에 반영되어, 검사가 그 제조사가 만들 수 있는 기준으로 보드를 확인합니다.
      <br><br>
      전기 규칙 검사도 있습니다. 직렬 저항 없는 LED, 자기 자신에게 단락된 2핀 부품, 다른 핀에는 없는 레이블 같은 문제를 찾습니다. 항목을 클릭하면 원인이 된 요소가 선택되고, 오탐은 영구히 무시할 수 있습니다.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/export.jpg" alt="ESP32 로봇 컨트롤러 위에 열린 내보내기(Export) 대화 상자: 형식이 Manufacturing, Other tools, Mechanical, Project로 묶여 있고, Fabrication files가 선택되어 zip에 무엇이 들어가는지 보여 주며, DRC 오류 없이 검사를 통과했고 미배선 연결도 없다는 메모가 있음" width="100%">
      <br>
      <sub>다운로드하기 전에, 제조사·조립 업체·다른 도구에 필요한 모든 것과 보드에 아직 부족한 점을 보여 줍니다.</sub>
      <h3>어디로든 가져가기</h3>
      카퍼 푸어, 솔더 마스크, 페이스트(스텐실)를 포함한 RS-274X 거버 파일, 슬롯을 포함한 Excellon 드릴 파일, BOM, 부품 좌표 파일(픽앤플레이스), 제조 노트를 zip으로 묶어 제공합니다. JLCPCB 전용 형식의 파일도 있습니다. 거버 파일, LCSC 부품 번호 기준 BOM, 그리고 각 부품을 JLCPCB가 그리는 방향대로 회전시킨 CPL입니다. 룰과 넷 클래스를 그대로 옮긴 KiCad 9 프로젝트와 Altium Designer 프로젝트(베타)는 각각 부품 3D 모델을 포함하며, tscircuit용 Circuit JSON, 기구 CAD용 STEP 어셈블리로 보드 전체를 내보낼 수도 있습니다. 내보내기 대화 상자는 각 파일에 무엇이 들어 있는지, 제작 전에 보드에 무엇이 더 필요한지 알려 줍니다.
      <br><br>
      <b>KiCad, Altium, EAGLE 가져오기.</b> 가져오기(Import) 메뉴 하나로 KiCad 프로젝트·보드·회로도(KiCad 6 이상, KiCad 4·5는 회로도만), Altium Designer 프로젝트·보드·회로도, EAGLE 보드와 회로도를 시트, 버스, 존, 넷 클래스, 룰과 함께 가져옵니다. 에디터가 아직 담지 못하는 항목은 보고서에 명시되며, 말없이 누락되는 일은 없습니다.
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/dashboard.jpg" alt="프로젝트 대시보드: Import, Import KiCad, New project 버튼과 빈 프로젝트, 그리고 미리보기로 그려진 예제 보드 다섯 개(ESP32 robot controller, Node-328 LED bar, 555 LED blinker, 3.3 V supply, ATmega328P minimal)" width="100%">
      <br>
      <sub>바로 시작할 수 있는 배선 완료 예제 다섯 개. 각각 내 사본으로 열립니다.</sub>
      <h3>내 컴퓨터 안의 내 프로젝트</h3>
      프로젝트는 작업하는 동안 저장되며, 하나하나가 브라우저 앱을 포함해 어디서든 열 수 있는 버전이 매겨진 단일 파일입니다. 이전 버전의 파일은 열 때 마이그레이션되고, 더 새로운 버전의 파일은 손상시키는 대신 열기를 거부합니다.
      <br><br>
      한 프로젝트를 두 창에서 열면 서로의 편집, 커서, 선택을 볼 수 있고, 실행 취소는 내 편집만 되돌립니다. 브라우저 앱이 사람들 사이에서 제공하는 것과 같은 실시간 공동 편집입니다.
      <br><br>
      패널은 VS Code처럼 오른쪽에 탭으로 도킹됩니다. Inspect, Parts, Rule checks를 나란히 또는 위아래로 쌓아 배치할 수 있습니다. 라이트·다크 테마, 첫 사용 팁, 모든 도구의 단축키(<code>?</code>로 목록 표시), 모든 변경에 대한 실행 취소를 지원합니다.
    </td>
  </tr>
</table>

<br>

## 전체 기능 목록

<table>
  <tr>
    <td width="33%" valign="top">
      <h4>🧰 부품</h4>
      기본 부품 내장: 저항, 커패시터(세라믹, 전해, 탄탈), 인덕터, 가변 저항, 크리스털, 다이오드, LED, BJT와 MOSFET, 전원·GND 심볼, 배터리 및 코인 셀 홀더, 스위치, 릴레이, 부저.
      <br><br>
      그 밖의 모든 부품은 프로젝트에 속합니다. KiCad 심볼·풋프린트·3D 모델에서 가져오거나, 부품 에디터에서 직접 그립니다. 검색은 값과 패키지를 이해합니다. <code>10k 0603</code>을 입력하면 10k 0603 저항이 배치됩니다.
    </td>
    <td width="33%" valign="top">
      <h4>✏️ 회로도</h4>
      와이어 · 넷 레이블 · 글로벌 레이블과 포트 · 전원·GND 심볼 · 접합점 · 미연결(no-connect) 플래그 · 블록 · 계층 시트(심볼은 Altium 방식으로 표시) · 테두리, 구역 표시, 자동으로 채워지는 표제란을 갖춘 페이지 · 버스 · 배리언트 · 제목과 메모용 텍스트, 선, 화살표, 다각형, 사각형 · 복사, 붙여넣기, 복제 · Tidy · Clean up · 넷을 유지한 채 회전, 반전, 드래그.
      <h4>🟥 PCB</h4>
      자동 배치 · 재배치(re-pack) · 전 레이어 자동 배선 · BGA 팬아웃 · 인터랙티브 배선 · 트레이스 형상 수정 · 아크 · 비아 · 최대 32층 동박 · 넷 클래스 · 넷별 트레이스 폭 · 카퍼 푸어와 존 · 킵아웃 · 서멀 릴리프 · 스티칭 비아 · 부품·동박 잠금 · 자유로운 보드 외곽선, 컷아웃, 마운팅 홀 · 치수 · 참조 이미지 · 다른 레이어 표시·흐리게·숨김 · 겹친 곳의 선택 목록 · 부품 번호 이동·숨김·초기화 · 적층 구조, 동박 두께, 표면 처리, 솔더 마스크·실크스크린 색상 · JLCPCB, PCBWay, OSH Park 프로필 · mm 또는 mil 단위 디자인 룰 · 레이어를 펼쳐 보는 3D 분해도.
    </td>
    <td width="33%" valign="top">
      <h4>📤 내보내기</h4>
      거버 RS-274X · Excellon 드릴 · BOM CSV · 픽앤플레이스 CSV · 제조 노트 · JLCPCB용 BOM 및 CPL · 3D 모델 포함 KiCad 9 프로젝트 · 3D 모델 포함 Altium Designer 프로젝트(베타) · Circuit JSON · STEP AP214 어셈블리 · 3D 보기 PNG · 프로젝트 파일.
      <h4>⌨️ 단축키</h4>
      회로도: <code>W</code> 와이어 · <code>L</code> 레이블 · <code>B</code> 블록 · <code>R</code> 회전 · <code>T</code> 정리(Tidy) · <code>⌘G</code> 그룹.<br>
      PCB: <code>W</code> 배선 · <code>V</code> 비아 · <code>L</code> 레이어 · <code>F</code> 반대면으로 뒤집기 · <code>⇧S</code> 다른 레이어.<br>
      공통: <code>⌘Z</code> 실행 취소 · <code>⌘B</code> 시트 · <code>?</code> 전체 단축키.
    </td>
  </tr>
</table>

<br>

## 내부 구조

- **진짜 에디터를 감싼 데스크톱 앱.** [`desktop/`](desktop)은 Electron 앱입니다.
  메인 프로세스가 프로젝트 폴더를 맡고 내 에이전트를 실행하며, 페이지는 [`src/`](src)의
  에디터로, Node 접근 권한 없이 샌드박스 안에서 실행됩니다. 같은 `src/`가
  trycherryblossom.com의 브라우저 앱을 구동합니다.
- **쓰는 쪽은 하나, 창은 여러 개.** 프로젝트 폴더에 쓰는 것은 메인 프로세스뿐입니다.
  에디터 창과 내 에이전트의 도구 호출은 편집으로 바뀐 내용을 메인 프로세스에 보내고,
  열려 있는 모든 창이 이를 따라갑니다. 브라우저 앱의 탭이 공동 작업자의 편집을
  따라가는 것과 같습니다.
- **도구 호출은 에디터 자체 코드로 실행됩니다.** 내 에이전트의 호출은 요청한 에디터
  창에서 Sakura 자신의 실행기(executor)로 실행되므로, `look`은 실제 이미지를 그리고
  라우터는 자기 워커에서 실행됩니다. 브라우저의 Sakura와 똑같습니다.
- **자체 문서 모델.** 순수 함수로 편집하는, 타입이 정해진 ECAD 프로젝트입니다. 그린
  것과 화면에 보이는 것 사이에 컴파일 단계가 없습니다. 연결성, 검사, 내보내기 모두
  같은 모델을 읽습니다.
- **넷은 신성불가침입니다.** 모든 이동, 회전, 붙여넣기, 드래그, Tidy는 넷리스트와
  대조해 검사됩니다. 두 넷을 단락시키거나 핀 연결을 끊는 편집은 이유를 한 문장으로
  밝히며 거부되고, 아무것도 바뀌지 않습니다.
- **필요한 곳에서 빠릅니다.** 공간 인덱스, 메모이즈된 분석, 워커에서 실행되는
  오토라우터·Tidy·STEP 읽기, 그리고 요청할 때만 불러오는 3D 보기와 KiCad·Altium·EAGLE
  변환기.
- **제대로 된 파일 형식.** 버전이 매겨지고, 읽을 때 마이그레이션되며, 모르는 필드도
  받아들여 저장한 뒤에도 그대로 보존합니다.
- **편집은 변경 사항으로 전달됩니다.** 모든 편집은 프로젝트 항목에 대한 변경 목록
  (`host/project-changes.ts`)으로 기록되고 열려 있는 모든 사본에 같은 방식으로
  적용되므로, 두 창이, 또는 브라우저 앱에서는 두 사람이 서로의 작업을 덮어쓰지 않고
  한 프로젝트를 편집할 수 있습니다.
- **철저한 테스트.** 5,000개가 넘는 단위 테스트가 있습니다. 무작위 시트에 무작위
  편집을 퍼붓는 퍼저, Circuit JSON과 KiCad를 거치는 왕복 변환, 내보낸 STEP과 KiCad
  파일을 다시 읽어 검사하는 테스트, Altium·EAGLE 설계를 가져와 비교하는 테스트, 그리고
  사본 위치를 지정하면 오픈소스 KiCad 보드 약 1,500개를 가져오는 코퍼스 테스트
  (`npm run test:corpus`)가 포함됩니다. 여기에 앱을 실행해 창 안의 에디터를 조작하고
  MCP 서버를 호출하는 Electron 테스트 스위트도 있습니다.

## 소스에서 빌드하기

**Node 24**가 필요합니다([`.nvmrc`](.nvmrc) 참고).

```bash
git clone https://github.com/cherryblossomhq/pcb-editor
cd pcb-editor
npm install && npm --prefix desktop install
npm run desktop        # 앱을 빌드하고 열기
npm run desktop:dev    # 개발 빌드 (에디터의 테스트용 훅 포함)
npm run desktop:dist   # 이 OS용 설치 파일을 desktop/release/에 생성
```

환경 변수도, API 키도, 따로 준비할 서비스도 필요 없습니다.
앱 자체의 가이드는 [`desktop/README.md`](desktop/README.md)에 있습니다.

```bash
npm run check                       # 에디터의 타입 검사와 단위 테스트
npm --prefix desktop run check      # 데스크톱 앱의 타입 검사, 테스트, 빌드
npm --prefix desktop run test:e2e   # 앱을 실행해 에디터와 MCP 서버를 조작
```

처음 기여하는 분과 AI 에이전트는 [`AGENTS.md`](AGENTS.md)부터 읽어 주세요. 아키텍처,
데스크톱 앱, 파일 형식, 주의해야 할 함정을 다룹니다.

> [!IMPORTANT]
> **베타입니다.** 회로도와 PCB 에디터는 처음부터 끝까지 동작하고 예제는 거버
> 파일까지 완성되지만, 다듬어지지 않은 부분과 호환성을 깨는 변경이 있을 수 있습니다.
> 오토라우터가 밀집한 보드의 마지막 몇 개 연결을 사용자에게 남길 수 있고, 시뮬레이션은
> 아직 없습니다. 이슈를 등록할 때는 재현 절차, 사용 중인 OS, 그리고 공유할 수 있다면
> 프로젝트 파일을 함께 올려 주세요.

## 기여하기

**지금은 풀 리퀘스트를 받지 않습니다.** 프로젝트가 아직 초기라 아키텍처가 계속 바뀌고
있어서, 공들여 만든 PR이 리뷰되지 못한 채 남아 있거나, 저희가 이미 다시 작성하고 있는
부분과 충돌해 닫힐 수 있습니다. 소중한 저녁 시간을 낭비하시게 하느니 미리 말씀드리는
편이 낫다고 생각합니다.

버그 리포트는 정말 큰 도움이 됩니다. [이슈를 등록해 주세요](https://github.com/cherryblossomhq/pcb-editor/issues).
보안 문제를 발견하셨나요? 공개적으로 등록하지 마시고 메인테이너에게 직접 연락해 주세요.

---

## 라이선스 및 크레딧

[AGPL-3.0-or-later](LICENSE). 상업적으로 사용하고, 수정하고, 재배포하고, 이를 바탕으로
사업을 해도 됩니다. 의무는 단 하나입니다. 수정한 버전을 배포하거나, 다른 사람이 쓰는
네트워크 서비스로 운영한다면, 그 사용자들에게 같은 라이선스로 해당 버전의 전체 소스
코드를 제공해야 합니다.

이 에디터로 보드를 설계하는 것(판매하는 보드 포함)에는 아무런 의무도 따르지 않습니다.
이 라이선스는 에디터의 소스 코드에 적용될 뿐, 여러분의 회로에는 적용되지 않습니다.

서드파티 구성 요소는 각자의 라이선스를 따릅니다.
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)를 참고하세요. "Cherry Blossom"이라는
이름과 벚꽃 로고는 상표이며 라이선스 대상이 아닙니다. 포크할 때는 이름과 브랜드를
바꿔 주세요.

<sub>KiCad, Altium, EAGLE, JLCPCB, PCBWay, OSH Park, Claude, ChatGPT, Codex, Cursor 및 기타 제품명은 각 소유자의 상표입니다. Cherry Blossom은 독립 프로젝트로, 이들과 제휴 관계가 없으며 보증을 받지도 않았습니다. 이 이름들은 호환되는 작업 흐름, 도구, 파일 형식을 설명하기 위해서만 사용됩니다.</sub>

<p align="center">
  <a href="https://www.trycherryblossom.com"><img src="public/logo.svg" width="28" alt="Cherry Blossom"></a><br>
  <sub>하드웨어 커뮤니티를 위해 🌸을 담아 만들었습니다.</sub>
</p>

## 스타 히스토리

[![스타 히스토리 차트](https://api.star-history.com/svg?repos=cherryblossomhq/pcb-editor&type=Date)](https://www.star-history.com/#cherryblossomhq/pcb-editor&Date)
