<div align="center">

<img src="icon.svg" width="96" height="96" alt="dsh-turn-guard 图标">

# dsh-turn-guard

**让 DeepSeek Harness 会话在服务商的模型轮数上限下活下来。**

统计模型调用 · 提前压缩 · 撞墙后同一会话内恢复

[![npm](https://img.shields.io/npm/v/dsh-turn-guard?color=cb3837&label=npm)](https://www.npmjs.com/package/dsh-turn-guard)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D18.20.8-brightgreen)](package.json)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-%5E0.2.2--rc.5%20%7C%7C%20%5E0.3.0--rc.1%20%7C%7C%20%5E0.4.0--rc.1-6f42c1)](package.json)

[English](README.md) · [简体中文](README.zh-CN.md)

</div>

---

## 要解决的问题

不少 OpenAI 兼容中转站会对单个会话能调用多少次模型设上限，100 轮是常见的数字。超过之后中转站会直接拒绝：

```text
400 {"type":"invalid_request_error","code":"session_turn_limit_exceeded",
     "message":"当前会话模型已回复 100 轮，达到上限。
                请输入 /compact 压缩上下文后继续，或输入 /new 新开会话"}
```

请求失败，正在跑的任务当场中断。服务商给了两个建议——压缩，或者新开会话——但都要你手动来做。

有两个细节让它比看起来更麻烦：

1. **上限算的是模型调用次数，不是你发了几句话。** 一个提示词如果连续跑 40 次工具调用，差不多就吃掉 100 轮里的 40 轮。盯着"我打了几次字"几乎什么都看不出来。
2. **压缩不会重置计数。** 压缩释放的是上下文*窗口*，服务商的轮数计数器照样往上走。一个在 80 轮压缩过的会话，仍然会撞墙，只是晚一点。

## 这个插件做什么

`dsh-turn-guard` 是一个 DSH bundle，内部分两道关卡。

### 第一关 · 预防

通过 `llm/stream` waterfall 统计每个会话的真实模型调用次数。带 `purpose` 的请求（压缩摘要、会话标题、时间线报告等）不属于本对话的轮次序列，不计入统计。

| 轮数 | 动作 |
| --- | --- |
| ≥ `softLimit`（默认 **60**） | 日志提醒：该收尾了，或执行 `/compact` |
| ≥ `hardLimit`（默认 **80**） | 通过 `compaction.compactIfNeeded` 提前压缩 |

正在跑的模型调用不会等压缩。压缩的**决定**在 `llm/stream` waterfall 做出，压缩**本身**在下一个 `agent/pre-step` 边界执行——agent loop 会等待它。这个边界很关键：压缩是会话日志上的一笔事务（`compaction/start` … `compaction/end`），只有这对括号在轮次内部闭合，日志才读得出来。脱离轮次运行的压缩可能比轮次活得更久，届时会话会因 `turn/end crosses an open compaction` 而无法加载。

本地计数**只在压缩真正落地时**才清零——以会话表面的 `replaceGeneration` 推进为证。一次找不到可压缩区间的 `compactIfNeeded` 不会骗过护栏。

### 第二关 · 恢复

万一还是撞上了，`agent/request-error` 会接住，然后走阶梯：

| 阶梯 | 动作 | 结果 |
| --- | --- | --- |
| 1 | 强制压缩被重放的区域（`context-overflow`） | `{ kind: 'retry' }` |
| 2 | 没有可压缩内容 → 轮换会话身份请求头 | `{ kind: 'retry' }` |

两条阶梯都以重试**同一个 turn 的同一个 step** 收尾。DSH 会话、transcript、窗口全部原样：不产生 `turn/end`，不新建会话，不删任何东西。轮换只改发出去的请求头：

```text
session_id: tlr3f2a9c81r1
x-session-id: tlr3f2a9c81r1
x-client-request-id: tlr3f2a9c81r1
```

`tlr<8 位十六进制>` 前缀是 DSH 会话 id 的 FNV-1a 稳定哈希；`r<n>` 后缀记录该「会话 / 服务商 / 模型」组合的轮换次数。因为是确定性派生，同一会话永远轮换到同一个身份——没有随机性，出问题好查。

恢复次数按 turn 计预算（`maxAttempts`，默认 3），turn 结束或 agent 空闲时回满。所以一个永久被封的服务商不会无限空转。

## 它到底能不能解决上限

```text
                 撞墙
                  │
        ┌─────────┴─────────┐
        │                   │
      预防                恢复
   (60 / 80 轮)        (400 之后)
        │                   │
   提前压缩              阶梯1：压缩
   少撞几次墙            阶梯2：轮换身份
        │                   │
        └─────────┬─────────┘
                  │
          同一会话、同一 turn
```

只靠压缩**不够**——服务商照样在数轮数。真正能越过上限的是阶梯 2，因为轮换后的身份对服务商来说是一个新会话。

那预防有什么用？每次 400 都要付一次往返、一个被打断的工具调用、一条刺眼的「处理失败」。提前 20 轮接住，绝大多数会话根本不会看到那条横幅。

## 安装

三种方式任选其一，最终都落到同一个 bundle 行 `include:turn-guard`。

### 1 · 从 npm 安装（推荐）

```bash
dsh plugin --profile web add dsh-turn-guard
```

把 `web` 换成你实际使用的 profile（`desktop`，或 **Plugins** 页面显示的名字）。装完重启 DSH，让新的模块世代加载。

> **认准裸包名 `dsh-turn-guard`，不要装同名改版。** 第三方改过源码的重发包拿不到本仓库的包完整性校验，也收不到应用内升级。

<details>
<summary>profile 名字该填什么？</summary>

`dsh --profile <名字> --dump-config` 会打印合成后的 profile。拿不准就看 **Plugins** 页面上插件列表上方的 profile 标签。桌面端一般是 `desktop`；只跑浏览器端的用 `web`。
</details>

### 2 · 通过 DSH 插件市场安装

插件索引就在本仓库的 `market/index.json`。在 **Discover → 设置 → 插件索引** 里添加一次，两个地址任选：

- **Git 源**
  `git+https://github.com/Qujiaqing/dsh-turn-guard.git?path=market%2Findex.json`
- **JSON 源**
  `https://cdn.jsdelivr.net/gh/Qujiaqing/dsh-turn-guard@main/market/index.json`

保存并刷新 **Discover**，搜索 **会话轮次护栏**，核对包名是 `dsh-turn-guard` 后再安装。市场会选择兼容当前宿主的最高正式版。

### 3 · 手工安装（离线 / 需审计）

适合机器不能访问 registry、或你想先看清要装的字节的场合。

1. 下载最新 `dsh-turn-guard-<版本>.tgz`——从
   [npm 包页面](https://www.npmjs.com/package/dsh-turn-guard) 或 GitHub **Release** 取。
   在 checkout 里跑 `npm pack` 产出的是同一个文件。
2. 放进该 profile 的 vendor 目录：

   ```text
   <DSH_HOME>/profiles/<profile>/vendor/dsh-turn-guard-1.2.0.tgz
   ```

3. 在同目录的 `package.json` 里加依赖：

   ```json
   "dependencies": {
     "dsh-turn-guard": "file:./vendor/dsh-turn-guard-1.2.0.tgz"
   }
   ```

4. 把 `dsh-turn-guard` 追加到同一文件的 `dsh.profile.bundles`，安装依赖，重启 DSH。

   压缩包文件名必须与包内版本号一致。

### 从本地目录（开发用）

```bash
git clone https://github.com/Qujiaqing/dsh-turn-guard.git
```

然后用 **Plugins** → **Add plugin** 选中克隆下来的目录，或者在 agent 会话里：

```text
plugin_manager { action: "install_bundle",
                 target: "/绝对路径/dsh-turn-guard" }
```

### 验证

```text
plugin_manager { action: "list_plugins" }
```

找到 `include:turn-guard`，确认 `"enabled": true` 且 `"fiberPhase": "active"`。

> **替换后必须重启。** 首次安装 bundle 会通过 HMR 激活。但**替换**一个已安装的包需要重启 DSH 才能加载新的 JavaScript 模块世代——磁盘文件换了、注册表也更新了，但运行中的进程会一直用旧代码，直到它重启。

### 兼容性

`engines.dsh` 声明本版本接受的宿主范围：

```json
"dsh": "^0.2.2-rc.5 || ^0.3.0-rc.1 || ^0.4.0-rc.1"
```

超出范围的宿主会在安装时以 `incompatible-version` 被拒。不要去申请版本豁免，等一个放宽范围的版本。

## 配置

阈值写在 bundle 的 `cordis.patch.yml`，可以在你的 profile patch 层
（`~/.dsh/profiles/<profile>/cordis.patch.yml`）里覆盖：

```yaml
- id: turn-guard
  name: dsh-turn-guard
  config:
    softLimit: 60         # 第一次警告的轮数
    hardLimit: 80         # 提前压缩的轮数
    autoCompact: true     # false = 只警告，不替你压缩
    forceCompaction: true # 恢复阶梯 1：轮换前先压缩
    rotateIdentity: true  # 恢复阶梯 2：要真正越限必须保持开启
    maxAttempts: 3        # 单个 turn 内允许的恢复次数
```

**调参建议**

- 如果 80 轮之前就撞墙，把 `hardLimit` 调低。各家服务商的计数方式不同，本地实测有在约 60 次调用时就撞上的。
- `rotateIdentity: false` 会让插件退化成「只压缩」。它仍会警告和压缩，但硬上限会以普通失败的形式暴露出来。
- `softLimit` 必须小于 `hardLimit`，否则警告区间不存在。

## 环境要求

- **DeepSeek Harness** `^0.2.2-rc.5 || ^0.3.0-rc.1 || ^0.4.0-rc.1` —— 用到 `agent/request-error`、
  `llm/stream`、`llm-pi-ai/request-headers`。该范围写在 `engines.dsh` 里，宿主不匹配时会在
  安装阶段就被拒绝，而不是装上一个根本跑不动的插件。
- **`compaction-basic` 已启用** —— 插件需要一个 `compaction` 服务。没有它，
  压缩相关的阶梯会被跳过，只剩下身份轮换。用
  `plugin_manager { action: "list_plugins" }` 检查：该行应为
  `include:compaction-basic` / `"enabled": true`。
- **Node** ≥ 18.20.8

## 设计说明

**全链路 fail-open。** 一个会打断对话的护栏比没有护栏更糟。每个监听器都包在
`try`/`catch` 里，每条路径都通过 `next()` 委托，连日志调用本身都有保护——日志坏了也不能抛。

**在 `llm/stream` 计数，不在提示词处计数。** 这个 waterfall 包住每一次真实的流式模型调用，包括重试和路由。只有在这里，「一次模型调用」才严格等于「服务商消耗的一轮」。

**靠证据重置，不靠希望。** 计数只在 `replaceGeneration` 前进时清零。一个没压缩成功的 `compactIfNeeded` 不能说服护栏它成功了。

**轮换按服务商和模型分开。** 不同服务商独立计轮数，所以 `rotationKey` 同时包含两者。为 A 服务商做的轮换，永远不会干扰 B 服务商上健康的会话。

**预算按 turn 计，不按会话计。** `maxAttempts` 在 `turn-stopping` 和 `idle` 时回满。一个会话可以跨 turn 恢复无数次，但单个 turn 不能无限重试。

## 目录结构

```text
dsh-turn-guard/
├── src/
│   ├── index.js              # apply()：把两道关卡接到 DSH 事件上
│   └── lib/
│       ├── counter.js        # 按会话计数 + 节流
│       ├── identity.js       # 轮数上限识别、哈希、轮换键
│       ├── prevention.js     # 提前压缩原语
│       └── recovery.js       # 两阶梯恢复
├── test/                     # node:test 测试，零依赖
├── docs/DETAIL.md            # DSH 里的插件详情页
├── locale/                   # 中英显示元数据
├── cordis.patch.yml          # bundle patch（默认配置）
└── package.json
```

## 开发

```bash
npm run check    # 语法检查所有源文件
npm test         # 跑单元测试（30 个，零依赖）
```

测试用 stub context 和 stub 压缩原语驱动恢复阶梯，不需要装 DSH 就能跑。

## 已知限制

- **计数在进程内。** DSH 重启后每个会话从 0 开始。这个偏差的方向是「更早压缩」，是安全的。
- **服务商的窗口不可见。** 没有任何 API 会告诉你「你用了 100 轮里的 N 轮」。阈值是校准过的估计值，请按自己的服务商调。
- **轮换假设身份走请求头。** 如果某服务商按账号或 API token 计上限，阶梯 2 无效，只剩压缩。
- **不覆盖原生工具扩展。** 只有经过 `llm-pi-ai/request-headers` 的请求才会被改写请求头；走其他扩展路径的服务商会轮换错误处理，但不会轮换请求头。
- **不写新的 session 事件。** 插件不往会话日志里追加自定义事件，所以日志对任何 DSH 版本都可读。

## 贡献

欢迎 issue 和 pull request —— 见 [CONTRIBUTING.md](CONTRIBUTING.md)。
安全问题请走 [SECURITY.md](SECURITY.md)。

## 许可

[MIT](LICENSE)
