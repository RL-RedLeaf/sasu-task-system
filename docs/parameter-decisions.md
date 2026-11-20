# SASU 任务平台 · 参数决策记录

| 项 | 内容 |
|---|---|
| 版本 | v1.1 |
| 日期 | 2026-11-10 |
| 状态 | 已与产品负责人逐项确认；标「待校方」的仍需校方书面确认 |
| 关联文档 | `docs/PRD-sasu-task-system.md` v0.5 |
| 用途 | 开发依据；与 PRD 冲突时以本文为准，PRD 随后同步修订 |

> 标记说明：
> - **已定** = 本次确认，直接作为开发依据。
> - **默认** = 未提出反对即采用，可随时改。
> - **待校方** = 不阻塞开发，上线前必须闭环。

---

## 1. 一页速查

| # | 参数 | 决策值 | 状态 |
|---|---|---|---|
| 1 | 积分兑现金汇率 | `POINT_TO_CASH_RATE = 0`（1 积分 = 0 元），管理员可配 | 已定 |
| 2 | 提现入口 | 汇率为 0 时**隐藏**；汇率 > 0 自动出现 | 已定 |
| 3 | 最低提现额度 | 50 分 | 已定 |
| 4 | 提现频率 | 每人每月 1 次 | 已定 |
| 5 | 违约金比例 | 20%，无下限、无上限 | 已定 |
| 6 | 最低赏金 | 1 分（不设最低） | 已定 |
| 7 | 单人赏金上限 | 500 分 | 已定 |
| 8 | 单任务总额上限 | 10,000 分（硬上限） | 已定 |
| 9 | 学生并发接单上限 | 5 个 | 已定 |
| 10 | 教师发布是否需要审批 | 不需要 | 已定 |
| 11 | 赏金由谁决定 | **管理员逐单定价**，教师不可设置/修改 | 已定 |
| 12 | 定价时机 | 教师发布 → `PENDING_REWARD` → 管理员定价 → 上架 | 已定 |
| 13 | 上架后改价 | 管理员可在**结算完成前**任意阶段改价 | 已定 |
| 14 | 改价生效方式 | 统一生效：已验收者补差额，已发放不追回；未验收者按新价 | 已定 |
| 15 | 年级/班级可见 | MVP 全校可见，P1 启用 `target_grades` | 已定 |
| 16 | 驳回次数上限 | 每笔接单最多 3 次 | 已定 |
| 17 | 截止后处理时限 | 14 天内必须处理完，否则走代验收/仲裁 | 已定 |
| 18 | 教师取消审批 | 不需要，必填理由 | 默认 |
| 19 | 编辑后通知接单学生 | 通知 | 默认 |
| 20 | 邮件通知 | 默认关闭；配置 SMTP 后只对教师/管理员事件发 | 默认 |
| 21 | 教师离职任务归属 | P1 管理员转移接口 | 默认 |
| 22 | 服务器/域名/证书 | 校内服务器 + 内网域名 + 校内 CA | 待校方 |
| 23 | 备份位置 | 校内 NAS + 每周离线一份 | 待校方 |
| 24 | 未成年人提现告知 | 首次弹窗勾选 + 班主任知会 + 现金签收单 | 待校方（提现启用前） |

---

## 2. 积分与现金

### 2.1 汇率

- 配置项 `POINT_TO_CASH_RATE DECIMAL(10,4)`，**默认 `0.0000`**。
- 汇率为 0 表示**提现功能未开放**：
  - 学生端不展示「提现」入口与相关卡片；
  - `POST /withdrawals` 返回 `3012 提现未开放`；
  - 已有提现记录（若曾开启）仍可查看，但不允许新建。
- 汇率 > 0 时自动启用提现入口，无需发版。
- 申请提现时对 `rate` 与 `cash_amount` 做快照；改汇率不追溯历史申请。
- 修改汇率前必须确认不存在 `PENDING/APPROVED` 的提现，否则拒绝修改（避免新旧汇率混用）。

### 2.2 提现

| 项 | 值 |
|---|---|
| 最低提现 | 50 分 |
| 频率 | 每人每月 1 次 |
| 额度归属 | 按**申请月**计（`period_key = YYYY-MM`，Asia/Shanghai） |
| 占额时点 | `PENDING` / `APPROVED` / `PAID` 均占当月额度 |
| 释放 | 驳回 / 撤回后释放；`PAID` 不释放，直到进入下一个 `period_key` |
| 跨月发放 | 不迁移额度归属，仍算申请月 |
| 单次/月度现金上限 | **待校方**（P1 提现启用前定，默认单次 500 元、每月 500 元） |

> 实现注意：不能只用 `(student_id, period_key)` 唯一键，否则驳回后无法再次申请。用应用层 `COUNT` + `active_flag` 双重约束。

### 2.3 违约金

- 比例 `VIOLATION_RATE_BP = 2000`（20%）。
- **无下限、无上限**：`penalty = floor(单人赏金 × 20%)`。
- 已接受的风险：赏金 ≤ 4 分时 `floor` 结果为 0，违约零成本。由于赏金由管理员定价，管理员应避免给 1–4 分的任务。
- 余额不足时按 PRD §6.3 执行：先驳待审批提现 → 扣可用余额 → 记 `penalty_debt` → 未来入账优先抵扣。
- 违约金回流 `POOL`。

### 2.4 赏金与总额

| 项 | 值 | 校验 |
|---|---|---|
| 最低赏金 | 1 分 | `R >= 1` |
| 单人赏金上限 | 500 分 | `R <= 500` |
| 单任务总额上限 | 10,000 分 | `R × N <= 10000` |
| 名额上限 | 50 | `1 <= N <= 50` |
| 截止时间 | 当前 + 1 小时 ~ 发布后 90 天 | 编辑延期同样不得超过发布后 90 天 |

> 组合约束：`R=500` 时最多 20 个名额；`N=50` 时单人赏金最多 200 分。超限返回 `3015`。
> 发布/改价时必须同时校验积分池可用余额。

### 2.5 发行与预算

- 积分池发行无硬上限（保持 PRD），但管理端仪表盘展示「累计发行 / 托管中 / 已发放 / 已提现」。
- **默认**：累计发行超过 `TOTAL_ISSUE_WARN = 100,000` 分时给管理员预警（仅提示，不阻塞）。

---

## 3. 任务与接单

### 3.1 发布与定价（新链路）

```
教师填写任务（分类/名额/截止/描述/地点/附件）
        ↓ POST /tasks
PENDING_REWARD（待定价，任务大厅不可见）
        ↓ 管理员 POST /admin/tasks/:id/price
冻结 R × N 到 TASK_ESCROW
        ↓
RECRUITING（招募中，学生可见）
```

**`PENDING_REWARD` 规则：**

| 项 | 规则 |
|---|---|
| 学生可见 | ❌（大厅、详情、搜索均不出现） |
| 教师可见 | ✅（我的任务 → 待定价） |
| 教师可编辑 | ✅ 全部内容字段、名额、截止时间 |
| 教师可取消 | ✅（无托管，直接 `CANCELLED` + `settlement_status = DONE`） |
| 管理员操作 | 定价、强制取消；不能代验收 |
| 管理员强制取消 | ✅ 直接 `CANCELLED` + `settlement_status = DONE`，无资金变动，必填理由，通知教师 |
| `reward_per_person` / `total_amount` | 定价前 `reward_per_person = NULL`、`total_amount = 0`（保证不变式 5/6 可计算） |
| `settlement_status` | 定价前保持 `OPEN`；取消时直接 `DONE` |
| 提醒 | 发布后 24h、72h 未定价，提醒管理员 |
| 超时 | 不自动取消；若已过 `deadline_at`，定价被拒绝（`3007`），需先延期 |

**定价事务：**

1. 锁 `tasks` 行，校验状态 `PENDING_REWARD`。
2. 校验 `deadline_at > NOW(3)`，否则 `3007`。
3. 校验 `1 <= R <= 500`、`1 <= N <= 50`、`R × N <= 10000`。
4. 校验 `POOL.balance >= R × N`。
5. 创建 `TASK_ESCROW` 账户（若不存在），`POOL → TASK_ESCROW` 划转。
6. 写 `reward_per_person`、`total_amount = R × N`、`priced_at`、`priced_by`，状态 → `RECRUITING`。
7. 写审计 `TASK_PRICE`，通知教师。

> CHECK 约束**不能**写 `total_amount - refunded_amount = R × N`：结算退款也会累加 `refunded_amount`，该等式结算后失效、会阻断结算事务。DB 只约束：
> `(reward_per_person IS NULL AND total_amount = 0 AND refunded_amount = 0) OR (reward_per_person >= 1 AND total_amount >= reward_per_person * headcount)`，以及 `total_amount - refunded_amount >= 0`。
> 「预算 = `total_amount - refunded_amount = R × N`」只在**定价后到结算前**成立，由应用层断言 + 对账巡检校验。
> 待定价任务托管为 0、总额为 0，不计入「托管归属」不变式。

### 3.2 改价规则（已上架）

管理员可在**任务结算完成前**任意阶段改价，统一生效：

| 阶段 | 处理 |
|---|---|
| 无人接单 | 改 `R`（可同时改 `N`），重新计算预算，补/退托管差额 |
| 已有人接单、未验收 | 改 `R`，通知所有活跃接单学生；未验收者按新价发放 |
| 已有验收通过 | **调高**：对 `passed=1` 的已验收者补发差额（`TASK_REPRICE_TOPUP`），未验收者按新价<br>**调低**：仅允许在尚无任何 `passed=1` 发放时；否则拒绝 |
| `settlement_status = SETTLING` | ❌ 拒绝（`3008`） |
| `SETTLED` / `CANCELLED` / `settlement_status = DONE` | ❌ 不允许改价；只能走 `POOL → 学生` 仲裁补偿 |

**语义修正（重要）：**

- `tasks.total_amount` 重新定义为**累计划入托管额**，只增不减。
- `当前任务预算 = total_amount - refunded_amount`，**定价后到结算前**等于 `reward_per_person × headcount`；结算完成后等于已发放总额。
- 改价调低时，差额计入 `refunded_amount`，不减少 `total_amount`；这样 §9.3 不变式 5 仍然成立。
- `refunded_amount` 的新语义：**累计退回池金额**，包含降价差额与结算/取消退款。

**改价账务（必须按此顺序）：**

```
oldPaid = paid_base_amount + paid_bonus_amount
newBudget = newR × N
acceptedCount = count(passed=1 AND status IN ('ACCEPTED','SETTLED'))
if newBudget > 10000: 拒绝（3015）
# 保守校验：已发放金额 + 剩余所有名额按新价发放，不得超过新预算
# 含义：一旦有人按旧价拿到更高赏金，通常就无法再把赏金降到让其「多吃预算」的程度
if newBudget < oldPaid + newR × (N - acceptedCount): 拒绝（3014）

topup = 0
if newR > oldR:
    topup = Σ over assignments(passed=1 AND status IN ('ACCEPTED','SETTLED'))
            of max(0, newR - reward_paid_rate)

currentEscrow = TASK_ESCROW.balance
funding = newBudget - oldPaid - currentEscrow   # 可为正（补入）或负（退回）

if funding > 0:
    POOL → TASK_ESCROW: funding   # 池余额不足则 3001
    total_amount += funding
elif funding < 0:
    refund = -funding
    TASK_ESCROW → POOL: refund（TASK_REFUND，biz_key = TASK_REPRICE_REFUND:{task_id}:{task.version}）
    refunded_amount += refund

# 此时 escrow = newBudget - oldPaid
if topup > 0:
    TASK_ESCROW → USER: topup（逐人 TASK_REPRICE_TOPUP，每人金额 topup_i）
    paid_base_amount += topup
    对每个被补差的 assignment：base_paid += topup_i；reward_paid_rate = newR

断言：total_amount - refunded_amount = newBudget
      paid_base_amount + paid_bonus_amount + refunded_amount + TASK_ESCROW.balance = total_amount
      最终 escrow = newBudget - paid_base_amount - paid_bonus_amount
```

> `TASK_REPRICE_TOPUP` 分录：`TASK_ESCROW AVAILABLE → USER AVAILABLE`；`biz_key = TASK_REPRICE_TOPUP:{task_id}:{assignment_id}:{task.version}`，保证多次改价幂等。
> `topup` 计入 `paid_base_amount` 与 `assignment.base_paid`，因此 §5.2 的 `P` 自然包含补差，不会在结算时二次发放。
> `max(0, ...)` 防止「先降后升」重复补差；补差后必须更新 `reward_paid_rate`。
> **降价约束**：调低赏金只能在「尚无任何 `passed=1` 发放」时进行；一旦有人按旧价拿到积分，只能维持或调高。否则剩余名额的预算会不足以按新价发放。
> 改 `N` 仅允许在 `filled_count = 0` 时；改后重算 `RECRUITING/FULL`。
> 锁顺序：`TASK(id) → task_assignments(id) → point_accounts(id) → withdrawals(id)`，统一覆盖验收、改价、违约场景。
> 改价必须写 `task_edit_history` 与审计 `TASK_REPRICE`，并通知归属教师 + 所有活跃接单学生。
> **展示口径**：前端与接口里的「任务总额」一律用 `reward_per_person × headcount`，不要直接展示 `tasks.total_amount`（后者是累计划入额，仅用于对账）。

### 3.3 名额与并发

| 项 | 值 |
|---|---|
| 名额 | 1–50 |
| 学生同时进行中任务上限 | **5**（`CLAIMED + SUBMITTED + REJECTED`） |
| 同一学生同一任务活跃记录 | 1 条（`uk_active`） |
| 名额释放 | `WITHDRAWN / OVERDUE / FAILED / CANCELLED_BY_TEACHER` 时 `filled_count - 1` |

### 3.4 驳回与重交

| 项 | 值 |
|---|---|
| 重交窗口 | `max(task.deadline_at, rejected_at + 24h)` |
| 最多驳回次数 | **3 次/每笔接单**；第 4 次只能通过或转仲裁 |
| 截止后驳回 | 允许，但必须在截止后 **14 天**内处理完 |
| 超 14 天 | 教师不能再驳回，只能通过；管理员可代验收或强制裁定 |
| 逾期未重交 | `FAILED`，计违约 |

> 目的：防止无限驳回导致任务永不结算、托管永久占用。

### 3.5 关闭 / 取消 / 下架 / 强制关闭

| 场景 | 处理 | 结算模式 |
|---|---|---|
| `PENDING_REWARD` 教师取消 | 直接 `CANCELLED` + `settlement_status = DONE`，无资金变动 | 无 |
| `PENDING_REWARD` 管理员强制取消 | 直接 `CANCELLED` + `settlement_status = DONE`，无资金变动，必填理由，通知教师 | 无 |
| 到达截止时间 | `CLAIMED → OVERDUE`；超重交窗口的 `REJECTED → FAILED`；`SUBMITTED` 保留；任务 → `CLOSED` | `NORMAL` |
| 教师手动关闭 | `CLAIMED/REJECTED → CANCELLED_BY_TEACHER`；`SUBMITTED` 保留；→ `CLOSED` | `REFUND_ONLY` |
| 教师取消（截止前） | 仅当不存在 `SUBMITTED`；→ `CANCELLED`，立即退款 | 即时退款 |
| 管理员强制取消 | `SUBMITTED` 按通过发基础分；其余 → `CANCELLED_BY_TEACHER`；→ `CANCELLED`，立即退款 | 即时退款 |
| 管理员强制下架 | 同强制取消，但状态 `OFFLINE`，处理完接单学生后 → `CLOSED` | `REFUND_ONLY` |
| **管理员强制关闭** | 等同教师手动关闭：停止招募、不判违约、`SUBMITTED` 保留待验收、已通过者照发；→ `CLOSED` | `REFUND_ONLY` |

> 「强制关闭」在原 PRD 只有接口没有语义，本次补齐。强制关闭后 14 天仍未验收的，走管理员代验收或仲裁。

### 3.6 可见性

- MVP：任务大厅全校可见，`target_grades` 字段建但不过滤。
- P1：启用 `target_grades`，服务端按学段/年级过滤；发布页与详情页展示适用年级。
- 任务详情只显示学生「姓名 + 班级（可选）」，不展示学号、邮箱。

---

## 4. 账号、通知与安全

### 4.1 通知

**默认：邮件通知关闭。** 配置 SMTP 后，仅对教师/管理员事件发送邮件；学生邮箱选填且多为空，不发学生邮件。

新增站内通知事件：

| 事件 | 接收人 | `dedupe_key` |
|---|---|---|
| 任务待定价 | 全体管理员 | `task:pending-reward:{task_id}` |
| 定价完成 | 归属教师 | `task:priced:{task_id}` |
| 改价通知 | 归属教师 + 活跃接单学生 | `task:reprice:{task_id}:{task.version}` |
| 定价超时提醒 | 全体管理员 | `remind:price:{task_id}:{date}` |
| 待定价任务被取消 | 归属教师 + 全体管理员 | `task:pending-cancelled:{task_id}` |
| 定价失败（池不足/已过截止） | 操作管理员 + 归属教师 | `task:price-failed:{task_id}:{date}` |

### 4.2 认证与安全

| 项 | 值 |
|---|---|
| 会话 | 7 天 |
| 敏感操作再验证 | 15 分钟内有效（P1） |
| 登录失败锁定 | 5 次 / 15 分钟，按账号 + IP 双维度 |
| 登录限流 | 10 次/分钟/IP |
| 提交限流 | 20 次/分钟/用户 |
| 密码 | ≥ 8 位，含字母和数字 |
| 初始密码 | 10 位随机，仅展示一次 |

### 4.3 数据保留与备份

| 项 | 值 |
|---|---|
| 积分流水 / 审计日志 | ≥ 3 年 |
| 任务与提交记录 | ≥ 3 年 |
| 已读通知 | 180 天 |
| 未读通知 | 不自动删除 |
| 数据库备份 | 每日全量，保留 30 天 |
| 月度归档 | 每月全量，保留 36 个月 |
| 附件备份 | 每周，保留 12 周 + 每月归档 |
| 日志 | JSON，按天切割，保留 30 天 |

> PRD 原「备份 30 天」与「审计保留 3 年」冲突，本次用「日备 30 天 + 月备 36 个月」解决。

---

## 5. 校方 / 运维待定项

| # | 事项 | 开发期假设 | 上线前需谁确认 |
|---|---|---|---|
| 1 | 服务器与域名 | 校内服务器，内网域名 | 校方 IT |
| 2 | HTTPS 证书 | 校内 CA；无 CA 则自签并接受浏览器告警 | 校方 IT |
| 3 | 备份存放 | 校内 NAS + 每周离线一份 | 运维 |
| 4 | 未成年人提现规则 | 提现默认关闭；启用前出书面规则 | 校方（法务/德育） |
| 5 | 提现现金上限 | 单次 500 元、每月 500 元 | 校方财务 |
| 6 | 邮件 SMTP | 未配置则只发站内信 | 校方 IT |
| 7 | 累计发行预警线 | 100,000 分 | 校方财务 |
| 8 | 学生毕业积分 | 账号冻结、保留流水，给最后一学期提现窗口 | 校方 |
| 9 | 教师离职任务归属 | P1 管理员转移 | 校方 |
| 10 | 是否对接 SSO | MVP 不做 | 校方 IT |

---

## 6. 对 PRD 的改动清单

| PRD 位置 | 改动 |
|---|---|
| §2.2 成功标准 | 主链路增加「管理员定价」步骤 |
| §3.2 权限矩阵 | 教师不可设/改赏金；管理员定价与改价（至 `SETTLING` 前）；教师仅无人接单时可改名额外字段 |
| §3.3 教师故事 | 改为「发布任务并等待管理员定价」 |
| §5.1 主流程 | 增加「管理员定价 → 冻结托管」节点 |
| §5.2 结算 | 增加 `TASK_REPRICE_TOPUP`；`P` 包含补差；补充改价后的守恒断言 |
| §5.4 任务状态机 | 新增 `PENDING_REWARD`；补充定价/取消/超时迁移；状态表增加可见/接单/编辑列 |
| §5.5 接单状态机 | 「可多次重交」改为最多 3 次；截止后 14 天内必须处理完 |
| §6.1 积分 | 增加改价补差交易类型与规则；`total_amount` 语义改为累计划入 |
| §6.2 发布规则 | 赏金改为管理员定价；删除「不审核」表述；编辑表删赏金；补 `PENDING_REWARD`；总额上限；最低赏金 |
| §6.3 违约 | 并发上限 5；违约金无上下限；驳回 3 次；截止后 14 天 |
| §6.4 验收 | 驳回次数与 14 天时限；第 4 次只能通过/仲裁 |
| §6.5 关闭取消 | 补充强制关闭语义；`PENDING_REWARD` 取消；改价与取消互斥 |
| §6.6 提现 | 最低 50 分；汇率 0 关闭；隐藏入口；申请月占额（含 `PAID`） |
| §6.7 通知 | 新增待定价、定价完成、改价、定价超时 4 类；补取消/强制取消通知 |
| §7.2 / §7.4 | T-01 去掉赏金输入；T-02 增加待定价筛选；T-07 限非赏金字段；AD-01 待定价待办；AD-09 定价/改价；AD-14 配置项扩充 |
| §8.2 / §8.3 / §8.4 | 发布页提示「赏金由管理员设定」；管理端任务列表增加「待定价」Tab 与定价弹窗；金额校验移到定价弹窗 |
| §9.2 tasks | `status` 增加 `PENDING_REWARD`；定价前 `reward_per_person = NULL`、`total_amount = 0`；新增 `priced_at`/`priced_by`；`total_amount` 改为累计划入；`refunded_amount` 含降价退款；CHECK 调整 |
| §9.2 task_assignments | 新增 `reward_paid_rate`（实际发放赏金，补差与审计用）；`base_paid` 包含补差 |
| §9.2 withdrawals | 额度注释改为 `PENDING + APPROVED + PAID` 均占申请月额度 |
| §9.2.1 | 新增 `TASK_REPRICE_TOPUP` 交易类型、分录模板与幂等键；降价退款复用 `TASK_REFUND`，`biz_key = TASK_REPRICE_REFUND:{task_id}:{task.version}` |
| §9.3 | 不变式 5、6、9 补充改价场景；新增「定价后 `total_amount - refunded_amount = R × N`」断言 |
| §9.4 | 统一锁顺序 `TASK → assignments → accounts → withdrawals`；改价在 `SETTLING/DONE` 拒绝 |
| §10.2 | `POST /tasks` 创建 `PENDING_REWARD`；大厅排除待定价；新增 `POST /admin/tasks/:id/price`、`PATCH /admin/tasks/:id/reward` |
| §10.4 | 汇率 0 时提现接口返回 `3012` |
| §10.6 | 管理端任务接口补定价/改价/待定价列表 |
| §10.8 | 新增 `3012` 提现未开放、`3013` 待定价、`3014` 低于已发放、`3015` 超总额上限 |
| §11.3 | 提现默认关闭说明；备份与保留期修正 |
| §14 | M1 可发布待定价任务；M2 增加定价；M4 增加改价账务；M5 提现改为「配置开启后交付」 |
| §15.1 | 第 4 步改为「教师发布 → 管理员定价 100 → 托管 300」；第 14 步拆「教师不可改赏金 / 管理员可改价」；新增待定价不可见、改价补差用例 |
| §15.2 | 前置「管理员将汇率改为 1.0000」；门槛改 50；额度含 `PAID`；`SYS_CASHOUT = points` |
| §15.3 | 并发用例改「第 6 个拒绝」；违约金边界 `R=1..4 → 0`、`R=5 → 1`；10,000 边界；驳回 3 次/14 天；待定价跨截止 |
| §16 | 风险 2/4/6 更新；新增改价补差、待定价堆积风险 |
| §17 | 已定项替换为本文值；补充总额上限、最低赏金、强制关闭、现金上限 |
| §18.3 | 新增「待定价超时提醒」；新增「截止后 14 天驳回收敛」；补改价审计 |

---

## 7. 风险与已接受项

| # | 风险 | 处理 |
|---|---|---|
| 1 | 违约金 20% 无下限，1–4 分任务违约零成本 | 已接受；由管理员定价时避免；后续可加最低赏金 |
| 2 | 单任务总额 10,000 与 500×50 冲突 | 校验时提示「500 分时最多 20 人」 |
| 3 | 改价调高需给已验收者补差 | 新增 `TASK_REPRICE_TOPUP`；补差为 0 时不写流水；计入 `paid_base_amount` |
| 4 | 改价调低可能低于已发放总额 | 直接拒绝 `3014`；**有人按旧价发放后只能维持或调高** |
| 5 | 多次改价、先降后升导致重复补差 | 每人取 `max(0, newR - reward_paid_rate)`，补后更新 `reward_paid_rate`；`biz_key` 幂等 |
| 6 | 待定价任务堆积 | 24h/72h 提醒 + 管理端待办；不自动取消 |
| 7 | 待定价跨过截止时间后仍被定价 | 定价事务校验 `deadline_at > NOW(3)`，否则 `3007` |
| 8 | 汇率 0 时 P1 提现无法验收 | 验收脚本改为「配置汇率 1.0000 后执行」 |
| 9 | 已读通知 180 天与审计 3 年 | 通知与审计分表，互不影响 |
| 10 | 无限驳回 | 最多 3 次 + 截止后 14 天硬约束 |
| 11 | 教师绕过定价直接发任务 | 状态机强制：`PENDING_REWARD` 不可接单、不可见 |

---

## 8. `system_configs` 配置项清单

| key | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `POINT_TO_CASH_RATE` | DECIMAL(10,4) | 0.0000 | 0 = 提现关闭 |
| `WITHDRAW_MIN_POINTS` | INT | 50 | 最低提现积分 |
| `WITHDRAW_MONTHLY_LIMIT` | INT | 1 | 每月次数 |
| `WITHDRAW_PERIOD_MODE` | ENUM | APPLICATION_MONTH | 额度归属月 |
| `WITHDRAW_CASH_LIMIT_SINGLE` | DECIMAL(10,2) | 500.00 | 待校方 |
| `WITHDRAW_CASH_LIMIT_MONTHLY` | DECIMAL(10,2) | 500.00 | 待校方 |
| `VIOLATION_RATE_BP` | INT | 2000 | 20% |
| `TASK_REWARD_MIN` | INT | 1 | |
| `TASK_REWARD_MAX` | INT | 500 | |
| `TASK_TOTAL_MAX` | INT | 10000 | |
| `TASK_HEADCOUNT_MAX` | INT | 50 | |
| `TASK_DEADLINE_MIN_HOURS` | INT | 1 | |
| `TASK_DEADLINE_MAX_DAYS` | INT | 90 | |
| `TASK_CONCURRENT_CLAIMS_MAX` | INT | 5 | |
| `TASK_RESUBMIT_WINDOW_HOURS` | INT | 24 | |
| `TASK_REJECT_MAX` | INT | 3 | |
| `TASK_POST_DEADLINE_REVIEW_DAYS` | INT | 14 | |
| `TASK_PRICING_REMIND_HOURS` | JSON | [24,72] | 待定价提醒 |
| `REVIEW_REMIND_DAYS` | JSON | [3,7] | 未验收提醒/升级 |
| `DEADLINE_REMIND_HOURS` | INT | 24 | |
| `WITHDRAW_PENDING_REMIND_DAYS` | INT | 3 | |
| `LOGIN_MAX_FAILS` | INT | 5 | |
| `LOGIN_LOCK_MINUTES` | INT | 15 | |
| `SESSION_DAYS` | INT | 7 | |
| `SENSITIVE_REAUTH_MINUTES` | INT | 15 | |
| `UPLOAD_MAX_MB` | INT | 20 | |
| `UPLOAD_MAX_FILES` | INT | 5 | |
| `NOTIFICATION_READ_RETENTION_DAYS` | INT | 180 | |
| `AUDIT_RETENTION_YEARS` | INT | 3 | |
| `TOTAL_ISSUE_WARN` | INT | 100000 | 仅预警 |

> AD-14「最小集 / 完整」的划分作废，统一按本表实现。

---

## 9. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-11-10 | 首次确认：汇率 0、提现 50/月、赏金管理员定价、500/10000 上限、并发 5、违约金 20% 无界、驳回 3 次/14 天、MVP 全校可见 |
| v1.1 | 2026-11-10 | 与 PRD v0.4 同步时修正两处账务细节：①`refunded_amount` 同时含降价退款与结算退款，`total_amount - refunded_amount = R × N` 只在结算前成立，DB CHECK 改为 `total_amount >= R × N` + 应用层断言；②明确补差逐人金额 `topup_i` 才能回写 `assignment.base_paid` |
