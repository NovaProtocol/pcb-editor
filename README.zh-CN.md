<p align="center">
  <a href="https://www.trycherryblossom.com">
    <img src="desktop/build/icon.svg" width="100" height="100" alt="Cherry Blossom 应用图标：白底上的一朵五瓣樱花">
  </a>
</p>

<h1 align="center">Cherry Blossom 桌面版</h1>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a>
</p>

<p align="center"><sub>本文译自英文 README，如有出入，以英文版为准。</sub></p>

> [!NOTE]
> **关于此分支：** 本仓库是 Cherry Blossom 的自托管 Web 分支。自托管服务器、临时智能体链接、REST API、MCP 与安全设置仅记录在英文版 [Self-hosting (web)](README.md#self-hosting-web) 和 [Temporary agent link](README.md#temporary-agent-link) 中。此分支不包含托管版 Sakura、托管 AI 登录、账户、云项目或共享、供应商 LCSC 查询；下方的桌面版与浏览器版功能说明来自上游项目，供参考。

<p align="center">
  <b>在你自己的电脑上设计 PCB——开源，为 AI 而生。</b><br>
  一款适用于 macOS、Windows 和 Linux 的原理图与 PCB 编辑器，可离线使用，项目以文件形式保存。<br>
  直接在应用中运行 Claude Code、Codex、Gemini CLI、OpenCode、Qwen Code 或 Goose，它就会选用器件、画好原理图、<br>
  完成 PCB 布局和布线，并自己检查一遍，一切都实时呈现。<br>
  支持导入 KiCad、Altium 和 EAGLE 设计，导出 Gerber、KiCad、Altium 和 STEP。
</p>

<p align="center">
  <img alt="你自己的 AI 智能体，就在应用中" src="https://img.shields.io/badge/AI-your%20own%20agent-8b5cf6?style=flat-square">
  <img alt="许可证：AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-e0335e?style=flat-square">
  <img alt="TypeScript 严格模式" src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Electron" src="https://img.shields.io/badge/Electron-45-47848f?style=flat-square&logo=electron&logoColor=white">
  <img alt="5000+ 项测试" src="https://img.shields.io/badge/tests-5%2C000%2B-2f8a57?style=flat-square">
  <img alt="状态：测试版" src="https://img.shields.io/badge/status-beta-d69e2e?style=flat-square">
</p>

<h3 align="center">
  下载：
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg">macOS（Apple 芯片）</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg">macOS（Intel）</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-x64.exe">Windows</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-linux-x86_64.AppImage">Linux</a>
</h3>

<p align="center">
  不想安装任何东西？<a href="https://www.trycherryblossom.com/app"><b>在浏览器中打开 Cherry Blossom</b></a>，内置我们的智能体 <b>Sakura</b>。
</p>

<br>

<p align="center">
  <img src="documentation/images/desktop-claude-code.png" alt="macOS 上的 Cherry Blossom 桌面版，Claude Code 正在 AI 面板中工作：它被要求修复 ESP32 机器人控制器上的一条去耦警告，已把 C4 放到电机驱动芯片旁边，一次会短接两个网络的移动被拒绝，布通了 2 条连接并运行了检查，检查通过" width="100%">
  <br>
  <sub>Claude Code 在 AI 面板中修复 ESP32 机器人控制器的去耦问题：它移动 C4，一次会短接两个网络的移动被拒绝，随后重新布线并运行检查。</sub>
</p>

> [!NOTE]
> **一个编辑器，两种运行方式。** 本仓库是 Cherry Blossom 桌面版：完整的编辑器，可离线使用，项目以文件形式保存在你的电脑上，并内置了你已经在用的 AI 智能体。同一个编辑器也在浏览器中运行着 [trycherryblossom.com](https://www.trycherryblossom.com)，并在那里加入了 **Sakura**（编辑器内置的 AI 智能体）、可共享和多人协同编辑的云端项目、版本历史和供应商器件数据。同一个项目文件在两边都能打开。[比较两者](#桌面版还是浏览器版)。

<p align="center">
  <a href="#下载">下载</a> ·
  <a href="#用你自己的-ai-设计">用你自己的 AI</a> ·
  <a href="#浏览器版-cherry-blossom内置-sakura">浏览器版与 Sakura</a> ·
  <a href="#功能特性">功能特性</a> ·
  <a href="#功能一览">功能一览</a> ·
  <a href="#技术细节">技术细节</a> ·
  <a href="#从源码构建">从源码构建</a> ·
  <a href="#许可证与致谢">许可证</a>
</p>

<br>

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🤖 为 AI 而生</h3>
      Claude Code、Codex、Gemini CLI、OpenCode、Qwen Code 或 Goose 在应用的 AI 面板中运行，用的是你自己的套餐：无需账户，无需 API 密钥。它会选用器件、连好原理图、完成 PCB 布局布线并运行检查；工具本身会拒绝任何短接网络的操作。
    </td>
    <td width="33%" valign="top">
      <h3>⚡ 布线与检查</h3>
      懂得稳压器功率级的自动布局；支持网络类、按网络设置线宽和细间距器件扇出的自动布线器；带花焊盘连接的铺铜；下单前还有设计规则检查和电气规则检查。
    </td>
    <td width="33%" valign="top">
      <h3>📦 导入任意设计，导出生产文件</h3>
      可导入 KiCad、Altium Designer 或 EAGLE 设计。可将 Gerber、钻孔文件、BOM 和贴片坐标文件打包成一个 zip 导出，也可导出 JLCPCB 专用格式的文件，或导出给其他工具使用：KiCad、Altium、Circuit JSON 和 STEP。
    </td>
  </tr>
</table>

<br>

## 下载

| | 下载 | |
|---|---|---|
| **macOS** | [Apple 芯片](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg) · [Intel](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg) | `.dmg`：把 Cherry Blossom 拖进“应用程序”文件夹 |
| **Windows** | [x64](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-x64.exe) · [Arm](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-arm64.exe) | Windows 10 和 11 |
| **Linux** | [AppImage（x64）](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-linux-x86_64.AppImage) | 先 `chmod +x`，再运行 |

所有版本都在 [Releases 页面](https://github.com/cherryblossomhq/pcb-editor/releases)上。

> [!NOTE]
> **macOS 应用已签名并通过 Apple 公证。** Windows 安装包暂未使用开发者证书签名：在 SmartScreen 提示中选择「更多信息 > 仍要运行」。

**项目存放在哪里。** 每个项目都是 `~/Documents/Cherry Blossom` 中的一个 `.json` 文件，格式与编辑器中下载的“Project file”相同。File > Change Projects Folder… 可以把项目文件夹改到任意位置，File > Open Project File… 可以打开其他位置的项目文件；应用还会跟踪其他程序对该文件夹所做的修改，因此它可以放在 Dropbox、iCloud Drive 或 git 仓库中。

## 用你自己的 AI 设计

AI 面板（`⌃L`）运行你已经在用的编程智能体，用的是你自己的套餐：在“发送”（Send）旁边的菜单中选中它，然后提问即可。无需连接、登录或配置任何东西，也无需创建 API 密钥。应用会自动找到你电脑上已安装的智能体：

| 智能体 | 需要 | 选择器中的模型 |
|---|---|---|
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code/setup) | `claude`，已用你的 Claude 套餐或 API 密钥登录 | 你账户可用的模型，以及各自的推理强度（effort）和快速模式 |
| [Codex](https://developers.openai.com/codex/cli) | `codex`，已用 ChatGPT 或 API 密钥登录 | 你账户可用的模型，以及各自的推理强度（effort）和快速模式 |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `gemini`，已登录 | 它提供的模型，在它回复过一条消息之后列出 |
| [OpenCode](https://opencode.ai) | `opencode`，已登录 | 你配置过的每个提供商的全部模型 |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | `qwen`，已登录 | 它提供的模型，在它回复过一条消息之后列出 |
| [Goose](https://block.github.io/goose/) | `goose`，已配置好提供商 | 它提供的模型，在它回复过一条消息之后列出 |

未安装或未登录的智能体会说明如何解决，并附上可直接复制的命令；准备就绪后，菜单中的 **Look again** 就能找到它。

它可以在打开的项目上使用 Sakura 的工具，也就是浏览器版内置的 AI 智能体做设计时所用的同一套工具，并拿到 Sakura 的设计指南，同时保留它自己的环境：你的 MCP 服务器、技能、插件和工具都会一起带上。每个对话都有自己的文件夹，位于 `~/.cherryblossom/chats` 中，以日期和第一条消息命名（例如 `2026-12-16-a-blinky-board-1f3a9c2e`）。删除对话时会询问是否把文件夹也移到废纸篓，删除项目时也会对其所有对话的文件夹这样询问（空文件夹会直接删除）。与智能体的对话，无论在哪个项目上，都保存在本机：重新打开应用时仍保持原样，打开一个对话会用它原来的智能体继续。在对话中途换一个智能体时，新的智能体会得知之前说过的内容。与 Sakura 的对话保存在你的 Cherry Blossom 账户中，跟项目在一起：第一次就本机上的项目询问 Sakura 时，该项目会连同其对话移到你的账户（文件移到废纸篓），Sakura 在那里回答。留在本机的项目，是给你自己的智能体用的。模型选择器旁的按钮可为每个智能体设定放手的程度：**Full access**（默认）什么都不问；**Ask first** 在修改文件或运行命令前先在面板里问你（它自己的设置已允许的除外），可选 **Allow**、**Always allow** 或 **Deny**。它工作时，修改会实时显示在画布上，每处修改都只占一步撤销。

打开一个项目，然后这样提问：

> 设计一个 USB-C 供电的 LED 驱动电路，完成 PCB 布局和布线，再检查一遍。

> 修复这些警告，然后导出 Gerber 文件。

### AI 能做什么

- **从一句话开始。** 创建项目（空白项目或现有项目的副本），按参数值、封装或料号查找器件，并创建库里没有的器件（`create_project`、`search_parts`、`create_part`）。
- **绘制原理图。** 放置器件、连接引脚并为网络命名，把电路编组为模块，再把图纸整理成工程师一看就懂的样子，支持层次原理图（`add_component`、`connect`、`group_parts`、`tidy_schematic`）。
- **完成 PCB 布局和布线。** 设置板框和叠层，按功能摆放器件（每个去耦电容都放在它所服务的引脚旁），按电流确定线宽，自动布线，铺地，并在关键位置手动画线（`set_board`、`layout_pcb`、`set_net_width`、`route_pcb`、`set_pour`、`draw_trace`）。
- **自己检查自己的成果。** 运行设计规则检查和电气规则检查，并用 `look` 查看原理图、PCB 或 3D 视图：一张图片，外加背后的数据（重叠、穿过符号的导线、未连接的引脚、超出板外的器件、未布通的连接），从而在汇报前把看到的问题修好。
- **把文件交到你手上。** 生产文件、BOM 和贴片坐标文件、KiCad 或 Altium 工程、STEP 模型、Circuit JSON 或项目文件，直接写入你的“下载”（Downloads）文件夹（`export_files`）。

浏览器版还提供需要依托 Cherry Blossom 服务的工具：用供应商数据创建的器件、替 AI 阅读的数据手册（`find_part`、`read_datasheet`），以及版本历史（`save_version`、`restore_version`）。在桌面版中，库里没有的芯片由你的智能体自行绘制，并标记为未验证；大改之前，它会先复制一份项目。

### 为什么板子能做对

- **网络连接不容破坏。** 每次工具调用都会与网表比对。如果某次编辑会把两个没人要求相连的网络连到一起，或让某个引脚悬空，就会被拒绝，并指明涉及的引脚和网络，且不做任何改动（[`src/model/merges.ts`](src/model/merges.ts)）。
- **用真实器件，而不是凭记忆。** 凭记忆创建的器件会被标记为未验证，检查结果中也会注明。
- **它看得见自己做了什么。** `look` 会按你看到的样子绘制原理图或 PCB，检查结果则精确指出每个问题所在的器件、引脚和位置。
- **所有 AI 共用一份设计指南。** Sakura 的提示词（[`src/ai/designGuide.ts`](src/ai/designGuide.ts)）也会交给你的智能体：如何给电路分组、如何给芯片加去耦、如何把模块连得清晰易读、如何布线。因此你自己的智能体和 Sakura 遵循同样的设计规则。
- **AI 的编辑就是你的编辑。** 与你的手动编辑使用同一个文档模型、遵守同样的规则。你的智能体的修改会像协作者的编辑一样实时呈现，它做出来的东西，从来不是只能全盘接受或整个丢弃的黑盒。

## 浏览器版 Cherry Blossom，内置 Sakura

同一个编辑器也运行在 **[trycherryblossom.com](https://www.trycherryblossom.com/app)** 上，无需安装任何东西。在浏览器中，它拥有桌面应用单靠自己无法具备的功能：

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🌸 Sakura：编辑器内置的 AI 智能体</h3>
      打开项目直接提问即可。Sakura 会上网搜索、阅读数据手册，用供应商数据创建库里没有的器件，连线并整理原理图，完成布局布线，运行检查，并在汇报之前亲自检查自己的成果。
      <br><br>
      可以附上草图、数据手册 PDF 或 BOM，并选择 Claude 或 GPT，也可以交给 Auto 自动选择。
      <br><br>
      它做的每处修改都能像你自己的修改一样撤销，聊天记录随项目保存。<b>Pro</b> 及以上套餐提供。
    </td>
    <td width="50%" valign="top">
      <h3>☁️ 云端项目，多人协同编辑</h3>
      项目保存在你的账户中，在任何电脑上都能打开。可以通过邮件邀请他人以编辑者或查看者身份共享项目，也可以向所有持有链接的人开放；所有打开该项目的人都能实时看到彼此的光标、选中对象和编辑。
      <br><br>
      可以为版本命名，并随时回到其中任意一个。芯片用供应商数据创建，其引脚和封装焊盘会与这些数据逐一核对；3D 视图还会显示供应商提供的模型。完成的板子可以直接发送到 PCBWay 或 OSH Park，在对方网站下单。
      <br><br>
      完整的编辑器<b>免费</b>使用，项目保存在你的账户中；Sakura 从 Pro 套餐起提供。
    </td>
  </tr>
</table>

<p align="center">
  <a href="https://www.trycherryblossom.com/app"><b>打开应用 →</b></a> ·
  <a href="https://www.trycherryblossom.com/pricing"><b>套餐 →</b></a>
</p>

### 桌面版还是浏览器版？

| | 桌面应用（本仓库） | 在浏览器中 |
|---|---|---|
| **安装** | macOS、Windows、Linux | 无需安装：任意新版浏览器均可 |
| **价格** | 免费开源 | 编辑器免费；Sakura 从 Pro 起 |
| **离线可用** | ✅ | — |
| **你的项目** | 你电脑上某个文件夹中的文件 | 保存在你的账户中，任何电脑都能打开 |
| **在应用中运行你自己的 AI 智能体** | ✅ Claude Code、Codex、Gemini CLI、OpenCode、Qwen Code、Goose | — |
| **Sakura：编辑器内置的 AI 智能体** | — | ✅ Pro |
| **多人协作** | 你电脑上的多个窗口彼此同步 | ✅ 通过邮件或链接共享，实时协作 |
| **版本历史** | — | ✅ |
| **供应商器件数据和数据手册** | — | ✅ |
| **KiCad 的 3D 模型库** | ✅ 首次下载后保存，可离线使用 | ✅ |

项目以文件的形式在两者之间迁移：从一边下载，再导入另一边即可。

## 功能特性

以下截图均为本仓库中的编辑器运行自带示例的实际效果。

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/schematic.jpg" alt="ESP32 机器人控制器的原理图，在米色图纸上分为 POWER、MCU、MOTOR DRIVER、LINE SENSORS、ENCODERS、OLED、BUTTONS 和 RECEIVER 几个模块，元件库和属性检查器（Inspector）处于打开状态" width="100%">
      <br>
      <sub>分好模块的原理图，经典的米色 EDA 图纸。</sub>
      <h3>原理图就该有原理图的样子</h3>
      正交导线、在相邻引脚上整齐并排的网络标签、连接点，移动器件时导线像橡皮筋一样跟着走。把器件编组为命名模块（<code>⌘G</code>），模块边框会随之移动。
      <br><br>
      <b>Tidy</b>（<code>T</code>）按信号流向重新排布整张图纸：电源输入、稳压、主控，再到与主控通信的外设。<b>Clean up</b> 会先根据连线关系把零散器件归入模块。两者都只占一步撤销，并且都会逐个引脚与网表核对。
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/pcb.jpg" alt="Node-328 LED 灯条的 PCB：ATmega328P、74HC595、LM7805 和一排 LED，顶层铜（红）和底层铜（蓝）已布线，带地铺铜和缝合过孔" width="100%">
      <br>
      <sub>双层板，已布线并铺铜，位号都避开了焊盘。</sub>
      <h3>繁琐的布局工作交给它</h3>
      自动布局会把每个去耦电容放在它所服务的引脚旁，把稳压器的电容、电感和反馈分压电阻放在对应引脚处。自动布线器在所有铜层上运行 A* 算法，支持过孔、按网络区分的间距、KiCad 的孔间距规则和按网络设置的线宽；能对 BGA 扇出，保持电源平面完整，对挡住未布通连接的走线拆线重布，并保留你手动布好的铜。它在 worker 线程中运行，边布边统计剩余连接数，即使是高密度板，编辑器也不会卡死。
      <br><br>
      交互式布线支持 45° 转角、圆弧和过孔，拖动线段和拐角即可调整走线；最多 32 层铜，支持盲孔和埋孔、底面器件、任意板框形状、安装孔、使用 KiCad 自带字体的文字、尺寸标注，以及带热焊盘辐条和缝合过孔的铺铜和覆铜区。
      <br><br>
      当前工作层显示在最前，其他层可以淡化、变暗或隐藏（<code>⇧S</code>），铺铜可以显示为填充、轮廓或关闭。在走线、焊盘和丝印重叠处双击，就能像 Altium 那样从列表中选中你想要的对象。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/3d.jpg" alt="桌面版中 Node-328 LED 灯条的 3D 视图：绿色电路板上的 ATmega328P、74HC595、LM7805、晶振、LED、电阻和电容都用 KiCad 的 3D 模型绘制，下方是带毫米刻度的深色网格" width="100%">
      <br>
      <sub>元件用 KiCad 自己的 3D 模型绘制；右下角的提示列出了 KiCad 没有模型的两个元件。</sub>
      <h3>投产之前，先看成品</h3>
      以 3D 方式显示电路板：光亮的阻焊层、金属化孔、盖油或开窗的过孔，表面处理、阻焊颜色和丝印颜色都可自选。元件只用真实模型绘制，绝不凭空捏造外形。
      <br><br>
      可以把各层分离展开查看叠层，单独显示某一层，或追踪一个网络穿过的每一层。
      <br><br>
      元件使用 KiCad 自己的 3D 模型绘制：首次从 KiCad 的模型库下载，之后保存在本地，可离线使用。其他元件可以拖入模型（STEP、OBJ、WRL、STL 或 GLB）。STEP 文件由 OpenCascade 在 worker 线程中解析，数据不会离开你的电脑。浏览器版还能显示供应商提供的模型。
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/checks.jpg" alt="ESP32 机器人控制器的 PCB，检查面板（Checks）已打开，显示一条警告：C4 距 U2 第 24 脚（VM1）7.1 mm，建议小于 3 mm" width="100%">
      <br>
      <sub>去耦电容离它所服务的引脚太远：被检查出来并直接定位。</sub>
      <h3>懂电子的检查</h3>
      设计规则检查（DRC）涵盖线宽、间距、钻孔、焊环、孔到孔间距、铜到板边距离、盘中孔以及丝印压焊盘。选择 JLCPCB、PCBWay 或 OSH Park，一键即可把该板厂的叠层和工艺极限写入板子和规则，让检查按这家板厂的实际工艺能力来要求你的板子。
      <br><br>
      还有电气规则检查（ERC）：LED 没有串联限流电阻、两脚器件自身短路、某个网络标签没有其他引脚与之相连。点击一条结果即可选中出问题的对象，误报也可以永久忽略。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/export.jpg" alt="在 ESP32 机器人控制器上打开的导出对话框（Export）：格式分为 Manufacturing、Other tools、Mechanical 和 Project 几组，选中了 Fabrication files，列出其 zip 包含的内容，并提示检查已通过：无 DRC 错误，无未布通连接" width="100%">
      <br>
      <sub>板厂、贴片厂或其他工具需要的一切，以及板子还缺什么，下载前一目了然。</sub>
      <h3>导出到哪里都行</h3>
      包含铺铜、阻焊层和锡膏层的 RS-274X Gerber 文件，含槽孔的 Excellon 钻孔文件，BOM、贴片坐标文件和生产说明，统一打包为 zip。JLCPCB 专用格式的文件：Gerber、按 LCSC 料号整理的 BOM，以及每个元件都按 JLCPCB 封装方向旋转好的 CPL 坐标文件。保留规则和网络类的 KiCad 9 工程、Altium Designer 工程（beta），两者都附带元件的 3D 模型；面向 tscircuit 的 Circuit JSON；以及供机械 CAD 使用的整板 STEP 装配体。导出对话框会说明每个文件包含什么、板子投产前还缺什么。
      <br><br>
      <b>导入 KiCad、Altium 和 EAGLE。</b>一个导入（Import）菜单即可打开 KiCad 工程、PCB 或原理图（KiCad 6 及以上版本，以及 KiCad 4 和 5 的原理图）、Altium Designer 工程、PCB 或原理图，或者 EAGLE 的 PCB 和原理图，连同其中的图纸、总线、覆铜区、网络类和规则一并导入。编辑器暂时还无法承载的内容会在报告中逐项列出，绝不会悄悄丢弃。
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/dashboard.jpg" alt="项目面板：Import、Import KiCad 和 New project 按钮，一个空白项目和五个以预览图显示的示例板：ESP32 robot controller、Node-328 LED bar、555 LED blinker、3.3 V supply 和 ATmega328P minimal" width="100%">
      <br>
      <sub>五个已布线的示例可作为起点，每次打开的都是你自己的副本。</sub>
      <h3>你的项目，就在你的电脑上</h3>
      项目在你编辑时自动保存，每个项目都是一个带版本号的单一文件，可以在任何地方打开，浏览器版也不例外。旧版文件打开时会自动迁移；来自更新版本的文件会被拒绝打开，而不会被损坏。
      <br><br>
      在两个窗口中打开同一个项目，彼此都能看到对方的编辑、光标和选中对象，撤销只会撤回你自己的操作：这正是浏览器版多人实时协作所用的同一套机制。
      <br><br>
      面板像 VS Code 那样以标签页的形式停靠在右侧：属性（Inspect）、元件（Parts）和规则检查（Rule checks），可以并排或堆叠。支持浅色和深色主题，有新手提示，每个工具都有快捷键（按 <code>?</code> 查看全部），每次修改都可撤销。
    </td>
  </tr>
</table>

<br>

## 功能一览

<table>
  <tr>
    <td width="33%" valign="top">
      <h4>🧰 元件</h4>
      内置基础元件：电阻、电容（陶瓷、电解、钽）、电感、电位器、晶振、二极管、LED、三极管（BJT）和 MOSFET、电源和地端口、电池座和纽扣电池座、开关、继电器和蜂鸣器。
      <br><br>
      其他元件都作为项目自身的器件存在：从 KiCad 的符号、封装和 3D 模型导入，或在器件编辑器中自己绘制。搜索能识别参数值和封装：输入 <code>10k 0603</code> 就会放置一个 10k 0603 电阻。
    </td>
    <td width="33%" valign="top">
      <h4>✏️ 原理图</h4>
      导线 · 网络标签 · 全局标签和端口 · 电源和地端口 · 连接点 · 未连接标志 · 模块 · 层次原理图（图纸符号采用 Altium 的画法）· 带边框、分区和自动填写标题栏的图纸 · 总线 · 变体 · 用于标题和注释的文字、线条、箭头、多边形和矩形 · 复制、粘贴和创建副本 · Tidy · Clean up · 旋转、翻转和拖动时保持网络连接不变。
      <h4>🟥 PCB</h4>
      自动布局 · 重新紧凑排布 · 全层自动布线 · BGA 扇出 · 交互式布线 · 走线整形 · 圆弧 · 过孔 · 最多 32 层铜 · 网络类 · 按网络设置线宽 · 铺铜和覆铜区 · 禁布区 · 热焊盘辐条 · 缝合过孔 · 锁定元件和铜 · 任意板框、板内挖空、安装孔 · 尺寸标注 · 参考图片 · 其他层显示、变暗或隐藏 · 重叠处的选择列表 · 位号移动、隐藏或复位 · 叠层、铜厚、表面处理、阻焊和丝印颜色 · JLCPCB、PCBWay 和 OSH Park 工艺预设 · 以 mm 或 mil 为单位的设计规则 · 分层爆炸 3D 视图。
    </td>
    <td width="33%" valign="top">
      <h4>📤 导出</h4>
      Gerber RS-274X · Excellon 钻孔文件 · BOM CSV · 贴片坐标 CSV · 生产说明 · JLCPCB 格式的 BOM 和 CPL · 带 3D 模型的 KiCad 9 工程 · 带 3D 模型的 Altium Designer 工程（beta）· Circuit JSON · STEP AP214 装配体 · 从 3D 视图导出 PNG · 项目文件。
      <h4>⌨️ 快捷键</h4>
      原理图：<code>W</code> 导线 · <code>L</code> 标签 · <code>B</code> 模块 · <code>R</code> 旋转 · <code>T</code> Tidy 整理 · <code>⌘G</code> 编组。<br>
      PCB：<code>W</code> 布线 · <code>V</code> 过孔 · <code>L</code> 切换层 · <code>F</code> 翻面 · <code>⇧S</code> 其他层显示。<br>
      通用：<code>⌘Z</code> 撤销 · <code>⌘B</code> 图纸 · <code>?</code> 全部快捷键。
    </td>
  </tr>
</table>

<br>

## 技术细节

- **基于真正编辑器的桌面应用。** [`desktop/`](desktop) 是 Electron 应用：主进程负责项目文件夹并运行你的智能体，页面就是 [`src/`](src) 中的编辑器，运行在沙箱中，无法访问 Node。trycherryblossom.com 上的浏览器版运行的也是同一份 `src/`。
- **一个写入者，多个窗口。** 只有主进程会写入项目文件夹。编辑器窗口和你的智能体的工具调用都会把每次编辑的改动发给它，所有打开的窗口随之同步，就像浏览器版的标签页同步协作者的编辑一样。
- **工具调用运行在编辑器自己的代码上。** 你的智能体的调用在发出请求的那个编辑器窗口中运行，使用 Sakura 自己的执行器，因此 `look` 画出的是真实的图片，布线器也在该窗口的 worker 线程中运行，与浏览器中的 Sakura 完全一样。
- **自有的文档模型。** 强类型的 ECAD 项目，由纯函数进行编辑，从你绘制的内容到屏幕显示之间没有任何编译步骤。连接关系、检查和导出都读取同一个模型。
- **网络连接不容破坏。** 每次移动、旋转、粘贴、拖动和 Tidy 都会与网表核对；会短接两个网络或让引脚脱离网络的编辑会被拒绝，并用一句话说明原因，且不做任何改动。
- **该快的地方够快。** 空间索引、带缓存的分析；自动布线器、Tidy 和 STEP 解析都在 worker 线程中运行；3D 视图以及 KiCad、Altium 和 EAGLE 转换器只在你需要时才加载。
- **真正的文件格式。** 带版本号，读取时自动迁移，能容忍不认识的字段，而且这些字段保存后依然保留。
- **编辑以变更的形式传递。** 每次编辑都会被记录为针对项目条目的一组变更（`host/project-changes.ts`），每个打开的副本都以完全相同的方式应用，因此两个窗口（或浏览器版中的两个人）可以同时编辑一个项目，而不会互相覆盖。
- **经过严格测试。** 超过 5000 个单元测试，包括：对随机图纸施加随机编辑的模糊测试；经 Circuit JSON 和 KiCad 的往返转换测试；导出的 STEP 和 KiCad 文件回读校验；Altium 和 EAGLE 设计的导入比对；以及语料库测试——指定一份本地副本后，会导入约 1500 块开源 KiCad 板（`npm run test:corpus`）。此外还有一套 Electron 测试：启动应用，在其窗口中驱动编辑器，并调用它的 MCP 服务器。

## 从源码构建

需要 **Node 24**（见 [`.nvmrc`](.nvmrc)）。

```bash
git clone https://github.com/cherryblossomhq/pcb-editor
cd pcb-editor
npm install && npm --prefix desktop install
npm run desktop        # 构建并打开应用
npm run desktop:dev    # 开发构建（带编辑器的测试钩子）
npm run desktop:dist   # 在 desktop/release/ 中生成本系统的安装包
```

无需环境变量，无需 API 密钥，也无需部署任何服务。应用自己的说明见 [`desktop/README.md`](desktop/README.md)。

```bash
npm run check                       # 编辑器的类型检查和单元测试
npm --prefix desktop run check      # 桌面应用的类型检查、测试和构建
npm --prefix desktop run test:e2e   # 启动应用，驱动编辑器和它的 MCP 服务器
```

新贡献者和 AI 智能体：请从 [`AGENTS.md`](AGENTS.md) 开始。其中介绍了架构、桌面应用、文件格式，以及各种容易踩坑的地方。

> [!IMPORTANT]
> **测试版。** 原理图和 PCB 编辑器已经能完整走通全流程，示例也能一路做到 Gerber，但仍会有不完善之处和破坏性变更。对于高密度板，自动布线器可能会把最后几条连接留给你手动完成；目前也还不支持仿真。提交 issue 时请附上复现步骤和操作系统信息，方便的话再附上项目文件。

## 参与贡献

**我们目前暂不接受 pull request。** 项目还处于早期，架构仍在频繁变动；你花大量时间做的 PR 可能迟迟得不到审阅，或者因为与我们正在重写的部分冲突而被关闭。与其让你白白浪费一个晚上，不如我们先把话说在前面。

Bug 报告非常有用：欢迎[提交 issue](https://github.com/cherryblossomhq/pcb-editor/issues)。发现了安全问题？请不要公开提交，直接联系维护者。

---

## 许可证与致谢

[AGPL-3.0-or-later](LICENSE)。你可以商用、修改、再分发，也可以基于它创业。唯一的义务是：如果你分发修改后的版本，或将其作为网络服务供他人使用，那么这些用户有权按同一许可证获得你这个版本的完整源代码。

用本编辑器设计电路板（包括你拿去销售的板子）不附带任何义务。该许可证约束的是编辑器的源代码，而不是你的电路。

第三方组件沿用各自的许可证，详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。“Cherry Blossom” 名称和樱花标志是商标，不在授权范围内；fork 时请更换名称和品牌标识。

<sub>KiCad、Altium、EAGLE、JLCPCB、PCBWay、OSH Park、Claude、ChatGPT、Codex、Cursor 及其他产品名称均为其各自所有者的商标。Cherry Blossom 是独立项目，与上述公司没有关联，也未获得其认可；文中提及这些名称仅用于说明兼容的工作流程、工具和文件格式。</sub>

<p align="center">
  <a href="https://www.trycherryblossom.com"><img src="public/logo.svg" width="28" alt="Cherry Blossom"></a><br>
  <sub>用 🌸 为硬件社区打造。</sub>
</p>

## Star 历史

[![Star 历史图表](https://api.star-history.com/svg?repos=cherryblossomhq/pcb-editor&type=Date)](https://www.star-history.com/#cherryblossomhq/pcb-editor&Date)
