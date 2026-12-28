# 会话轮次护栏

上游模型服务对单个会话有轮数上限（100 轮是常见值），撞上会返回 `400 session_turn_limit_exceeded`，正在跑的任务当场断掉。本插件把**预防**和**恢复**做进同一个 bundle。

## 两道关卡

### 第一关 · 预防（撞墙之前）

- `llm/stream` 每发生一次真实模型调用就 +1（含工具循环与重试），这是"轮数"最准的本地口径。带 `purpose` 的请求（压缩摘要、会话标题、时间线报告等）不属于本对话的轮次序列，不计入统计
- **软阈值**（默认 60）：日志提醒，提示收尾或执行 `/compact`
- **硬阈值**（默认 80）：提前调用 `compaction.compactIfNeeded` 压缩
  - 正在跑的模型调用不会等它：决定在 `llm/stream` waterfall 做出
  - 压缩本身在下一个 `agent/pre-step` 边界执行，agent loop 会等待它——压缩是会话日志上的一笔事务（`compaction/start` … `compaction/end`），只有这对括号在轮次内部闭合，日志才读得出来
  - 只有 `replaceGeneration` 真正推进（压缩确实生效）才把本地计数归零

### 第二关 · 恢复（撞墙之后）

`agent/request-error` 接住轮数上限错误，按阶梯处理：

1. **强制压缩**被重放的区域（`context-overflow`）→ 成功则重试同一 step
2. **轮换会话身份**：`session_id` / `x-session-id` / `x-client-request-id` 换成确定性派生值（`tlr<hash>r<n>`），让上游视为新会话 → 重试

两条路径都以 `{ kind: "retry" }` 收尾：**不产生 `turn/end`，不新建 DSH 会话，不丢 transcript**，窗口原样保留。轮换只改发出去的请求头，本地什么都不动。

恢复次数按 turn 计预算（`maxAttempts`，默认 3），在 `agent/turn-stopping` 或 `agent/status: idle` 时回满。

## 为什么两道都要

同源长会话的实测结论：**压缩不会重置上游计数**。上下文窗口被释放了，但轮数照旧往上累。所以：

- 只做预防 —— 压缩可能失败（大段工具输出会得到 `no safe compaction range`），照样撞墙
- 只做恢复 —— 每个会话都要先吃一次 400，用户看得见那条失败横幅
- **两者合用** —— 提前压缩挡掉大部分撞墙，真撞上还有确定性的身份轮换兜底

## 配置

```yaml
config:
  softLimit: 60         # 软阈值：日志提醒
  hardLimit: 80         # 硬阈值：提前压缩（留约 20 轮余量）
  autoCompact: true     # false = 只提醒，不替你压缩
  forceCompaction: true # 恢复时是否先压缩再轮换
  rotateIdentity: true  # 恢复时是否允许轮换身份头；关闭则退化为只压缩
  maxAttempts: 3        # 单个 turn 内允许的恢复次数
```

想更保守防撞墙，把 `hardLimit` 调到 70。

## 已知限制

- 轮数计数是进程内存态。DSH 重启后每个会话从 0 重数，偏差方向是"更早压缩"，无害。
- 上游窗口不可见。本地计数 59~83 时上游可能已满，所以 `hardLimit` 留了余量。
- 身份轮换假设上游按请求头判定会话。若上游按账号或 token 计上限，第 2 步无效，只剩压缩与重试。
- 全链路 fail-open：异常只记日志，绝不阻断请求。
