# SASU 校园任务平台 · 产品需求文档（PRD）

> 一句话：**老师发任务，学生接任务，学校用积分结算。**
> 一个面向上海科技大学附属学校（sasu）内部的、以教师需求为驱动的校园任务派发与积分激励系统。

| 项 | 内容 |
|---|---|
| 文档版本 | v0.8（工程定稿稿） |
| 状态 | 已确认（标【待校方】的参数除外） |
| 日期 | 2026-11-21 |
| 作者 | Spec |
| 目标读者 | 产品、开发、测试、校方管理员 |
| 关联仓库 | `sasu-task-system` |
| 参数决策 | `docs/parameter-decisions.md` v1.1（与本文冲突时以决策记录为准） |

### 修订记录

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-10 | 初稿，基于 4 轮需求访谈 | Spec |
| v0.2 | 2026-11-10 | 按两轮评审修订：①账务改为双分录 + 托管账户；②修正任务/接单状态机；③补纠纷发起端、强制下架、任务编辑、幂等与定时任务；④重排 P0/P1；⑤拆分验收脚本并修正违约用例 | Spec |
| v0.3 | 2026-11-10 | 按第二轮技术复审收敛：①统一结算就绪条件与 CANCELLED 即时退款；②修截止后重交、抢名额 SQL、SYS_ISSUE 负余额；③补 ADMIN_GRANT/TASK_ARBITRATION、欠分对账、结算批次字段；④修正验收脚本数值与提现测试数据 | Spec |
| v0.4 | 2026-11-10 | 参数定稿：①赏金改为管理员逐单定价，新增 `PENDING_REWARD` 状态；②汇率默认 0、提现 50 分/月；③500/人 + 10,000/任务上限、并发 5、违约金 20% 无界；④驳回 3 次/截止后 14 天；⑤新增改价补差 `TASK_REPRICE_TOPUP` 与守恒规则；⑥同步全部验收脚本与配置项；⑦前端组件库由 `ant-design-vue` 改为 **Element Plus**（后者已停更两年） | Spec |
| v0.5 | 2026-11-10 | 工程定稿：①§12 补实测版本基线（Node 24.22.2 LTS、Prisma 锁 7.10.1）与三条硬约束；②新增 **§12.1 工程约定**（monorepo 目录、记账唯一入口、幂等、时区、`.env` 清单、npm scripts、Compose 形态）；③§14 M0 改为可勾选交付清单；④§11.5 可运维性细化；⑤§17 与 `parameter-decisions.md §8` 建立单向引用，避免两处维护配置表 | Spec |
| v0.6 | 2026-11-20 | 统一认证试点落地：①§17.2 第 7 条改为「教师/管理员 SSO 试点；学生保留本地登录」；②§18.4 第 7 条标注已决策；③§18.3 补 SSO 过期数据清理任务；④明确管理员本地 break-glass 会话上限 30 分钟 | Spec |
| v0.7 | 2026-11-21 | 教师/管理员全量 SSO：①首次登录按 `sub` JIT 建号，取消人工 `sasu_person_id` 绑定审批；②准入改为 Keycloak client roles（`task-system-teacher` / `task-system-admin`），无角色 403；③教师禁止本地密码，管理员仅 break-glass；④学生本地登录不变；⑤角色变化下次 SSO 登录同步并写审计 | Spec |
| v0.8 | 2026-11-21 | 授权模型改为站点本地 `sso_access` 名单：①Keycloak 对 `sasu-task-system` **只认证**（`sub` / `active_persona` / `sid`），不再依赖/分配 client roles（realm 已删除对应角色与 mapper）；②准入与角色由站点 `sso_access`（`person_id` + `role` + `status`）决定，名单缺失或停用 → 403「未开通任务平台」；③新增管理端「统一认证准入名单」页与 `/api/v1/admin/sso-access` 接口（列表脱敏 / upsert / 撤销，原因必填、审计同事务）；④名单变更同步本地账号（role/status、tokenVersion+1、撤销站点会话）；⑤本地禁用账号在名单 ACTIVE 时登录即恢复；⑥不按用户名/工号/手机号/姓名匹配，不自动提升 STUDENT；⑦补记（同日修订）：⑤作废——本地 `users.status=DISABLED` 为**粘性**，登录不自动恢复（403 `account_disabled`），唯一恢复入口是名单改回 `ACTIVE`（AUTH-09 已同步修订） | Spec |
| v0.9 | 2026-11-22 | 管理员踢出全部会话（AUTH-10）：①新增 `POST /api/v1/admin/users/:id/revoke-sessions`（仅 ADMIN、reason 必填、no-store）；②逐 sid 调 Keycloak 动作 B + 事务内本地撤销全部 `sso_sessions` + `tokenVersion`+1 + 审计（sid 脱敏前 8 位）；③响应 `{ revoked, failed, partial, tResSeconds }`，partial 不谎报全部成功；④不走动作 A（Keycloak 26.0.7 多会话 BC 只投 1/4，见 4A Keycloak联调记录 §2.6）；⑤Admin client `sasu-task-system-admin` 与 OIDC 登录 client 分离，`SASU_SSO_ADMIN_*` 三元组可选配置、kick 时缺失 fail closed；⑥UsersView 增加「踢出会话」按钮（二次确认 + reason） | Spec |

---

## 0. 阅读指南

- 优先级定义：
  - **P0** = 核心闭环，**内部试运行**必须可用。
  - **P1** = **正式上线前必须完成**的管理闭环（不是可选项）。
  - **P2** = 明确延后的 V2 能力。
- 文中标注 **【待校方】** 的，是仍需校方书面确认的事项；不阻塞开发，上线前必须闭环（见 §17.2）。
- 标注 **【假设】** 的，是基于访谈做的推断，若与实际不符请直接推翻。
- 标注 **【建议】** 的，是 spec 给出的方案，不强制。

---

## 1. 背景与问题

### 1.1 背景

sasu 是一所 K-12 学校，日常存在大量「需要学生参与、但老师没有系统化工具去派发和记录」的临时任务：

- 教学活动支持：布置会场、整理器材、协助实验、活动摄影、资料录入
- 校园服务：搬运物资、场馆引导、图书整理、迎新协助
- 学习辅导：高年级带低年级、学科互助、竞赛陪练
- 技能外包：海报设计、视频剪辑、PPT 制作、文案撰写
- 信息征集：问卷回收、作品征集、组队招募

目前这些任务主要通过**群聊喊人、口头安排、线下登记**完成，导致：

1. **老师侧**：发出去没人接、不知道谁接了、完成后没有记录、无法统计谁参与了。
2. **学生侧**：不知道有哪些任务、做了也没有激励、参与情况无法沉淀。
3. **学校侧**：任务与参与数据散落，积分/奖励发放靠手工 Excel，容易错账、无法审计。

### 1.2 要解决的问题（按优先级）

| # | 问题 | 现状 | 目标 |
|---|---|---|---|
| 1 | 任务发布与触达 | 群消息刷屏、信息不对称 | 统一任务大厅，按分类/截止时间检索 |
| 2 | 接单与进度 | 口头认领、无状态 | 系统内接单，状态可追踪 |
| 3 | 交付与验收 | 线下口头确认 | 线上提交凭证 + 老师验收 |
| 4 | 激励与结算 | 手工发奖、易错 | 积分自动结算，账目可追溯 |
| 5 | 管理与审计 | 无记录 | 管理员后台 + 操作日志 |

### 1.3 产品定位

> **不是** C2C 悬赏市场，**不是** 学生互助墙。
> **是** 学校主导的「任务派发 + 积分激励」内部工具，教师是唯一任务来源，积分由学校统一发行。

---

## 2. 目标与非目标

### 2.1 产品目标

1. 教师能在 2 分钟内提交一个任务（填写内容与名额），管理员能在 24 小时内完成定价并上架；教师能清楚看到谁接单、谁提交、谁完成。
2. 学生能在 3 次点击内完成「找到任务 → 接单」，并随时看到自己的任务进度与积分。
3. 任务完成后积分自动结算，学校积分池的每一笔进出都可追溯、可对账。
4. 管理员能在一处完成账号、定价、积分、提现、纠纷、统计的全部管理工作。

### 2.2 成功标准（MVP）

**主标准：核心流程跑通且不卡住。**

一条完整链路可无人工干预地走完：

```
管理员建账号 → 管理员建分类 → 教师提交任务（待定价）→ 管理员定价（冻结积分）
→ 学生接单 → 学生提交凭证 → 教师验收 → 积分自动到账 → 学生在积分明细中看到入账
```

**辅助观测指标（上线 1 个月后回看，不作为上线门槛）：**

| 指标 | 计算口径 | 目标 |
|---|---|---|
| 任务完成率 | 至少 1 人验收通过的任务数 ÷ 已关闭任务数 | ≥ 60% |
| 平均验收时长 | Σ(首次验收时间 − 首次提交时间) ÷ 已验收提交数 | ≤ 48 小时 |
| 账务差异 | 对账接口返回的异常条数（见 §9.3） | 0 |
| 手工改账次数 | 审计日志中 `POOL_ADJUST` + `ARBITRATION_PAY` 的次数 | ≤ 5 次/月 |

### 2.3 非目标（明确不做）

| 不做的事 | 原因 | 计划 |
|---|---|---|
| 学生发布任务 | 学校场景下任务来源必须是教师，避免 C2C 纠纷与内容风险 | V2 再评估 |
| 星级评价 / 互评 | 校园内评价学生易造成标签化与攀比 | V2 再评估 |
| 在线支付 / 充值 | 涉及支付合规、退款、发票，MVP 不碰钱 | 不做 |
| 实时 IM 聊天 | 开发与运营成本高，任务留言 + 线下联系足够 | V2 再评估 |
| App / 小程序 | 响应式 Web 已覆盖手机浏览器 | 不做 |
| 多校区 / 多租户 | 单校单实例部署 | 不做 |
| 推荐算法 / 个性化排序 | 任务量级小，时间排序足够 | 不做 |
| 学生公开主页 / 排行榜 | 未成年人隐私与攀比风险 | 不做 |
| 自动验收 | 校方要求必须由教师确认 | 不做（改为提醒 + 管理员代验收） |

---

## 3. 用户与角色

### 3.1 角色定义

| 角色 | 说明 | 账号来源 |
|---|---|---|
| 学生（STUDENT） | 浏览任务、接单、提交、获得积分、申请提现、发起仲裁 | 管理员创建 / Excel 导入 |
| 教师（TEACHER） | 提交任务（内容/名额/截止，**赏金由管理员定**）、查看接单、验收、留言、发起仲裁 | 站点 `sso_access` 名单（`role=TEACHER`）+ Keycloak 首次登录 JIT |
| 学校管理员（ADMIN） | 账号、**任务定价/改价**、积分池、提现、任务、纠纷、统计、配置 | 站点 `sso_access` 名单（`role=ADMIN`）+ Keycloak 首次登录 JIT |

> **不开放站点自助注册。** 学生账号由管理员创建/导入；教师/管理员必须先由站点管理员
> 在「统一认证准入名单」（`sso_access`）中登记其 `person_id` 与角色，再经 Keycloak
> 完成 SSO 登录，由站点 JIT 自动建号。Keycloak 只认证不授权；不在站点预建账号、
> 不人工绑定 `sasu_person_id`、不按用户名/工号/手机号/姓名匹配。

### 3.2 权限矩阵

| 能力 | 学生 | 教师 | 管理员 |
|---|:--:|:--:|:--:|
| 登录 | ✅（本地） | ✅（统一认证） | ✅（统一认证；故障时 break-glass） |
| 修改站点密码 | ✅ | ❌（在通行证修改） | 仅本地 break-glass 账号 |
| 浏览任务大厅 / 任务详情 | ✅ | ✅ | ✅ |
| 查看待定价任务 | ❌ | ✅（仅自己的） | ✅（全部） |
| 查看任务留言 | ✅ | ✅ | ✅ |
| 提交任务 | ❌ | ✅（仅内容/名额/截止，赏金待管理员定价） | ✅（代发并定价） |
| 编辑任务（描述/要求/地点/联系方式/延期） | ❌ | ✅（自己发布） | ✅ |
| 定价 / 修改赏金 | ❌ | ❌ | ✅（结算完成前；有人通过后只能维持或调高） |
| 修改名额 | ❌ | ✅（仅无人接单时） | ✅（仅无人接单时） |
| 关闭 / 取消自己的任务 | ❌ | ✅ | ✅ |
| 接单 / 取消接单 | ✅ | ❌ | ❌ |
| 提交交付物 | ✅ | ❌ | ❌ |
| 查看交付物 | 仅本人 | 仅自己发布的任务 | ✅ |
| 验收 / 驳回 | ❌ | ✅（自己发布的） | ✅（代验收，需理由） |
| 任务留言 | ✅（参与者） | ✅（发布者） | ✅ |
| 查看自己的积分与流水 | ✅ | ❌（教师无积分账户） | ✅（全部） |
| 申请提现 | ✅ | ❌ | ❌ |
| 审批提现 / 标记发放 | ❌ | ❌ | ✅ |
| 发起仲裁 | ✅ | ✅ | ❌（管理员只裁定） |
| 裁定仲裁 | ❌ | ❌ | ✅ |
| 账号管理 / Excel 导入 | ❌ | ❌ | ✅ |
| 积分池充值 / 调整 | ❌ | ❌ | ✅ |
| 公告 / 分类 / 系统配置 | ❌ | ❌ | ✅ |
| 统计报表 / 导出 | ❌ | ✅（仅自己任务） | ✅（全部） |
| 查看审计日志 | ❌ | ❌ | ✅ |
| 强制下架任务 / 删除留言 / 封禁 | ❌ | ❌ | ✅ |

### 3.3 核心用户故事

**教师**
- 作为教师，我想快速提交一个「周五下午需要 3 名同学搬器材」的任务，赏金由管理员统一设定，这样我不用在群里反复喊人。
- 作为教师，我想看到谁接了我的任务、谁提交了凭证，并一键通过或驳回。
- 作为教师，我想知道我发布的任务一共发出去多少积分、有多少学生参与。
- 作为教师，我想知道任务是否已经被管理员定价、什么时候上架。

**学生**
- 作为学生，我想在任务大厅按分类和截止时间筛选任务，找到我能做的。
- 作为学生，我想接单后清楚看到「还剩多久截止、要交什么」。
- 作为学生，我想在完成任务后看到积分到账，并能申请提现。

**管理员**
- 作为管理员，我想一次性导入全校学生和教师账号，而不是一个个建。
- 作为管理员，我想快速给教师提交的任务定价，并在必要时调整赏金。
- 作为管理员，我想给积分池充值，并看到每一笔冻结、发放、扣除、提现的记录。
- 作为管理员，我想在老师长期不验收时代为验收，并留下理由。
- 作为管理员，我想在双方起争议时看凭证并做出裁定。

---

## 4. 术语表

| 术语 | 定义 |
|---|---|
| 任务 / 悬赏 | 教师发布的一项待完成工作 |
| 名额（headcount） | 一个任务需要的学生人数，1 = 一人一单，>1 = 多人任务 |
| 单人赏金（reward） | 每个名额对应的积分，整数，由管理员定价 |
| 任务总额 | 当前预算 = 单人赏金 × 名额；发布时不冻结，管理员定价时才划入托管 |
| 待定价（PENDING_REWARD） | 教师已提交、管理员尚未设定赏金的任务状态；学生不可见 |
| 定价 | 管理员为任务设定单人赏金，并把 `赏金 × 名额` 从积分池划入任务托管 |
| 改价 | 结算完成前管理员调整赏金；调高需对已通过者补差，有人通过后不得调低 |
| 补差 | 改价调高时，对已验收通过者补发新老赏金差额（`TASK_REPRICE_TOPUP`） |
| 任务托管（escrow） | 任务专属的积分账户，存放该任务尚未发放的积分 |
| 接单（claim） | 学生占用一个名额，产生一条「接单尝试」 |
| 交付物（submission） | 学生提交的文字说明 + 文件 |
| 验收（accept） | 教师确认交付合格，触发基础积分发放 |
| 驳回（reject） | 教师判定不合格，学生可在重交窗口内修改后重新提交 |
| 积分池 | 学校唯一的积分发行账户，管理员充值/调整 |
| 提现冻结 | 学生申请提现后，对应积分从「可用」转入「冻结」，不可再用 |
| 结算（settle） | 任务终态时，把托管账户剩余积分按规则分配或退回 |
| 提现 | 学生把积分按比例兑换为现金，线下领取，系统记录 |
| 违约 | 接单后逾期未提交，或驳回后在重交窗口内未再提交 |
| 代验收 | 管理员代替教师确认交付 |
| 代发 | 管理员代替教师发布任务，但归属教师必须是真实教师 |

> **术语澄清**：全文「冻结」只用于两类：①任务托管（积分在 `TASK_ESCROW` 账户）；②提现冻结（在学生账户的 `FROZEN` 桶）。二者不可混用。

---

## 5. 核心业务流程

### 5.1 主流程（P0）

```mermaid
flowchart LR
  A[管理员创建账号/分类] --> B[教师登录]
  B --> C[提交任务<br/>填写名额/截止/内容]
  C --> P[待管理员定价<br/>PENDING_REWARD<br/>学生不可见]
  P --> D{定价时积分池余额充足?}
  D -- 否 --> E[提示管理员充值]
  D -- 是 --> F[POOL → TASK_ESCROW 划转<br/>任务上架]
  F --> G[学生浏览任务大厅]
  G --> H[学生接单<br/>占用名额]
  H --> I[学生线下完成]
  I --> J[学生提交文字+文件]
  J --> K[教师验收]
  K -- 通过 --> L[TASK_ESCROW → 学生<br/>发放基础积分]
  K -- 驳回 --> M[学生在重交窗口内重新提交]
  L --> N[任务关闭时结算剩余份额]
  M --> J
```

### 5.2 结算流程（唯一触发点）

> **重要**：剩余份额只在任务进入 **`SETTLED` 的那一刻**分配一次。`CLOSED` 不是结算，只是停止接单。

任务：名额 3，单人赏金 100，总额 300 划入托管。

```mermaid
flowchart TB
  A[托管 300] --> B[学生 A/B/C 各接 1 个名额]
  B --> C[A 提交并通过 → 立即发放 100]
  B --> D[B 提交并通过 → 立即发放 100]
  B --> E[C 逾期未提交 → OVERDUE 违约]
  C --> F[任务关闭且不存在 CLAIMED/SUBMITTED/REJECTED 的接单]
  D --> F
  E --> F
  F --> G[SETTLING: 事务内计算]
  G --> H{托管剩余 U > 0?}
  H -- 是，且有通过者 --> I[U 平分给通过者<br/>余数按验收时间先后 +1]
  H -- 否 --> J[无剩余可发]
  H -- 是，但无通过者 --> K[U 全额退回积分池]
  I --> L[SETTLED + 快照]
  J --> L
  K --> L
```

**结算算法（必须按此实现）：**

```
输入：task（已加行锁）、assignments
T  = total_amount                     // 累计划入托管额，只增不减
P  = Σ assignment.base_paid           // 已发基础分（含仲裁改判、改价补差）
B0 = Σ assignment.bonus_paid          // 已发再分配分（幂等守卫，正常为 0）
Rf = refunded_amount                  // 累计退回池（含降价退款与取消退款）
U  = T - P - B0 - Rf                  // 托管剩余 = TASK_ESCROW.balance
A  = count(assignments where passed = 1)

if task.settlement_mode == 'REFUND_ONLY':
    refund = U;  TASK_ESCROW → POOL     // 取消/下架/提前关闭：剩余全部退回
    refunded_amount += refund
elif A == 0:
    refund = U;  TASK_ESCROW → POOL
    refunded_amount += refund
else:
    q = U div A; r = U mod A
    对通过者按 (accepted_at ASC, assignment_id ASC) 排序
    前 r 人各拿 q+1，其余各拿 q
    TASK_ESCROW → 各学生（TASK_BONUS）

断言：P + B0 + Rf + U = T，且结算后托管余额 = 0
```

> **`total_amount` 与 `refunded_amount` 的口径**：`total_amount` 是累计划入托管额，只增不减；`refunded_amount` 是累计退回池金额，包含降价退款和结算/取消退款。因此：
> - **定价后到结算前**：当前任务预算 = `total_amount - refunded_amount = reward_per_person × headcount`。
> - **结算完成后**：`total_amount - refunded_amount = paid_base_amount + paid_bonus_amount`（剩余已退回池）。
> - 前端展示“任务总额”一律用 `reward_per_person × headcount`，不要直接展示 `total_amount`。

**`settlement_mode` 取值：**

| 值 | 触发场景 | 剩余份额处理 |
|---|---|---|
| `NORMAL` | 到达截止时间自然关闭 | 平分给通过者；无人通过则退回池 |
| `REFUND_ONLY` | 教师手动关闭、管理员强制关闭、管理员强制取消、强制下架 | 一律退回池，不再分配 |

**规则：**

1. 每个通过验收的接单者，**验收当下立即**获得 `单人赏金`（`TASK_PAYOUT`）。
2. 任务进入 `SETTLED` 时，托管剩余按上式平分给通过者（仅 `NORMAL` 模式）。
3. `REFUND_ONLY` 模式或无人通过 → 托管剩余全额退回积分池，并累加 `refunded_amount`。
4. 结算必须幂等：`settlement_batches.task_id` 唯一；`tasks.settlement_status` 从 `OPEN → SETTLING → DONE` 单向流转；整任务在**单个事务**内完成；再分配逐人幂等，`biz_key = TASK_BONUS:{task_id}:{assignment_id}` 唯一，已发者跳过。
5. 结算写入 `task_settlements` 快照（每人分多少、依据、余数顺序），供审计复现。
6. **已发放积分不追回。** 仲裁改判只允许「池 → 学生」的补偿，不允许从学生已提现的钱里追回。
7. **改价补差计入 `P`**：管理员调高赏金时对已通过者补发的 `TASK_REPRICE_TOPUP` 写入 `assignment.base_paid` 与 `tasks.paid_base_amount`，结算时不得重复发放。
8. **有人通过后不得调低赏金**：调低只允许在尚无 `passed=1` 发放时进行；否则剩余名额的托管不足以按新价发放。

### 5.3 提现流程（P1，默认关闭）

> `POINT_TO_CASH_RATE = 0` 时学生端不显示提现入口，接口直接返回 `3012`。下图仅在汇率 > 0 时生效。

```mermaid
flowchart LR
  A[学生发起提现] --> R{汇率 > 0?}
  R -- 否 --> R0[返回 3012<br/>入口已隐藏]
  R -- 是 --> B{余额 ≥ 50 且本月额度未占用?}
  B -- 否 --> C[提示不足 / 超出频率]
  B -- 是 --> F[可用 → 冻结<br/>状态: 待审批<br/>占当月额度]
  F --> G{管理员审批}
  G -- 驳回 --> H[冻结 → 可用<br/>释放当月额度]
  G -- 通过 --> I[状态: 待发放]
  I --> J[管理员线下给现金]
  J --> K[冻结 → SYS_CASHOUT<br/>标记已发放，仍占当月额度]
```

### 5.4 任务状态机

```mermaid
stateDiagram-v2
  [*] --> PENDING_REWARD: 教师提交任务（未定价，无托管）
  PENDING_REWARD --> RECRUITING: 管理员定价（POOL→TASK_ESCROW）
  PENDING_REWARD --> CANCELLED: 教师/管理员取消（无资金变动）
  RECRUITING --> FULL: 名额已满
  FULL --> RECRUITING: 有人取消接单
  RECRUITING --> OFFLINE: 管理员强制下架
  FULL --> OFFLINE: 管理员强制下架
  RECRUITING --> CLOSED: 到达截止时间 / 教师手动关闭 / 管理员强制关闭
  FULL --> CLOSED: 到达截止时间 / 教师手动关闭 / 管理员强制关闭
  OFFLINE --> CLOSED: 处理完接单学生
  CLOSED --> CANCELLED: 管理员强制取消（立即退款）
  OFFLINE --> CANCELLED: 管理员强制取消（立即退款）
  RECRUITING --> CANCELLED: 教师取消（无待验收提交）
  FULL --> CANCELLED: 教师取消（无待验收提交）
  CLOSED --> SETTLED: 不存在 CLAIMED/SUBMITTED/REJECTED 的接单后结算成功
  OFFLINE --> SETTLED: 不存在 CLAIMED/SUBMITTED/REJECTED 的接单后结算成功
  SETTLED --> [*]
  CANCELLED --> [*]
```

| 状态 | 含义 | 学生可见 | 可否接单 | 可否编辑 |
|---|---|---|:--:|---|
| PENDING_REWARD | 待管理员定价 | ❌ | ❌ | ✅（教师可编内容/名额/截止） |
| RECRUITING | 招募中 | ✅ | ✅ | ✅ |
| FULL | 名额已满 | ✅ | ❌ | ✅（仅非赏金字段） |
| OFFLINE | 管理员强制下架，处理中 | ✅（标记已下架） | ❌ | ❌ |
| CLOSED | 已截止，等待所有提交处理完 | ✅ | ❌ | ❌ |
| SETTLED | 已结算 | ✅ | ❌ | ❌ |
| CANCELLED | 已取消 | ✅（标记已取消） | ❌ | ❌ |

> `PENDING_REWARD` 的任务不进入大厅、搜索与统计；管理员定价后才上架。
> `FULL` 不等于关闭。若有人取消，自动回到 `RECRUITING`。
> **强制下架 ≠ 关闭**：下架不判学生违约，已提交者按通过发放基础分（见 §6.5）。
> **强制关闭 = 停止招募的 `REFUND_ONLY` 关闭**：不判违约，`SUBMITTED` 保留待验收，已通过者照发（见 §6.5）。
> **`CANCELLED` 是终态**：取消/强制取消/待定价取消在同一事务内完成退款（待定价无退款），并把 `settlement_status` 直接置 `DONE`；定时结算任务必须排除 `CANCELLED`。
> **结算中状态只存在于 `tasks.settlement_status`**（`OPEN → SETTLING → DONE`），`tasks.status` 不再有 `SETTLING`，避免双状态源。

### 5.5 接单（Assignment）状态机

```mermaid
stateDiagram-v2
  [*] --> CLAIMED: 学生接单
  CLAIMED --> SUBMITTED: 提交交付物
  SUBMITTED --> ACCEPTED: 教师验收通过
  SUBMITTED --> REJECTED: 教师驳回
  REJECTED --> SUBMITTED: 重交窗口内重新提交
  REJECTED --> FAILED: 重交窗口结束仍未提交（计违约）
  CLAIMED --> WITHDRAWN: 截止前主动取消（不计违约）
  CLAIMED --> OVERDUE: 截止时仍未提交（计违约）
  CLAIMED --> CANCELLED_BY_TEACHER: 教师取消/管理员下架（不计违约）
  REJECTED --> CANCELLED_BY_TEACHER: 教师取消/管理员下架（不计违约）
  SUBMITTED --> ACCEPTED: 管理员强制下架/强制取消时按通过自动处理
  ACCEPTED --> SETTLED: 任务结算完成
  WITHDRAWN --> [*]
  OVERDUE --> [*]
  FAILED --> [*]
  CANCELLED_BY_TEACHER --> [*]
  SETTLED --> [*]
```

**关键规则（与 v0.1 的差异）：**

- **`SUBMITTED` 永远不会因为截止而变成 `OVERDUE`。** 按时提交是学生履约，截止后未验收是教师责任。
- `OVERDUE` **只能**由 `CLAIMED` 在截止时刻迁移而来。
- **驳回后的重交窗口**：`resubmit_deadline = max(task.deadline_at, rejected_at + 24 小时)`。窗口结束仍未重交 → `FAILED`，计违约（因为至少给了 24 小时）。
- **驳回次数上限**：每笔接单最多驳回 **3 次**；第 4 次只能通过或转管理员仲裁。
- **截止后处理时限**：截止后 **14 天**内必须处理完 `SUBMITTED`；超过 14 天教师不能再驳回，只能通过、管理员代验收或仲裁。
- `WITHDRAWN`（截止前主动取消）：不扣积分，记录 `cancel_count`，不计违约。
- `CANCELLED_BY_TEACHER`：教师取消/管理员下架导致，**不计违约**。
- `SUBMITTED` 在截止后仍未验收：学生不违约，进入提醒 + 管理员代验收流程；任务保持 `CLOSED`，**不结算**。
- 学生在驳回次数与重交窗口内可多次重新提交，每次产生新 `submission.version`，历史保留。

### 5.6 接单尝试（attempt）规则

- `task_assignments` **一次接单尝试一行**，取消后重新接单生成新行，`attempt_no + 1`。
- 唯一约束：`(task_id, student_id, attempt_no)`；并用生成列 `active_flag` 保证同一学生同时只有一条活跃记录。
- 历史尝试不删除，用于统计与审计。

```sql
-- MySQL 8.0 示例
active_flag TINYINT GENERATED ALWAYS AS (
  CASE WHEN status IN ('CLAIMED','SUBMITTED','ACCEPTED','REJECTED') THEN 1 ELSE NULL END
) STORED,
UNIQUE KEY uk_attempt (task_id, student_id, attempt_no),
UNIQUE KEY uk_active  (task_id, student_id, active_flag)
```

---

## 6. 业务规则（核心，开发必须逐条实现）

### 6.1 积分与积分池

1. 系统只有一个**学校积分池**（`POOL`），所有积分由管理员发行。
2. 管理员可「充值」或「调整」积分池：
   - 充值：`SYS_ISSUE → POOL`；
   - 调减：`POOL → SYS_ISSUE`，池余额不得 < 0。
   - 均必须填写原因，写审计日志。
2.1 管理员可直接给学生发放/扣减积分（`ADMIN_GRANT` / `ADMIN_DEDUCT`），必须填写原因并写审计；用于活动奖励、纠错等场景。这是唯一允许绕过任务直接给学生加分的入口；扣减不得超过学生可用余额。
3. 教师账户**没有**积分余额，教师提交任务不扣自己的分；单人赏金由管理员设定。
4. **教师提交任务时不冻结积分。管理员定价时，系统按 `单人赏金 × 名额` 从 `POOL` 划转到 `TASK_ESCROW`（任务托管账户）**；余额不足则不允许定价。
4.1 定价时为任务创建 `TASK_ESCROW` 账户；结算或取消后余额必须为 0，账户保留用于审计与幂等。
4.2 `tasks.total_amount` 为**累计划入托管额**，只增不减；`tasks.refunded_amount` 为**累计退回池金额**（含降价退款与结算/取消退款）。**定价后到结算前**，当前任务预算 = `total_amount - refunded_amount = reward_per_person × headcount`；结算完成后 `total_amount - refunded_amount = paid_base_amount + paid_bonus_amount`。
4.3 管理员可在结算完成前改价（审计动作 `TASK_REPRICE`）：调高时对已通过者补差（`TASK_REPRICE_TOPUP`），已发放不追回；**一旦有人 `passed=1` 获得发放，只能维持或调高，不能调低**。
4.4 改价调低只允许在无人通过时进行，差额从 `TASK_ESCROW` 退回 `POOL` 并计入 `refunded_amount`；调高需先补足托管，再发补差。
5. 托管中的积分不可用于其他任务，也不可提现。
6. 积分只以整数存储，**全系统禁用浮点数**；现金金额用 `DECIMAL(10,2)`，汇率用 `DECIMAL(10,4)`。
7. 任何账户的 `balance` 与 `frozen` 均不得为负。

**改价账务（`PATCH /admin/tasks/:id/reward`，必须按此实现）：**

```
oldPaid     = paid_base_amount + paid_bonus_amount
newBudget   = newR × N
acceptedCnt = count(passed=1 AND status IN ('ACCEPTED','SETTLED'))

if settlement_status IN ('SETTLING','DONE'): 拒绝（3008）
if newBudget > 10000: 拒绝（3015）
if newBudget < oldPaid + newR × (N - acceptedCnt): 拒绝（3014）

# 1) 调高：先补托管，再补差
topup = Σ max(0, newR - reward_paid_rate)   over passed=1
funding = newBudget - oldPaid - TASK_ESCROW.balance
if funding > 0:  POOL → TASK_ESCROW: funding（池不足 3001）；total_amount += funding
if funding < 0:  TASK_ESCROW → POOL: -funding（TASK_REFUND）；refunded_amount += -funding
if topup   > 0:  TASK_ESCROW → USER: topup（逐人 TASK_REPRICE_TOPUP）；
                 paid_base_amount += topup；assignment.base_paid += topup_i；
                 assignment.reward_paid_rate = newR

断言：total_amount - refunded_amount = newBudget
      paid_base_amount + paid_bonus_amount + refunded_amount + TASK_ESCROW.balance = total_amount
      最终 TASK_ESCROW.balance = newBudget - paid_base_amount - paid_bonus_amount
```

> 幂等键：`TASK_REPRICE_TOPUP:{task_id}:{assignment_id}:{task.version}`；降价退款 `TASK_REPRICE_REFUND:{task_id}:{task.version}`。
> 补差计入 `paid_base_amount` 与 `assignment.base_paid`，结算时不得二次发放。
> 调低赏金后 `total_amount` 不变、`refunded_amount` 增加，保证不变式 5 恒成立。

### 6.2 任务发布规则

| 字段 | 规则 |
|---|---|
| 标题 | 必填，2–50 字 |
| 分类 | 必填，从管理员配置的分类中选择；分类为空时提示联系管理员 |
| 描述 | 必填，10–2000 字，纯文本 + 换行 |
| 单人赏金 | **管理员定价**；整数，1 ≤ R ≤ 500（可配置） |
| 名额 | 必填，1 ≤ N ≤ 50 |
| 总额 | 管理员定价时校验 `R × N ≤ 10,000`（硬上限）与池可用余额；教师提交时不冻结 |
| 截止时间 | 必填，必须晚于当前时间至少 1 小时，最长 90 天；编辑延期同样不得超过发布后 90 天 |
| 地点 | 选填，100 字以内 |
| 交付要求 | 选填，500 字以内（告诉学生要交什么） |
| 参考附件 | 选填，最多 3 个文件，单个 ≤ 20MB |
| 联系方式 | 选填，仅**接单成功的学生**可见 |
| 适用年级 | 选填，多选；不填 = 全校可见 **【P1】** |

**发布与定价：** 教师提交任务后进入 `PENDING_REWARD`（待定价），**不进入任务大厅、不冻结积分**。管理员逐单设定赏金并冻结 `R × N` 后才上架；教师不能设置或修改赏金。管理员可事后强制下架，并记录原因。

**待定价规则：**

| 项 | 规则 |
|---|---|
| 学生可见 | ❌（大厅、详情、搜索均不出现） |
| 教师可编辑 | ✅ 内容字段、名额、截止时间 |
| 教师可取消 | ✅ 直接 `CANCELLED`，无资金变动 |
| 管理员操作 | 定价、强制取消；不能代验收 |
| 定价校验 | `deadline_at > NOW(3)`；`1 ≤ R ≤ 500`；`1 ≤ N ≤ 50`；`R × N ≤ 10000`；池余额充足 |
| 提醒 | 发布后 24h、72h 未定价，提醒管理员 |
| 超时 | 不自动取消；已过截止时间的任务定价被拒绝（`3007`），需先延期 |

**代发**：管理员代发时必须指定一位真实教师作为 `teacher_id`（业务归属），`created_by` 记录管理员本人；管理员同时完成定价。只有该归属教师（或管理员代验收）能验收。

**编辑规则：**

| 场景 | 可改字段 |
|---|---|
| `PENDING_REWARD` | 教师可改全部内容字段、名额、截止时间；管理员可定价或强制取消 |
| 无人接单 | 教师可改内容字段、名额、截止时间；管理员可改全部字段与赏金（赏金调整走改价规则） |
| 已有人接单 | 教师可改描述、交付要求、地点、联系方式、适用年级、截止时间（只能延后）；管理员可改赏金（结算完成前，且有人通过后不能调低） |
| `CLOSED` 之后 | 不可编辑 |

编辑必须写 `task_edit_history`，记录修改人、前后值、时间。管理员改赏金还必须写审计 `TASK_REPRICE` 并通知教师与所有活跃接单学生。

**【建议】** 发布页与详情页展示固定提示：「禁止发布代课、代考、代写作业、人肉搜索、骚扰他人等内容，违者封号并移交学校处理。」

### 6.3 接单与违约规则

1. 每名学生**同时进行中**（`CLAIMED` + `SUBMITTED` + `REJECTED`）的任务数默认上限 **5**，可配置。
2. 名额先到先得，必须在**单条条件 UPDATE** 内完成，防超卖（见 §9.4）。
3. 同一学生对同一任务同时只能有一条活跃接单记录；取消后可重新接单，生成新 attempt。
4. **违约判定**：
   - 截止时间到达时仍为 `CLAIMED` → `OVERDUE`；
   - 驳回后到达 `resubmit_deadline` 仍未提交 → `FAILED`；
   - 主动 `WITHDRAWN` → **不计违约**。
5. **违约金**：`penalty = floor(单人赏金 × 违约金比例)`，比例默认 20%（2000 bp），可配置；**无下限、无上限**。赏金 ≤ 4 分时 `floor` 结果为 0，违约零成本，属于已接受风险。
   记录到 `assignment.violation_penalty`，实际扣到 `violation_deducted`，差额即欠分。
6. **扣除顺序（防提现逃罚）：**
   1. 先从学生可用余额扣；
   2. 若不足且存在 `PENDING` 或 `APPROVED`（已通过未发放）的提现，先将其置为 `REJECTED` 并解冻，再扣；
   3. 仍不足则记入 `users.penalty_debt`（欠分），**余额绝不为负**；
   4. 欠分在未来任何积分入账时优先抵扣（`DEBT_OFFSET`），覆盖 `TASK_PAYOUT / TASK_BONUS / TASK_REPRICE_TOPUP / TASK_ARBITRATION / ARBITRATION_PAY / ADMIN_GRANT`。
7. 违约金回流 `POOL`。
8. 违约次数展示在管理员的学生详情页；MVP 不自动限权。
9. **名额释放**：接单进入 `WITHDRAWN / OVERDUE / FAILED / CANCELLED_BY_TEACHER` 时，`filled_count - 1`；若任务为 `FULL` 且尚未截止，自动回到 `RECRUITING`。
10. **驳回与截止后处理**：每笔接单最多驳回 3 次；截止后 14 天内必须处理完 `SUBMITTED`，超过后教师不能再驳回，只能通过或转仲裁。

### 6.4 验收规则

1. 只有任务归属教师可验收；管理员可代验收，但**必须填写理由**。
2. 教师驳回时必须填写驳回理由（5–200 字），学生收到通知。
3. **不做自动验收。**
4. 每笔接单最多驳回 **3 次**；第 4 次只能通过或转管理员仲裁。
5. 教师超过 **3 天**未处理 `SUBMITTED`：系统每天给教师发一次站内提醒（最多 3 次）。
6. 超过 **7 天**未处理：通知管理员，管理员可「代验收」或「强制关闭」。
7. 截止后 **14 天**内必须处理完 `SUBMITTED`；超过后教师不能再驳回，只能通过、管理员代验收或仲裁。
8. 验收通过后，积分**立即**从 `TASK_ESCROW` 划入学生可用余额，并写 `TASK_PAYOUT` 流水；若管理员已改价调高，按 `assignment.reward_paid_rate` 补差（`TASK_REPRICE_TOPUP`）。
9. 任务进入 `SETTLED` 时执行剩余份额再分配（见 §5.2）。

### 6.5 关闭、取消与下架

| 场景 | 处理 | 结算模式 |
|---|---|---|
| `PENDING_REWARD` 教师取消 | 直接 `CANCELLED` + `settlement_status = DONE`，无资金变动；必须填理由 | 无 |
| `PENDING_REWARD` 管理员强制取消 | 直接 `CANCELLED` + `settlement_status = DONE`，无资金变动；必须填理由，通知教师 | 无 |
| 到达截止时间 | 定时任务关闭：`CLAIMED → OVERDUE`（计违约）；`REJECTED` 已过重交窗口 → `FAILED`（计违约）；`SUBMITTED` 保持待验收；任务 → `CLOSED` | `NORMAL` |
| 教师手动关闭（提前结束） | `CLAIMED → CANCELLED_BY_TEACHER`（不计违约）；`REJECTED → CANCELLED_BY_TEACHER`；`SUBMITTED` 保留待验收；任务 → `CLOSED` | `REFUND_ONLY` |
| 管理员强制关闭 | 等同教师手动关闭：停止招募、不判违约、`SUBMITTED` 保留待验收、已通过者照发；任务 → `CLOSED`；必须填理由 | `REFUND_ONLY` |
| 教师取消（截止前） | **仅当不存在 `SUBMITTED` 时允许**；`CLAIMED/REJECTED → CANCELLED_BY_TEACHER`；已通过者 `ACCEPTED → SETTLED`；托管剩余全额退回；任务 → `CANCELLED`（取消事务内立即退款）；必须填取消理由 | 即时退款 |
| 管理员强制取消 | 允许在存在 `SUBMITTED` 时执行；`SUBMITTED` **按通过发放基础分**（不让学生白干），其余 → `CANCELLED_BY_TEACHER`；已通过者 `ACCEPTED → SETTLED`；托管剩余退回；任务 → `CANCELLED`（退款在同一事务内完成）；必须填理由 | 即时退款 |
| 管理员强制下架 | 同「强制取消」，但任务状态为 `OFFLINE`，用于内容违规；`SUBMITTED` 先按通过发放基础分；已通过者保留 `ACCEPTED`；处理完接单学生后立即 `OFFLINE → CLOSED`；必须填理由 | `REFUND_ONLY` |
| 任务 `CLOSED` 后仍有 `SUBMITTED` 未验收 | 任务不结算；超过 7 天走代验收流程；截止后 14 天后教师不能再驳回，管理员可强制裁定 | 保持 `OPEN` |
| 结算后 | 不允许再验收、再提交、再改价、再改判分配；只能走「池 → 学生」补偿 | `DONE` |

> **为什么教师不能取消带待验收提交的任务**：否则教师可一键取消，让学生在截止前提交后白干，且规避违约金与再分配规则。
> **改价与取消互斥**：任务进入 `SETTLING` / `DONE` 后不允许改价；取消事务内也不允许改价。改价必须先于取消/关闭完成。

### 6.6 提现规则（P1）

| 项 | 规则 |
|---|---|
| 最低提现额 | 50 积分 |
| 提现频率 | 每人每月 1 次，用 `period_key = YYYY-MM` 控制 |
| 汇率 | 配置项 `POINT_TO_CASH_RATE`，默认 `0.0000`；**0 表示提现未开放**，管理员改为 > 0 后自动启用 |
| 入口 | 汇率为 0 时学生端**隐藏提现入口**；`POST /withdrawals` 返回 `3012` |
| 额度归属 | 按**申请月**计（Asia/Shanghai）；`PENDING / APPROVED / PAID` 均占当月额度，驳回/撤回释放 |
| 申请时 | 可用 → 冻结，写 `WITHDRAW_FREEZE`；`cash_amount` 与 `rate` 做快照 |
| 审批人 | 管理员 |
| 发放 | 纯线下现金，系统记录「已发放」+ 发放人 + 时间 + 备注 |
| 驳回 | 冻结 → 可用，写 `WITHDRAW_REFUND`，需填理由 |
| 学生撤回 | 待审批状态下可主动撤回，等同驳回 |
| 现金上限 | **【待校方】** 单次 500 元、每月 500 元（提现启用前确认） |
| 未成年人 | **【风险】** 现金发放给未成年学生需学校明确授权与监护人知情，见 §11.3 |

> **不支持「只登记不审批」模式。** 提现必须走完整状态机：`PENDING → APPROVED → PAID` 或 `PENDING → REJECTED`；违约处理允许 `APPROVED → REJECTED`（解冻回可用），必须记 `WITHDRAW_REFUND` 与审计。
> **默认关闭**：MVP 与 P1 交付时汇率均为 0，提现代码与表结构保留，校方确认现金规则后再改配置启用。

### 6.7 通知规则

**必做（P0）：站内通知。**
顶部铃铛 + 未读数；通知列表可标记已读；通知带 `dedupe_key` 防重复。

| 事件 | 接收人 |
|---|---|
| 任务待定价 | 全体管理员 |
| 定价完成 | 归属教师 |
| 改价通知 | 归属教师 + 所有活跃接单学生 |
| 待定价超时（24h / 72h） | 全体管理员 |
| 待定价任务被取消 | 归属教师 + 全体管理员 |
| 定价失败（池不足 / 已过截止） | 操作管理员 + 归属教师 |
| 任务被接单 | 教师 |
| 任务名额已满 | 教师 |
| 提交待验收 | 教师 |
| 验收通过 | 学生 |
| 验收被驳回（含理由） | 学生 |
| 违约扣分 / 欠分 | 学生 |
| 任务即将截止（前 24h，仍有空位） | 教师 |
| 教师超 3 天未验收（每日提醒，最多 3 次） | 教师 |
| 超 7 天未验收 / 截止后超 14 天 | 管理员 |
| 任务取消 / 下架 | 所有接单学生 |
| 结算完成 | 教师 + 所有参与学生 |
| 提现提交 | 管理员 |
| 提现状态变更 | 学生 |
| 仲裁发起 / 裁定 | 双方 + 管理员 |
| 管理员代验收 / 强制下架 / 强制关闭 | 教师 |
| 系统公告 | 全体 |

**选做（P1）：邮件通知。** **默认关闭。** 管理员配置 SMTP 后，仅对教师/管理员事件发送邮件（学生邮箱多为空）；未配置则只发站内。邮件通过 outbox 异步发送，失败重试 3 次。

### 6.8 留言规则（P1）

- 任务详情页底部留言区，按时间正序，支持一层回复。
- **登录用户均可查看**；仅「任务归属教师、已接单学生、管理员」可发言。
- 纯文本，1–500 字，禁止附件。
- 管理员可删除留言（软删除，保留审计）。
- **P1 之前**：任务详情页不显示留言区，避免「有入口无功能」。

### 6.9 举报与内容红线（P1）

- 禁止：代课、代考、代写作业/论文、人肉搜索、骚扰、违法交易、涉及金钱借贷。
- 处理：管理员可强制下架任务、删除留言、封禁账号；均需填理由并记审计。
- 提供「举报任务」入口（学生/教师），管理员在后台处理。
- MVP 仅做**关键词提示 + 人工事后处理**，不做自动内容审核。
- 账号连续 5 次密码错误锁定 15 分钟。

---

## 7. 功能需求清单

### 7.1 账号与认证（P0）

| ID | 功能 | 描述 | 优先级 |
|---|---|---|---|
| AUTH-01 | 登录 | 学生：学号 + 密码本地登录；教师/管理员：统一身份认证（OIDC）。失败提示统一为「账号或密码错误」，不泄露账号存在性 | P0 |
| AUTH-02 | 首次登录强制改密 | 本地学生/兜底管理员初始密码登录后，未改密前只能访问改密页；SSO 用户恒为不需要 | P0 |
| AUTH-03 | 修改密码 | 仅本地学生/兜底管理员；需输入旧密码；新密码 ≥ 8 位，含字母和数字 | P0 |
| AUTH-04 | 退出登录 | 撤销站点 `sid` 会话、清 Cookie，并跳转 Keycloak end-session（SSO 用户） | P0 |
| AUTH-05 | 管理员重置密码 | 仅本地学生/兜底管理员；生成新初始密码，只展示一次，可下载 CSV；下次登录强制改密 | P0 |
| AUTH-06 | 账号禁用 | 禁用后**下一次请求**即失效（校验 `token_version`） | P0 |
| AUTH-07 | 会话保持 | 学生本地会话 7 天；教师/管理员 SSO 应用会话 ≤30 分钟；管理员 break-glass 固定 30 分钟 | P1 |
| AUTH-08 | 统一认证 JIT | 校验 ID token 的 `sub`（= person_id）后查找本地用户；不存在则自动建号，不按用户名/手机号匹配，不开放站点注册 | P0 |
| AUTH-09 | `sso_access` 名单准入 | Keycloak 只认证；站点按 `sub` 查本地 `sso_access` 名单：不存在或状态非 `ACTIVE` → 403「未开通任务平台」；角色取名单 `role`（`TEACHER`/`ADMIN`）；名单/本地角色不一致时下次登录同步（仅 ACTIVE 账号）、`token_version`+1 并写审计。**本地 `users.status=DISABLED` 是粘性的**：登录不自动恢复（403 `account_disabled`），唯一恢复入口是管理员把名单改回 `ACTIVE`（同事务恢复账号、`token_version`+1、撤销旧会话）。管理端提供名单维护接口与页面（`/api/v1/admin/sso-access`，仅 ADMIN，操作原因必填） | P0 |
| AUTH-10 | 管理员踢出该用户全部会话 | 管理员（仅 ADMIN）可对任一用户发起「踢出全部会话」：站点查该用户全部 active `sso_sessions` 后**逐 sid 调 Keycloak 动作 B**（`DELETE /admin/realms/{realm}/sessions/{sid}`；404 = 会话已消失，计成功），随后在事务内本地撤销全部 `sso_sessions`、`token_version`+1、写审计（`USER_REVOKE_SESSIONS`，`after.sids` 仅存前 8 位脱敏）。Keycloak 侧部分失败时返回 `partial=true`（不谎报全部成功），本地撤销不受影响。**不走动作 A**：Keycloak 26.0.7 在同一用户多会话时动作 A 的 backchannel logout 只投 1 个、其余丢失且无重试（dev/H2 与 prod/MySQL 均复现，4A `Keycloak联调记录 §2.6`）。Admin API 凭据使用独立 service account client `sasu-task-system-admin`（view-users + manage-users，与 OIDC 登录 client 分离），`SASU_SSO_ADMIN_BASE_URL/CLIENT_ID/CLIENT_SECRET` 未配置时接口 fail closed（403，不做本地撤销） | P0 |
| INIT-01 | 初始化数据 | 预置 6 个任务分类 + §17 全部默认参数 | P0 |

**字段（最小集）：**

| 字段 | 学生 | 教师 | 管理员 |
|---|---|---|---|
| 姓名 | 必填 | 必填 | 必填 |
| 学号 / 工号 | 必填（登录名） | —（`username` = person_id UUID） | —（`username` = person_id UUID） |
| `sasu_person_id` | — | 必填（唯一，来自 ID token `sub`） | 必填（唯一，来自 ID token `sub`） |
| 密码哈希 | 必填 | 随机不可用哈希（不走本地密码） | 随机不可用哈希；break-glass 账号除外 |
| 角色 | STUDENT | TEACHER | ADMIN |
| 班级 / 部门 | 选填 | 选填 | 选填 |
| 邮箱 | 选填 | 选填 | 选填 |
| 状态 | 启用/禁用 | 启用/禁用 | 启用/禁用 |
| 首登需改密 | 是/否 | 否 | 否（本地兜底账号按初始密码策略） |

> **隐私原则**：不采集手机号、身份证号、住址、照片。邮箱仅用于通知，不对外展示。

### 7.2 教师端（P0/P1）

| ID | 功能 | 描述 | 优先级 |
|---|---|---|---|
| T-01 | 提交任务 | 表单见 §6.2；发布前预览；提交后进入 `PENDING_REWARD`，不划转托管 | P0 |
| T-02 | 我的任务列表 | 按状态筛选：待定价/招募中/已满/待验收/已结束/已取消 | P0 |
| T-03 | 任务详情（教师视角） | 赏金、名额、接单学生列表、每人状态、提交内容 | P0 |
| T-04 | 验收 / 驳回 | 通过即发分；驳回必填理由；最多驳回 3 次 | P0 |
| T-05 | 关闭任务 | 二次确认 + 必填原因 | P0 |
| T-06 | 取消任务 | 仅无待验收提交时可用；必填原因 | P0 |
| T-07 | 编辑任务 | 按 §6.2 编辑规则；不能改赏金；写修改历史 | P0 |
| T-08 | 查看交付物 | 在线预览图片/PDF；其他类型下载 | P0 |
| T-09 | 发起仲裁 | 对恶意提交/失联学生发起 | P1 |
| T-10 | 留言 | 在任务详情页发言 | P1 |
| T-11 | 我的统计 | 发布数、完成数、发放积分总额、参与人数 | P1 |
| T-12 | 任务模板 / 复制发布 | 基于历史任务快速再发 | P2 |

### 7.3 学生端（P0/P1）

| ID | 功能 | 描述 | 优先级 |
|---|---|---|---|
| S-01 | 任务大厅 | 卡片/列表；筛选：分类、状态、赏金区间、截止时间；排序：最新/即将截止/赏金最高；关键词搜索；分页 | P0 |
| S-02 | 任务详情 | 标题、教师、分类、赏金、剩余名额、截止倒计时、描述、交付要求、附件 | P0 |
| S-03 | 接单 | 校验名额、并发上限（5）；成功后剩余名额 -1（`filled_count +1`），教师收到通知 | P0 |
| S-04 | 取消接单 | 截止前可取消；二次确认并提示不计违约 | P0 |
| S-05 | 提交交付物 | 文字（必填，10–1000 字）+ 文件（选填，最多 5 个，单个 ≤ 20MB） | P0 |
| S-06 | 我的任务 | 进行中 / 待验收 / 已完成 / 未通过 / 已取消 | P0 |
| S-07 | 积分余额与流水 | 可用余额、冻结中、欠分、累计获得；流水含类型、金额、关联任务、时间、余额快照 | P0 |
| S-08 | 站内通知 | 铃铛 + 列表 + 未读数 + 全部已读 | P0 |
| S-09 | 申请提现 | 输入金额、展示预计现金、提交后冻结；汇率为 0 时入口隐藏 | P1 |
| S-10 | 提现记录 / 撤回 | 状态：待审批/待发放/已发放/已驳回；待审批可撤回 | P1 |
| S-11 | 个人资料 | 查看姓名、学号、班级；可改密码、邮箱 | P1 |
| S-12 | 任务留言 | 参与者可发言 | P1 |
| S-13 | 发起仲裁 | 对验收不公/教师失联发起 | P1 |
| S-14 | 举报任务 | 举报红线内容 | P1 |

### 7.4 管理端（P0/P1）

| ID | 模块 | 功能 | 优先级 |
|---|---|---|---|
| AD-01 | 仪表盘 | 待办：待定价任务、待审批提现、待仲裁、超 7 天未验收、异常账号、对账告警 | P1 |
| AD-02 | 用户管理 | 列表/搜索/筛选；新建；编辑；禁用/启用；重置密码；改角色 | P0 |
| AD-03 | Excel 导入 | 下载模板；上传解析；逐行校验；预览确认；失败行报告；重复学号跳过 | P0 |
| AD-04 | Excel 导出 | 用户列表、任务列表、积分流水、提现记录 | P1 |
| AD-05 | 积分池 | 查看余额、累计发行、托管中、已发放、已兑现金；充值；调整（必填原因） | P0 |
| AD-06 | 积分流水 | 全量流水，按类型/用户/任务/时间筛选 | P0 |
| AD-07 | 积分对账 | 运行 §9.3 不变式，返回异常明细 | P0 |
| AD-08 | 提现审批 | 待审批列表；通过/驳回；标记已发放 | P1 |
| AD-09 | 任务管理 | 全量任务（含待定价）；定价；改价；代发；强制下架；强制关闭；强制取消；代验收（填理由） | P0 |
| AD-10 | 纠纷仲裁 | 查看双方陈述与凭证；裁定：全额发放/部分发放/驳回；生成流水 | P1 |
| AD-11 | 统计报表 | 任务数、完成率、参与人数、积分发放、按教师/班级/分类维度 | P1 |
| AD-12 | 公告管理 | 发布/编辑/下线公告，首页展示 | P1 |
| AD-13 | 分类管理 | 增删改任务分类，排序 | P0 |
| AD-14 | 系统配置 | 赏金/总额上限、名额上限、并发上限、违约金比例、驳回次数、截止后时限、提现门槛/频率/汇率/现金上限、提醒天数、待定价提醒、SMTP；完整清单见决策记录 §8 | P0（最小集）/ P1（完整） |
| AD-15 | 审计日志 | 10 类关键操作全部记录；可筛选导出 | P0（记录）/ P1（筛选导出） |
| AD-16 | 举报处理 | 举报列表、下架任务、封禁账号 | P1 |
| AD-17 | 账号批量禁用 | 按导入批次/班级禁用 | P2 |

**Excel 导入规则：**

- 模板列：`姓名*`、`学号/工号*`、`角色*`、`班级/部门`、`邮箱`
- 角色取值：`学生` / `教师` / `管理员`
- 学号/工号重复：跳过该行并在失败报告中说明
- 初始密码：系统生成 10 位随机密码，导入完成后**仅展示一次**，可下载 CSV
- 导入在事务内分批执行，失败行不影响成功行
- 导入结果写审计日志

**审计日志必须记录的动作（全部 P0）：**

- 积分池充值 / 调整
- 管理员给学生发放 / 扣减积分
- 任务提交（待定价）、管理员定价、改价 / 补差、发布（托管划转）、编辑、取消（退回）、下架、强制关闭、结算
- 验收 / 驳回 / 代验收
- 违约扣分 / 欠分抵扣
- 提现审批 / 驳回 / 撤回 / 标记发放
- 账号创建 / 导入 / 禁用 / 重置密码 / 改角色
- 仲裁裁定
- 强制下架 / 删除留言 / 封禁
- 系统配置修改
- 举报处理

**审计字段：** 操作人、角色、动作、目标类型、目标 ID、变更前、变更后、原因/备注、IP、User-Agent、`request_id`、时间。

### 7.5 公共页面

| ID | 页面 | 说明 | 优先级 |
|---|---|---|---|
| C-01 | 首页 | 公告 + 进行中任务 + 我的待办（按角色） | P0 |
| C-02 | 登录页 | 学校标识 + 统一身份认证主按钮 + 可折叠学生登录；管理员应急入口独立 | P0 |
| C-03 | 403 / 404 | 友好提示 + 返回首页 | P0 |
| C-04 | 帮助页 | 规则说明、常见问题、红线提示 | P1 |

---

## 8. 页面与交互清单

### 8.1 学生端

| 页面 | 路由 | 关键元素 |
|---|---|---|
| 登录 | `/login` | 主按钮「统一身份认证登录」；学生表单折叠为「学生登录」；管理员 break-glass 走 `/login?mode=admin`，默认页不展示 |
| 首页 | `/` | 公告、进行中任务、我的待办、积分卡片 |
| 任务大厅 | `/tasks` | 筛选栏、任务卡片、分页 |
| 任务详情 | `/tasks/:id` | 赏金、名额、倒计时、描述、交付要求、附件、接单按钮；P1 显示留言 |
| 我的任务 | `/my/tasks` | Tab：进行中/待验收/已完成/未通过/已取消 |
| 任务执行 | `/my/tasks/:id` | 状态时间线、提交表单、驳回理由、重交倒计时 |
| 我的积分 | `/points` | 可用、冻结、欠分、累计、流水表 |
| 提现 | `/withdraw` | 可提金额、输入金额、预计现金、记录列表；`POINT_TO_CASH_RATE = 0` 时隐藏入口与导航 |
| 通知 | `/notifications` | 未读/全部、标记已读 |
| 个人中心 | `/profile` | 资料、邮箱；改密仅本地学生/兜底管理员可见 |
| 仲裁 | `/my/disputes` | 发起、进度、结果 |

### 8.2 教师端

| 页面 | 路由 | 关键元素 |
|---|---|---|
| 首页 | `/` | 我的任务概览、待验收数量、积分发放统计 |
| 发布任务 | `/tasks/new` | 表单（**无赏金输入**）+ 提示「赏金由管理员设定」+ 预览；提交后进入待定价 |
| 我的任务 | `/teacher/tasks` | 状态 Tab（含待定价）、搜索 |
| 任务管理 | `/teacher/tasks/:id` | 赏金、接单学生表、提交内容、验收/驳回、关闭/取消、编辑、留言 |
| 我的统计 | `/teacher/stats` | 发布数、完成率、积分、参与人数 |
| 仲裁 | `/teacher/disputes` | 发起、进度、结果 |

### 8.3 管理端

| 页面 | 路由 | 关键元素 |
|---|---|---|
| 仪表盘 | `/admin` | 待办卡片、关键指标、对账告警 |
| 用户管理 | `/admin/users` | 表格、筛选、新建、导入、导出、重置密码、禁用 |
| 积分池 | `/admin/points` | 余额、托管、充值/调整、流水、对账 |
| 提现审批 | `/admin/withdrawals` | 待审批表格、详情抽屉、通过/驳回/已发放 |
| 任务管理 | `/admin/tasks` | 全量表格（含「待定价」Tab）、定价弹窗、改价、代发、下架、关闭、代验收、结算预览 |
| 纠纷仲裁 | `/admin/disputes` | 列表、双方陈述、凭证、裁定表单 |
| 统计报表 | `/admin/stats` | 图表 + 表格 + 导出 |
| 公告 | `/admin/announcements` | CRUD |
| 分类 | `/admin/categories` | CRUD + 排序 |
| 配置 | `/admin/settings` | 业务参数 + SMTP |
| 审计日志 | `/admin/audit` | 表格 + 筛选 + 导出 |
| 举报 | `/admin/reports` | 列表 + 处理 |

### 8.4 关键交互细节

1. **发布任务的金额校验**：教师端不显示赏金/总额；管理员定价弹窗实时显示 `R × N`、`定价后池余额`，超过 10,000 或池余额不足时按钮置灰并提示原因。
2. **接单并发**：数据库条件 UPDATE；失败提示「名额已被抢完」。
3. **提交后不可编辑**：已提交内容在教师处理前不可修改；驳回后可重新提交，保留历史版本。
4. **截止倒计时**：详情页显示「剩余 2 天 3 小时」；< 24h 标红。
5. **空状态**：所有列表提供空状态文案与引导按钮。
6. **二次确认**：取消接单、关闭任务、取消任务（**必填原因**）、下架（**必填原因**）、驳回、改价（**必填原因**）、禁用账号、提现提交。
7. **移动端**：任务卡片单列，底部固定「接单/提交」操作栏。
8. **幂等**：所有提交按钮点击后立即禁用；金额/状态命令携带 `Idempotency-Key`。
9. **待定价不可见**：`PENDING_REWARD` 任务不出现在大厅、搜索、首页推荐；学生直接访问详情返回 `3005`。
10. **改价通知**：管理员改价后，教师与所有活跃接单学生收到站内通知；调高时已通过者收到补差流水。
11. **提现入口**：`POINT_TO_CASH_RATE = 0` 时学生端不显示提现入口、提现卡片与相关通知。

---

## 9. 数据模型

> 数据库：MySQL 8.0（utf8mb4）。**积分一律 `INT`，现金 `DECIMAL(10,2)`，汇率 `DECIMAL(10,4)`。**
> 账本类表（`point_transactions`、`point_legs`、`audit_logs`）**只追加、不修改、不删除**，不加 `deleted_at`。

### 9.1 表清单

| 表 | 说明 |
|---|---|
| `users` | 用户（学生/教师/管理员） |
| `login_attempts` | 登录失败记录 |
| `import_batches` / `import_errors` | Excel 导入批次与失败行 |
| `task_categories` | 任务分类 |
| `tasks` | 任务 |
| `task_attachments` | 教师发布的参考附件 |
| `task_assignments` | 接单尝试（一次尝试一行） |
| `task_events` / `assignment_events` | 任务/接单状态时间线 |
| `task_edit_history` | 任务编辑历史 |
| `submissions` | 提交记录（多版本） |
| `submission_files` | 提交附件关联 |
| `reviews` | 验收/驳回记录 |
| `comments` | 任务留言 |
| `point_accounts` | 账户（POOL / TASK_ESCROW / USER / SYS_ISSUE / SYS_CASHOUT） |
| `point_transactions` | 交易头（类型、业务键、操作人） |
| `point_legs` | 交易分录（账户、桶、正负金额），每笔交易求和为 0 |
| `withdrawals` | 提现申请 |
| `disputes` / `dispute_evidence` | 纠纷与证据 |
| `notifications` | 站内通知 |
| `announcements` | 公告 |
| `reports` | 举报 |
| `settlement_batches` / `task_settlements` | 结算批次与快照 |
| `files` | 统一文件元数据（权限、哈希、存储键） |
| `system_configs` | 系统配置 |
| `audit_logs` | 审计日志 |
| `job_runs` / `job_locks` | 定时任务执行与锁 |
| `outbox` | 邮件/通知异步发送 |

### 9.2 关键表字段

**users**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| username | VARCHAR(32) UNIQUE | 学号/工号 |
| name | VARCHAR(32) | 姓名 |
| role | ENUM | STUDENT/TEACHER/ADMIN |
| class_name | VARCHAR(64) NULL | 班级/部门 |
| email | VARCHAR(128) NULL | 通知用 |
| password_hash | VARCHAR(255) | Argon2id / bcrypt |
| must_change_password | TINYINT | 1 = 首登需改密 |
| status | ENUM | ACTIVE/DISABLED |
| token_version | INT DEFAULT 0 | 禁用/改密时 +1，旧 token 立即失效 |
| last_login_at | DATETIME NULL | |
| violation_count | INT DEFAULT 0 | 违约次数 |
| penalty_debt | INT DEFAULT 0 | 欠分（未来收益抵扣） |
| disabled_reason | VARCHAR(255) NULL | |
| version | INT DEFAULT 0 | 乐观锁 |

**tasks**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| teacher_id | BIGINT FK | 业务归属教师（代发时必填） |
| created_by | BIGINT FK | 实际操作人（教师或管理员） |
| category_id | BIGINT FK | |
| title | VARCHAR(50) | |
| description | TEXT | |
| requirement | TEXT NULL | 交付要求 |
| location | VARCHAR(100) NULL | |
| contact_info | VARCHAR(200) NULL | 仅接单者可见 |
| reward_per_person | INT NULL | 单人赏金；`PENDING_REWARD` 时为 NULL |
| headcount | INT | 名额 |
| total_amount | INT DEFAULT 0 | **累计划入托管额**，只增不减 |
| filled_count | INT DEFAULT 0 | 当前占用的活跃名额 |
| accepted_count | INT DEFAULT 0 | 已通过人数 |
| paid_base_amount | INT DEFAULT 0 | 已发基础分（含改价补差） |
| paid_bonus_amount | INT DEFAULT 0 | 已发再分配分 |
| refunded_amount | INT DEFAULT 0 | **累计退回池金额**（含降价退款、结算/取消退款） |
| status | ENUM | PENDING_REWARD/RECRUITING/FULL/OFFLINE/CLOSED/SETTLED/CANCELLED |
| settlement_status | ENUM | OPEN/SETTLING/DONE |
| settlement_mode | ENUM | NORMAL/REFUND_ONLY |
| cancel_type | ENUM NULL | TEACHER/ADMIN |
| cancel_reason | VARCHAR(255) NULL | |
| priced_at / priced_by | DATETIME NULL / BIGINT NULL | 管理员定价时间与操作人 |
| deadline_at | DATETIME | |
| closed_at / settled_at | DATETIME NULL | |
| target_grades | JSON NULL | 适用年级 |
| version | INT DEFAULT 0 | 乐观锁 |
| created_at / updated_at | DATETIME | |

约束与索引：

```sql
-- 待定价：无赏金、无托管、无退款；定价后：累计划入额不得低于当前预算
CHECK (
  (reward_per_person IS NULL AND total_amount = 0 AND refunded_amount = 0)
  OR (reward_per_person >= 1 AND total_amount >= reward_per_person * headcount)
)
-- 托管余额不得为负；累计退款不得超过累计划入
CHECK (total_amount - refunded_amount >= 0)
CHECK (refunded_amount >= 0)
CHECK (filled_count BETWEEN 0 AND headcount)
KEY idx_status_deadline (status, deadline_at)
KEY idx_teacher_status (teacher_id, status)
KEY idx_pending (status, created_at)
```

> **为什么 CHECK 不写 `total_amount - refunded_amount = R × N`**：`refunded_amount` 同时包含降价退款与结算退款。结算退款后该等式会变成「已发放总额」，写进 CHECK 会导致结算事务失败。等式只在**定价后到结算前**成立，由应用层断言 + 对账巡检校验。
> 行级恒等式（永远成立）：`total_amount = paid_base_amount + paid_bonus_amount + refunded_amount + TASK_ESCROW.balance`。

**settlement_batches**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| task_id | BIGINT UNIQUE | 一个任务只能有一个结算批次 |
| status | ENUM | RUNNING/DONE/FAILED |
| accepted_count | INT | 通过人数 |
| base_amount | INT | 结算时已发基础分总额 |
| bonus_amount | INT | 本次再分配总额 |
| refund_amount | INT | 本次退回池金额 |
| started_at / finished_at | DATETIME | |
| error | VARCHAR(500) NULL | 失败原因 |

**task_settlements**（结算快照，审计复现）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| batch_id | BIGINT FK | |
| task_id | BIGINT FK | |
| assignment_id | BIGINT NULL | 退流行可为 NULL |
| kind | ENUM | BASE/BONUS/REFUND |
| amount | INT | |
| remainder_rank | INT NULL | 余数分配顺序（0 表示不参与） |
| created_at | DATETIME | |

**task_assignments**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| task_id | BIGINT FK | |
| student_id | BIGINT FK | |
| attempt_no | INT | 第几次接单（从 1 开始） |
| status | ENUM | CLAIMED/SUBMITTED/ACCEPTED/REJECTED/FAILED/OVERDUE/WITHDRAWN/CANCELLED_BY_TEACHER/SETTLED |
| claimed_at | DATETIME | |
| accepted_at | DATETIME NULL | 验收通过时间（余数排序用） |
| withdrawn_at / failed_at / overdue_at | DATETIME NULL | |
| resubmit_deadline | DATETIME NULL | 驳回后重交截止 |
| reject_count | INT DEFAULT 0 | |
| base_paid | INT DEFAULT 0 | 已发基础分（含改价补差） |
| reward_paid_rate | INT NULL | 实际发放时采用的单人赏金（补差与审计用） |
| bonus_paid | INT DEFAULT 0 | 已发再分配分 |
| passed | TINYINT DEFAULT 0 | 是否通过（含仲裁改判） |
| is_violation | TINYINT DEFAULT 0 | |
| violation_penalty | INT DEFAULT 0 | 应扣违约金 |
| violation_deducted | INT DEFAULT 0 | 实际已扣（含事后欠分抵扣） |
| active_flag | TINYINT GENERATED | 活跃记录唯一约束 |
| version | INT DEFAULT 0 | 乐观锁 |

```sql
UNIQUE KEY uk_attempt (task_id, student_id, attempt_no)
UNIQUE KEY uk_active  (task_id, student_id, active_flag)
CHECK (base_paid >= 0 AND bonus_paid >= 0)
```

**submissions**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| assignment_id | BIGINT FK | |
| version | INT | 第几次提交 |
| content | TEXT | 文字说明 |
| status | ENUM | PENDING/ACCEPTED/REJECTED |
| submitted_at | DATETIME | |
| reviewed_at | DATETIME NULL | |

```sql
UNIQUE KEY uk_submission_version (assignment_id, version)
```

**reviews**（验收的唯一事实来源，`submissions.status` 仅作冗余展示）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| submission_id | BIGINT FK | |
| assignment_id | BIGINT FK | |
| reviewer_id | BIGINT FK | |
| decision | ENUM | ACCEPT/REJECT |
| reason | VARCHAR(200) NULL | 驳回/代验收必填 |
| is_proxy | TINYINT | 是否代验收 |
| created_at | DATETIME | |

**point_accounts**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| account_key | VARCHAR(64) UNIQUE | `POOL` / `TASK:123` / `USER:456` / `SYS_ISSUE` / `SYS_CASHOUT` |
| owner_type | ENUM | POOL/TASK_ESCROW/USER/SYS_ISSUE/SYS_CASHOUT |
| owner_id | BIGINT NULL | POOL/SYS 时为 NULL |
| balance | INT DEFAULT 0 | 可用余额 |
| frozen | INT DEFAULT 0 | 提现冻结（仅 USER 使用） |
| total_in | INT DEFAULT 0 | 累计流入（统计用） |
| total_out | INT DEFAULT 0 | 累计流出（统计用） |

```sql
CHECK (
  (owner_type = 'SYS_ISSUE' AND balance <= 0 AND frozen = 0)
  OR (owner_type <> 'SYS_ISSUE' AND balance >= 0 AND frozen >= 0)
)
UNIQUE KEY uk_account_key (account_key)
```

> `SYS_ISSUE` 的 `balance` 为负数（发行总量的相反数），是唯一允许负余额的系统发行账户；`SYS_CASHOUT` 为正数（已兑现金额）。二者保证全系统求和为 0。

**point_transactions**（交易头）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| type | ENUM | 见 §9.2.1 |
| biz_key | VARCHAR(128) UNIQUE | 业务幂等键，如 `TASK_PAYOUT:assignment:88` |
| task_id / assignment_id / withdrawal_id / dispute_id | BIGINT NULL | 关联业务 |
| operator_id | BIGINT NULL | 操作人（系统任务为 NULL） |
| reason | VARCHAR(255) NULL | |
| request_id | VARCHAR(64) NULL | 链路追踪 |
| created_at | DATETIME | |

**point_legs**（分录，每笔交易至少 2 条，`SUM(delta) = 0`）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| transaction_id | BIGINT FK | |
| account_id | BIGINT FK | |
| bucket | ENUM | AVAILABLE/FROZEN |
| delta | INT | 正负均可 |
| balance_after | INT | 该账户该桶的余额快照 |

索引：`(account_id, bucket, id)`、`(transaction_id)`。

#### 9.2.1 交易类型与分录模板

| 类型 | 借方（-） | 贷方（+） | 说明 |
|---|---|---|---|
| `POOL_TOPUP` | `SYS_ISSUE` AVAILABLE | `POOL` AVAILABLE | 管理员充值 |
| `POOL_ADJUST_DOWN` | `POOL` AVAILABLE | `SYS_ISSUE` AVAILABLE | 管理员调减 |
| `ADMIN_GRANT` | `POOL` AVAILABLE | `USER:{uid}` AVAILABLE | 管理员给学生发放/奖励 |
| `ADMIN_DEDUCT` | `USER:{uid}` AVAILABLE | `POOL` AVAILABLE | 管理员扣减学生积分（必填原因） |
| `TASK_FREEZE` | `POOL` AVAILABLE | `TASK:{id}` AVAILABLE | 管理员定价（冻结任务预算） |
| `TASK_PAYOUT` | `TASK:{id}` AVAILABLE | `USER:{uid}` AVAILABLE | 验收通过发基础分 |
| `TASK_REPRICE_TOPUP` | `TASK:{id}` AVAILABLE | `USER:{uid}` AVAILABLE | 改价调高补差 |
| `TASK_ARBITRATION` | `TASK:{id}` AVAILABLE | `USER:{uid}` AVAILABLE | 结算前仲裁部分/全额发放 |
| `TASK_BONUS` | `TASK:{id}` AVAILABLE | `USER:{uid}` AVAILABLE | 结算再分配 |
| `TASK_REFUND` | `TASK:{id}` AVAILABLE | `POOL` AVAILABLE | 结算/取消/降价退回 |
| `VIOLATION_DEDUCT` | `USER:{uid}` AVAILABLE | `POOL` AVAILABLE | 违约金 |
| `DEBT_OFFSET` | `USER:{uid}` AVAILABLE | `POOL` AVAILABLE | 欠分抵扣（从学生入账后扣回） |
| `WITHDRAW_FREEZE` | `USER:{uid}` AVAILABLE | `USER:{uid}` FROZEN | 申请提现 |
| `WITHDRAW_REFUND` | `USER:{uid}` FROZEN | `USER:{uid}` AVAILABLE | 驳回/撤回 |
| `WITHDRAW_PAID` | `USER:{uid}` FROZEN | `SYS_CASHOUT` AVAILABLE | 线下发放 |
| `ARBITRATION_PAY` | `POOL` AVAILABLE | `USER:{uid}` AVAILABLE | 仲裁补偿（结算后） |

> **欠分抵扣示例**：学生应得 100，欠分 20。先记 `TASK_PAYOUT`：`TASK_ESCROW -100`、`USER +100`；再记 `DEBT_OFFSET`：`USER -20`、`POOL +20`。学生净得 80，`penalty_debt` 归零，两笔交易各自分录求和为 0。
> 若欠分来自多笔违约，按 `assignment.id` FIFO 分摊抵扣，并逐笔回写 `violation_deducted`；`DEBT_OFFSET.biz_key = DEBT_OFFSET:{来源入账交易id}`。
> **改价流水幂等**：`TASK_REPRICE_TOPUP.biz_key = TASK_REPRICE_TOPUP:{task_id}:{assignment_id}:{task.version}`；降价退款复用 `TASK_REFUND`，`biz_key = TASK_REPRICE_REFUND:{task_id}:{task.version}`。补差后回写 `assignment.base_paid`、`assignment.reward_paid_rate`、`tasks.paid_base_amount`。

**withdrawals**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| student_id | BIGINT FK | |
| points | INT | 申请积分 |
| cash_amount | DECIMAL(10,2) | 按汇率计算，快照 |
| rate | DECIMAL(10,4) | 申请时汇率快照 |
| period_key | CHAR(7) | `YYYY-MM`，频率控制 |
| status | ENUM | PENDING/APPROVED/PAID/REJECTED/WITHDRAWN |
| active_flag | TINYINT GENERATED | 同一学生同时只有一条 PENDING/APPROVED |
| applied_at / reviewed_at / paid_at | DATETIME | |
| reviewed_by / paid_by | BIGINT NULL | |
| reject_reason / pay_note | VARCHAR(255) NULL | |
| freeze_tx_id / payout_tx_id | BIGINT NULL | 关联流水 |
| version | INT DEFAULT 0 | |

```sql
UNIQUE KEY uk_active_withdrawal (student_id, active_flag)
-- 频率控制：在事务内 COUNT(status IN ('PENDING','APPROVED','PAID') AND period_key=申请月)
-- PENDING/APPROVED/PAID 均占当月额度；驳回/撤回释放。
```

> `period_key` 取**申请月**（Asia/Shanghai），跨月发放不改归属。必须用 `PENDING/APPROVED/PAID` 记录做应用层校验，不能用 `(student_id, period_key)` 唯一键，否则被驳回后无法再次申请。

**disputes**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| task_id / assignment_id | BIGINT FK | |
| initiator_id | BIGINT FK | |
| initiator_role | ENUM | STUDENT/TEACHER |
| respondent_id | BIGINT FK | |
| reason | TEXT | |
| status | ENUM | OPEN/RESOLVED/REJECTED |
| decision | ENUM NULL | PAY_FULL/PAY_PARTIAL/REJECT |
| pay_points | INT NULL | 部分发放的具体积分 |
| resolution_note | TEXT NULL | |
| resolution_tx_id | BIGINT NULL | |
| resolved_by / resolved_at | BIGINT/DATETIME | |
| created_at | DATETIME | |

**notifications**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| user_id | BIGINT FK | |
| type | VARCHAR(32) | |
| title / body | VARCHAR(255)/TEXT | |
| payload | JSON NULL | 跳转参数 |
| read_at | DATETIME NULL | |
| dedupe_key | VARCHAR(128) UNIQUE | 防重复 |
| created_at | DATETIME | |

**files**（统一文件元数据）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| storage_key | VARCHAR(255) UNIQUE | 磁盘相对路径 |
| original_name | VARCHAR(255) | |
| mime | VARCHAR(128) | |
| size_bytes | BIGINT | |
| sha256 | CHAR(64) | |
| uploader_id | BIGINT | |
| visibility | ENUM | TASK_PUBLIC/TASK_PARTICIPANT/SUBMISSION_OWNER/DISPUTE_PARTY/ADMIN_ONLY |
| ref_type / ref_id | VARCHAR/BIGINT | 关联对象 |
| scan_status | ENUM | PENDING/CLEAN/FAILED |
| created_at | DATETIME | |

**audit_logs**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| actor_id / actor_role | BIGINT/ENUM | |
| action | VARCHAR(64) | 如 `TASK_OFFLINE` |
| target_type / target_id | VARCHAR(32)/BIGINT | |
| before / after | JSON NULL | |
| reason | VARCHAR(255) NULL | |
| ip / user_agent | VARCHAR(64)/VARCHAR(255) | |
| request_id | VARCHAR(64) | 串联同一次操作的多条日志 |
| created_at | DATETIME | |

### 9.3 账务不变式（必须写成自动化测试 + 对账接口）

设：
- `A` = 所有账户（含 `SYS_ISSUE`、`SYS_CASHOUT`、`POOL`、`TASK_*`、`USER_*`）
- 每个账户有两个桶：`AVAILABLE`、`FROZEN`
- `issued` = 累计发行总量 = `-SYS_ISSUE.balance`
- `redeemed` = 已兑现金额 = `SYS_CASHOUT.balance`

**必须全部成立：**

1. **总量守恒**：`Σ(A.balance + A.frozen) = 0`（含系统账户）。
2. **发行/兑付口径**：`issued = POOL.balance + Σ TASK_ESCROW.balance + Σ USER.balance + Σ USER.frozen + redeemed`。
3. **分录平衡**：每笔 `point_transactions` 的所有 `point_legs.delta` 求和 = 0。
4. **账户余额**：任一账户任一桶 `balance = Σ(delta)`（按 `point_legs.id` 排序，不得按 `created_at`）。
5. **任务守恒**：对每个任务，`paid_base_amount + paid_bonus_amount + refunded_amount + TASK_ESCROW.balance = total_amount`（`PENDING_REWARD` 时四者均为 0）；且 `total_amount >= reward_per_person × headcount`（已定价任务）。**仅在 `settlement_status != DONE` 时**追加断言 `total_amount - refunded_amount = reward_per_person × headcount`；结算完成后该差值等于已发放总额。
6. **托管归属**：`POOL.frozen = 0`（池不冻结）；`Σ TASK_ESCROW.balance = Σ(非终态任务的 total_amount - 已发 - 已退)`。
7. **提现冻结**：`Σ USER.frozen = Σ withdrawals(PENDING, APPROVED).points`。
8. **违约金**：`Σ(VIOLATION_DEDUCT + DEBT_OFFSET 的扣款分录金额) = Σ assignments.violation_deducted`；`users.violation_count = count(assignments.is_violation=1)`。
9. **发放对应**：每个 `ACCEPTED/SETTLED` 的 assignment 至少有一条 `TASK_PAYOUT` 或 `TASK_ARBITRATION`；每条 `TASK_PAYOUT` / `TASK_ARBITRATION` / `TASK_REPRICE_TOPUP` 对应一个 assignment；调高改价后 `assignment.reward_paid_rate` 必须等于最后一次补差采用的赏金。
10. **终态清理**：`SETTLED/CANCELLED` 任务的 `TASK_ESCROW.balance = 0`，且不存在 `CLAIMED/SUBMITTED/REJECTED` 的 assignment。
11. **幂等**：`point_transactions.biz_key` 全局唯一；`DEBT_OFFSET` 的 `biz_key` 按「被抵扣的入账交易 id」生成，不能按用户生成；`TASK_REPRICE_TOPUP` 按 `task_id + assignment_id + task.version` 生成。
12. **非负**：除 `SYS_ISSUE`（必须 `<= 0`）外，所有账户 `balance >= 0`、`frozen >= 0`。
13. **欠分**：`users.penalty_debt >= 0`，且 `Σ users.penalty_debt = Σ(assignments.violation_penalty − assignments.violation_deducted)`。

> 对账接口必须在 `REPEATABLE READ` 一致性快照中执行，并返回**具体违规行**，而不是只返回一个布尔值。

### 9.4 并发与事务（必须遵守）

**统一锁顺序：`TASK(id ASC) → task_assignments(id ASC) → point_accounts(id ASC) → withdrawals(id ASC)`**；捕获死锁（MySQL 1213）后重试 3 次。

| 场景 | 做法 |
|---|---|
| 抢最后 1 个名额 | 单条条件 UPDATE：`UPDATE tasks SET status=IF(filled_count+1>=headcount,'FULL','RECRUITING'), filled_count=filled_count+1 WHERE id=? AND status='RECRUITING' AND filled_count<headcount AND deadline_at>NOW(3)`；`status` 必须写在 `filled_count` 之前，避免 MySQL 从左到右求值时读到已自增的值；`affected_rows=0` 即失败 |
| 学生并发接第 6 个 | 先 `SELECT ... FOR UPDATE` 锁该学生行，再 `COUNT` 活跃 assignment（上限 5） |
| 管理员定价 vs 教师取消 | 锁 `tasks` 行；状态必须为 `PENDING_REWARD`；校验 `deadline_at > NOW(3)`；定价与取消互斥；托管账户按 `account_key` 幂等创建 |
| 管理员改价 | 锁 `tasks` → `TASK_ESCROW` → 相关 assignments；校验 `settlement_status NOT IN ('SETTLING','DONE')`；调高补差、有人通过后不得调低；`TASK_REPRICE_TOPUP` 幂等 |
| 验收 vs 取消/关闭 | 先锁 `tasks` 行，再锁 assignment；验收校验任务非 `CANCELLED/SETTLED/OFFLINE` 且托管余额 ≥ 应付金额 |
| 重复点击验收 | `UPDATE task_assignments SET status='ACCEPTED' WHERE id=? AND status='SUBMITTED'`，`affected=1` 才发钱；`biz_key` 兜底 |
| 提现 vs 违约扣分 | 都锁学生账户行；扣分前处理待审批提现 |
| 管理员调池 | 只允许 delta；`UPDATE ... SET balance=balance+? WHERE balance+?>=0` |
| 定时关闭 vs 手工关闭/验收 | 任务行锁 + 复查 `deadline_at` 与 status；结算用 `settlement_batches` 唯一约束 |
| 截止边界 | 所有 claim/withdraw 必须在 SQL 中校验 `deadline_at > NOW(3)`；`CLAIMED` 提交校验 `deadline_at > NOW(3)`；`REJECTED` 重新提交校验 `resubmit_deadline > NOW(3)`，且允许任务已 `CLOSED`；不能只信 status |
| 待定价可见性 | 大厅、搜索、首页、详情查询必须显式排除 `PENDING_REWARD`；仅教师本人与管理员可见 |
| 通知 | 走 outbox，不放在主事务里 |

---

## 10. 接口设计（草案）

统一前缀 `/api/v1`，JSON。认证用 httpOnly Cookie + JWT，服务端校验 `users.token_version`。
所有金额/状态变更接口支持 `Idempotency-Key` 请求头，重复请求返回同一结果。

### 10.1 认证

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/auth/login` | 学生本地登录；管理员仅在 `SASU_SSO_ADMIN_LOCAL_FALLBACK=true` 时可用 |
| GET | `/auth/sso/status` | 返回统一认证是否启用，登录页据此显隐主按钮 |
| GET | `/auth/sso/start` | 生成 state/nonce/PKCE，302 到 Keycloak |
| GET | `/auth/sso/callback` | 校验 state/nonce 与 ID token，JIT/同步角色，签发 ≤30 分钟站点会话 |
| POST | `/auth/backchannel-logout` | Keycloak 后端通道登出；RS256/JWKS、iss/aud/events、拒绝 nonce、按 sid/sub 撤销、jti 幂等 |
| POST | `/auth/logout` | 撤销当前 SSO 会话并返回 Keycloak end-session URL；本地会话照常清 Cookie |
| GET | `/auth/me` | 当前用户（含 `sso` 标记，前端据此隐藏本地改密） |
| POST | `/auth/change-password` | 修改本地密码（学生/兜底管理员；SSO 用户拒绝） |

### 10.2 任务

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/tasks` | 登录 | 大厅列表（筛选/搜索/分页）；**必须排除 `PENDING_REWARD`** |
| GET | `/tasks/:id` | 登录 | 详情；`PENDING_REWARD` 仅教师本人与管理员可见 |
| POST | `/tasks` | 教师/管理员 | 提交任务，创建 `PENDING_REWARD`（**不划转托管**，无赏金字段） |
| POST | `/admin/tasks/:id/price` | 管理员 | **定价**（`{rewardPerPerson}`）：校验后 `POOL → TASK_ESCROW`，状态 → `RECRUITING` |
| PATCH | `/admin/tasks/:id/reward` | 管理员 | **改价**（结算完成前；调高补差、有人通过后禁止调低） |
| GET | `/teacher/tasks?status=PENDING_REWARD` | 教师/管理员 | 待定价列表 |
| PATCH | `/tasks/:id` | 归属教师/管理员 | 编辑（按 §6.2；教师不可改赏金；`If-Match: version`） |
| POST | `/tasks/:id/close` | 归属教师/管理员 | 关闭（必填原因） |
| POST | `/tasks/:id/cancel` | 归属教师/管理员 | 取消（无待验收提交才允许；待定价可直接取消；必填原因） |
| POST | `/tasks/:id/claims` | 学生 | 接单 |
| DELETE | `/assignments/:id` | 学生本人 | 取消接单（截止前） |
| GET | `/tasks/:id/assignments` | 归属教师/管理员 | 接单列表 |
| GET | `/tasks/:id/comments` | 登录 | 留言（P1） |
| POST | `/tasks/:id/comments` | 参与者/教师/管理员 | 发言（P1） |
| POST | `/tasks/:id/reports` | 登录 | 举报（P1） |

```json
POST /admin/tasks/12/price
{ "rewardPerPerson": 100, "idempotencyKey": "uuid" }
→ 200 { "status": "RECRUITING", "totalAmount": 300, "escrowBalance": 300 }

PATCH /admin/tasks/12/reward
{ "rewardPerPerson": 120, "reason": "活动升级", "idempotencyKey": "uuid" }
→ 200 { "rewardPerPerson": 120, "topupPaid": 60, "budget": 360 }
```

> 定价请求体**不含**总额与名额（名额来自任务本身）；总额由服务端 `R × N` 计算并做上限与池余额校验。
> 学生访问 `PENDING_REWARD` 任务详情返回 `3005`（而非 403），避免暴露任务存在性。

### 10.3 交付与验收

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/assignments/:id/submissions` | 学生本人 | 提交（multipart） |
| GET | `/assignments/:id/submissions` | 本人/归属教师/管理员 | 提交历史 |
| POST | `/assignments/:id/review` | 归属教师/管理员 | **统一验收端点**（代验收走同一端点 + `is_proxy`） |
| GET | `/files/:id` | 按 visibility 鉴权 | 文件下载/预览 |

```json
POST /assignments/88/review
{
  "decision": "ACCEPT" | "REJECT",
  "reason": "驳回或代验收时必填",
  "isProxy": false,
  "idempotencyKey": "uuid"
}
```

> 该端点必须在**一个事务**内完成：校验 → 写 `reviews` → 改 `submissions` → 改 `assignment` → 更新任务计数 → `TASK_ESCROW → USER` → `point_transactions/legs` → 审计 → outbox。

### 10.4 积分与提现

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/points/me` | 学生 | 余额 + 冻结 + 欠分 + 汇总 |
| GET | `/points/me/transactions` | 学生 | 流水 |
| POST | `/withdrawals` | 学生 | 申请提现；**汇率为 0 时返回 `3012`** |
| GET | `/withdrawals/me` | 学生 | 我的提现；汇率为 0 时返回空列表 + `withdrawEnabled=false` |
| POST | `/withdrawals/:id/withdraw` | 学生本人 | 撤回待审批申请 |
| GET | `/admin/points/pool` | 管理员 | 池详情（余额/托管/已发放/已兑现金） |
| POST | `/admin/points/pool/topup` | 管理员 | 充值 |
| POST | `/admin/points/pool/adjust` | 管理员 | 调整（可负） |
| GET | `/admin/points/transactions` | 管理员 | 全量流水 |
| GET | `/admin/users/:id/points` | 管理员 | 某学生积分与流水 |
| POST | `/admin/users/:id/points/adjust` | 管理员 | 给学生发放/扣减（`ADMIN_GRANT`/`ADMIN_DEDUCT`，必填原因） |
| POST | `/admin/points/reconcile` | 管理员 | 对账，返回异常明细 |
| GET | `/admin/withdrawals` | 管理员 | 审批列表 |
| POST | `/admin/withdrawals/:id/approve` | 管理员 | 通过 |
| POST | `/admin/withdrawals/:id/reject` | 管理员 | 驳回 |
| POST | `/admin/withdrawals/:id/pay` | 管理员 | 标记已发放 |

### 10.5 纠纷

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/disputes` | 学生/教师 | 发起仲裁 |
| GET | `/disputes/me` | 学生/教师 | 我的仲裁 |
| GET | `/admin/disputes` | 管理员 | 列表 |
| POST | `/admin/disputes/:id/resolve` | 管理员 | 裁定（`PAY_FULL/PAY_PARTIAL/REJECT` + `payPoints`） |

**仲裁出账规则（必须二选一）：**

- 任务 `settlement_status != DONE`：从 `TASK_ESCROW` 出账，记 `TASK_ARBITRATION`；同时更新 `assignment.base_paid += payPoints`、`tasks.paid_base_amount += payPoints`。
  - `PAY_FULL`：`assignment.passed = 1`、`status = ACCEPTED`，参与后续再分配。
  - `PAY_PARTIAL`：`assignment.passed = 0`、`status = SETTLED`，**不参与再分配**；该名额未发的剩余留在托管，按结算规则分给其他通过者或退回池。
- 任务 `settlement_status = DONE`：只能从 `POOL` 出账，记 `ARBITRATION_PAY`；**不得**修改任务的 `paid_base_amount / paid_bonus_amount / refunded_amount` 及结算快照，仅作补偿。
- 不允许从学生已发放/已提现的积分中追回；确需追回时，只能从后续入账抵扣或记 `penalty_debt`。

### 10.6 管理

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST/PATCH | `/admin/users`、`/admin/users/:id` | 用户 CRUD |
| POST | `/admin/users/import` | Excel 导入 |
| GET | `/admin/users/import/:batchId/errors` | 失败行 |
| POST | `/admin/users/:id/reset-password` | 重置密码 |
| GET | `/admin/tasks` | 全量任务（含 `PENDING_REWARD`，支持 `status` 筛选） |
| POST | `/admin/tasks/:id/price` | 待定价任务定价（见 §10.2） |
| PATCH | `/admin/tasks/:id/reward` | 改价（见 §10.2） |
| POST | `/admin/tasks/:id/offline` | 强制下架（必填原因） |
| POST | `/admin/tasks/:id/force-close` | 强制关闭 |
| POST | `/admin/tasks/:id/force-cancel` | 强制取消 |
| POST | `/admin/assignments/:id/proxy-review` | 代验收（等价于 `/review` + `isProxy`） |
| GET | `/admin/tasks/:id/settlement-preview` | 结算预览（不写库） |
| GET/POST/PATCH | `/admin/categories`、`/admin/categories/:id` | 分类 |
| GET/POST/PATCH | `/admin/announcements`、`/admin/announcements/:id` | 公告 |
| GET/PATCH | `/admin/settings` | 配置 |
| GET | `/admin/audit-logs` | 审计 |
| GET | `/admin/reports` / `POST /admin/reports/:id/handle` | 举报处理 |
| GET | `/admin/stats/overview` | 统计 |
| GET | `/admin/stats/export` | 导出 |

### 10.7 通知与公共

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/notifications` | 我的通知 |
| POST | `/notifications/:id/read` | 标记已读 |
| POST | `/notifications/read-all` | 全部已读 |
| GET | `/categories` | 分类（登录可见） |
| GET | `/announcements` | 公告（登录可见） |
| GET | `/healthz` | 健康检查 |

### 10.8 错误码与 HTTP 状态

| code | HTTP | 含义 |
|---|---|---|
| 1001 | 401 | 未登录 / 会话过期 |
| 1002 | 403 | 无权限 |
| 2001 | 400/422 | 参数校验失败 |
| 3001 | 409 | 积分池余额不足 |
| 3002 | 409 | 名额已满 |
| 3003 | 409 | 超出并发接单上限 |
| 3004 | 409 | 余额不足 |
| 3005 | 409 | 任务状态不允许该操作 |
| 3006 | 409 | 重复提交 / 重复接单 |
| 3007 | 409 | 任务已截止 |
| 3008 | 409 | 结算中，请稍后 |
| 3009 | 200 | 幂等重放，返回首次结果 |
| 3010 | 409 | 超出提现频率 |
| 3011 | 409 | 冻结不足 |
| 3012 | 409 | 提现未开放（汇率为 0） |
| 3013 | 409 | 任务待定价，尚不可操作 |
| 3014 | 409 | 新赏金低于已发放 / 预算不足（有人通过后不得调低） |
| 3015 | 409 | 超出单人赏金上限或单任务总额上限 |
| 4001 | 403 | 账号已禁用 |
| 4002 | 428 | 需要修改初始密码 |
| 5001 | 413/415 | 文件类型/大小不合法 |

---

## 11. 非功能需求

### 11.1 性能与容量

| 项 | 目标 |
|---|---|
| 账号规模 | 500–2,000 |
| 并发在线 | 50–100 |
| 任务量 | ≤ 200/学期 |
| API P95 | < 500ms（列表/详情 < 800ms） |
| 首屏 | < 2s（校内网） |
| 文件上传 | 单文件 ≤ 20MB，单次 ≤ 5 个 |
| 分页 | 默认 20，最大 100 |

### 11.2 安全

- 密码使用 **Argon2id**（或 bcrypt cost ≥ 12），禁止明文/可逆加密。
- 登录失败 5 次锁定 15 分钟，写 `login_attempts`。
- 全站 HTTPS；Cookie 设 `HttpOnly`、`Secure`、`SameSite=Lax`。
- 所有写接口做 **RBAC + 资源归属** 双重校验（如教师只能验收自己的任务）。
- 防 SQL 注入（ORM 参数化）、XSS（输出转义；描述为纯文本）。
- 文件上传：
  - 白名单扩展名：`jpg/jpeg/png/gif/webp/pdf/doc/docx/xls/xlsx/ppt/pptx/txt/md/csv/zip/rar/mp4`
  - 校验 MIME 与文件头；重命名为 UUID；存放于 **Web 根目录之外**
  - 下载走 `/files/:id` 鉴权，不暴露静态目录
  - 禁止 `.exe/.bat/.cmd/.sh/.js/.html` 等可执行/脚本文件
  - 响应头 `X-Content-Type-Options: nosniff`
- 敏感操作（代验收、仲裁、积分调整、下架、封禁）必须填理由并写审计。
- 接口限流：登录 10 次/分钟/IP；提交 20 次/分钟/用户。
- JWT 无状态会话 + `users.token_version`，保证禁用/改密后旧 token 立即失效。
- Keycloak 是唯一 IdP/会话权威；教师/管理员 ID token 用 JWKS + RS256 验签，
  校验 `iss` / `aud` / `nonce` / `exp`，并要求 `active_persona=staff`。
- 站点 SSO 应用会话最长 30 分钟，JWT 含 `sid`；每次受保护请求查 `sso_sessions`
  是否撤销/过期，管理员踢人后下一次请求即 401。
- 教师一律禁止本地密码登录；管理员本地登录仅故障时临时开启，固定 30 分钟。
- `id_token` 使用独立于 `JWT_SECRET` 的 `SASU_SSO_ID_TOKEN_KEY` 加密后落库；
  token、secret、`id_token_hint`、`sasu_ticket` 不得进日志、URL 持久化或前端存储。

### 11.3 隐私与合规（K-12 重点）

> 这是本项目最容易被忽视、但风险最高的部分。

1. **最小化采集**：不采集手机号、身份证、住址、照片、生物信息。
2. **不公开学生个人信息**：任务详情只显示「姓名 + 班级（可选）」，不展示学号、邮箱。
3. **交付物仅相关方可见**：学生提交内容只有本人、归属教师、管理员可见。
4. **联系方式**：教师联系方式仅在学生接单成功后可见；平台不展示学生联系方式。
5. **未成年人现金提现**：MVP 与 P1 交付时**提现默认关闭**（`POINT_TO_CASH_RATE = 0`），学生端隐藏提现入口。启用前校方须出具书面规则（谁审批、是否通知班主任/监护人、单次与月度上限），并在首次提现时展示须知并要求勾选。**【待校方，提现启用前必须闭环】**
6. **数据保留**：任务与积分流水保留 ≥ 3 年（便于审计）；已读通知保留 180 天，**未读通知不自动删除**；审计日志保留 ≥ 3 年。
7. **账号注销**：学生毕业/转出由管理员禁用，不物理删除历史账务数据。
8. **备份**：数据库每日全量备份，保留 30 天；每月全量归档保留 36 个月；附件每周备份，保留 12 周 + 月度归档。备份存放于校内 NAS，每周另存一份离线介质。**【待校方确认存放位置】**

### 11.4 可用性与兼容性

- 浏览器：Chrome / Edge / Safari 最近 2 个大版本；不支持 IE。
- 响应式：≥ 1200px 三栏，768–1199 两栏，< 768 单列。
- 移动端底部操作栏固定，点击区域 ≥ 44px。
- 表单错误就地提示，不用 alert。
- 所有异步操作有 loading 与禁用态，防重复提交。

### 11.5 可运维性

- Docker Compose 一键启动：`web`（Nginx + 静态资源）、`api`（Node 24 LTS）、`mysql`、`backup`；详细镜像与卷设计见 §12.1。
- 环境变量管理密钥，不提交仓库；缺失 `JWT_SECRET` 或 `DATABASE_URL` 时启动失败而非降级运行。
- 健康检查 `/healthz`：返回 DB 连通性、版本号、构建时间；容器 `HEALTHCHECK` 指向它。
- 结构化日志（JSON），按天切割，保留 30 天，每条含 `requestId` 便于串联。
- 定时任务：任务截止关闭、驳回收敛、结算、验收提醒、**待定价提醒**、通知清理、备份、月度归档、对账巡检。
- 时区：数据库存 UTC，cron 显式使用 `Asia/Shanghai`，截止判断用 `NOW(3)`。
- 备份可恢复性每学期演练一次：用最近一次备份在干净环境还原，并对账通过才算有效。

---

## 12. 技术方案（建议）

| 层 | 选型 | 理由 |
|---|---|---|
| 前端 | Vue 3.5 + TypeScript 5.9 + Vite 8 | 团队熟悉，生态成熟 |
| UI | Element Plus 2.14 + 自定义主题 | 现成表单/表格/弹窗，减少造轮子；持续维护 |
| 状态 | Pinia 4 | 轻量，够用 |
| 路由 | Vue Router 5 | 需 Vue ≥ 3.5、Vite ≥ 7 |
| 请求 | Axios + 统一拦截器 | 错误码集中处理 |
| 后端 | Node 24 LTS + NestJS 12 | 模块化、守卫/拦截器适合 RBAC |
| ORM | Prisma 7.10 | 类型安全、迁移方便 |
| 数据库 | MySQL 8.0 | 事务与行锁成熟，符合访谈选择 |
| 文件 | 本地磁盘 + 鉴权下载接口 | 单机部署，无需对象存储 |
| 认证 | JWT（httpOnly Cookie）+ `token_version` + RBAC Guard | |
| 定时任务 | node-cron + DB 锁（`GET_LOCK`） | 单实例，无需队列 |
| 部署 | Docker Compose + Nginx | 校内服务器一键部署 |
| 测试 | Vitest 5（前端）、Jest 30 + Supertest 7（后端）、Playwright 1.65（E2E） | |
| 规范 | ESLint 10（flat config）+ Prettier 3 + `vue-tsc` 3 | 统一风格，类型检查进 CI |

> **版本基线（2026-11-10 实测 npm / nodejs.org，实施时按此锁定）**
>
> | 包 | 锁定版本 | 说明 |
> |---|---|---|
> | `node` | **24.22.2 LTS（Krypton）** | 26.13.0 也是 LTS，作为下一个升级目标 |
> | `vue` | 3.5.45 | Vue Router 5 / Pinia 4 要求 ≥ 3.5 |
> | `element-plus` | 2.14.8 | MIT，2026-11 仍在发版 |
> | `pinia` | 4.1.0 | 需 Vue ≥ 3.5.11、TS ≥ 5.6 |
> | `vue-router` | 5.4.0 | 需 Vite ≥ 7 |
> | `vite` | 8.3.7 | |
> | `typescript` | **5.9.3** | 6.x/7.x 为原生编译器，等 `vue-tsc` 明确适配后再升 |
> | `vue-tsc` | 3.3.14 | |
> | `@nestjs/core` | 12.4.2 | |
> | `prisma` | **7.10.1** | npm 的 `latest` 标签当前指向 `8.0.0-rc.33`，必须显式锁 7.x |
> | `vitest` | 5.1.0 | |
> | `jest` | 30.5.2 | 后端单测，与 Vitest 分开 |
> | `@playwright/test` | 1.65.0 | |
> | `eslint` | 10.14.0 | flat config |
> | `prettier` | 3.9.10 | |
>
> **三条硬性约束**
> 1. **Node 20 已于 2026-04 EOL**，禁止使用；统一 Node 24 LTS，`package.json` 写 `"engines": { "node": ">=24 <25" }`，并加 `.nvmrc`。
> 2. **`pnpm add prisma` 会装到 8.0 RC**（`latest` 标签错位），`ci` 必须用 `pnpm install --frozen-lockfile` + 提交的 `pnpm-lock.yaml`，禁止在流水线里执行 `pnpm add` / `pnpm update`。
> 3. 所有依赖写**精确版本**（不加 `^`），升级走独立 PR 并跑完整 E2E。

> **选型说明（v0.5 定稿）**：
> - 采用 **Element Plus 2.x**（最新 `2.14.8`，2026-11 仍在发版，MIT）。它在中文后台系统里使用最广，表单/表格/弹窗/抽屉齐全，中文文档与示例最完整。
> - **不采用 `ant-design-vue`**：最新版停在 `4.2.6`（2024-11），已两年未发版，存在 Vue 新版本与构建链兼容风险。另注意 `antd 6.7.0` 是 **React** 版 Ant Design 的版本号，与 Vue 生态不是同一个包，不能按 6.7.0 对照。
> - 如需对齐 Ant Design 的视觉风格，可通过 CSS 变量覆盖 Element Plus 的主题，不必更换组件库。
>
> 不引入 Redis、消息队列、微服务。当前量级下纯 MySQL + 单 Node 进程足够，避免过度工程。
> 若后续需要多实例，再把定时任务换成带分布式锁的独立 worker。

### 12.1 工程约定（M0 脚手架按此实现，本文档只定义不开工）

**目录结构（单仓库 monorepo，pnpm workspace）**

```
sasu-task-system/
├─ apps/
│  ├─ web/                  # Vue 3 + Vite 前端
│  │  ├─ src/
│  │  │  ├─ api/            # 按模块拆的请求封装（auth/tasks/points/admin）
│  │  │  ├─ components/     # 通用组件（EmptyState/StatusTag/MoneyText…）
│  │  │  ├─ composables/    # usePagination / useIdempotency / usePolling
│  │  │  ├─ layouts/        # StudentLayout / TeacherLayout / AdminLayout
│  │  │  ├─ pages/          # 与 §8 路由一一对应
│  │  │  ├─ stores/         # Pinia：auth / notification / dict
│  │  │  ├─ styles/         # tokens.css（Element Plus 变量覆盖）
│  │  │  └─ router/
│  │  └─ vite.config.ts
│  └─ api/                  # NestJS 后端
│     ├─ src/
│     │  ├─ modules/        # auth/users/tasks/assignments/points/withdrawals/disputes/admin/jobs
│     │  ├─ common/         # guards/interceptors/filters/errors
│     │  ├─ ledger/         # 双分录记账（唯一写入口）
│     │  └─ main.ts
│     └─ prisma/            # schema.prisma + migrations + seed
├─ packages/
│  └─ shared/               # 前后端共享：错误码枚举、状态机枚举、DTO 类型
├─ deploy/                  # Dockerfile / docker-compose.yml / nginx.conf / backup.sh
└─ docs/                    # 本 PRD 与决策记录（本地保留，不入库）
```

**硬性约定**

| 项 | 约定 |
|---|---|
| 包管理 | pnpm（workspace），锁文件必须提交 |
| 前后端类型 | 状态枚举、错误码、DTO 放 `packages/shared`，禁止两端各写一份 |
| 记账入口 | 所有积分变动只能走 `api/src/ledger`，业务模块禁止直接改 `point_accounts` |
| 金额与积分 | 积分 `INT`、金额 `DECIMAL(10,2)`、汇率 `DECIMAL(10,4)`；前端统一用字符串传输，禁止 `float` |
| 时间 | 数据库存 UTC，接口传 ISO 8601，展示按 `Asia/Shanghai`；禁止用本地时间做截止判断 |
| 错误返回 | 统一 `{ code, message, requestId, details? }`，前端按 §10.8 错误码映射文案 |
| 幂等 | 所有写接口支持 `Idempotency-Key` 头，服务端落 `idempotency_keys` 表（7 天过期） |
| 文件 | 存 Web 根目录之外，DB 只存元数据；下载走鉴权接口 |
| 日志 | JSON 结构化，含 `requestId`、`userId`、`route`、`latency`、`errorCode` |

**环境变量清单（`.env.example` 随 M0 提供）**

| 变量 | 示例 | 说明 |
|---|---|---|
| `NODE_ENV` | `production` | |
| `PORT` | `3000` | API 端口 |
| `DATABASE_URL` | `mysql://user:pass@mysql:3306/sasu` | Prisma 连接串 |
| `JWT_SECRET` | 32 字节随机 | 启动时校验长度，缺失即退出 |
| `SESSION_DAYS` | `7` | 与 `system_configs` 同步 |
| `UPLOAD_DIR` | `/data/uploads` | 挂载卷 |
| `PUBLIC_ORIGIN` | `https://sasu.internal` | Cookie / CORS / 邮件链接 |
| `SMTP_*` | 空 | 未配置则只发站内信 |
| `TZ` | `Asia/Shanghai` | 容器时区 |
| `LOG_LEVEL` | `info` | |

**pnpm scripts（约定名，实现时不得改名）**

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 同时起 web + api |
| `pnpm build` | 构建前端产物 + 编译后端 |
| `pnpm lint` / `pnpm format` | ESLint / Prettier |
| `pnpm typecheck` | `vue-tsc --noEmit` + `tsc --noEmit` |
| `pnpm test` | Vitest（前端）+ Jest（后端） |
| `pnpm test:e2e` | Playwright，跑 §15.1 |
| `pnpm db:migrate` / `db:seed` | Prisma 迁移与初始化（§18.2 分类 + `docs/parameter-decisions.md §8` 的 30 项 `system_configs`） |

**Docker 部署形态**

- 三段式镜像：`build`（Node 24 + pnpm）→ `api`（Node 24 slim，非 root 运行）→ `web`（Nginx alpine 静态资源）。
- `docker-compose.yml` 服务：`web`、`api`、`mysql`、`backup`；只暴露 `web:80`，`api` 走内网。
- 健康检查：`/healthz` 返回 `{ ok, db, version, buildTime }`；容器 `HEALTHCHECK` 指向它，`db=false` 时返回 503。
- 数据卷：`db-data`、`uploads`、`backup`。
- 时区与字符集：MySQL `utf8mb4` + `Asia/Shanghai`（连接层用 UTC 会话）。

---

## 13. UI / UX 规范

### 13.1 设计原则

**清爽、克制、教务感，不幼稚、不花哨。**

- 大面积留白，信息层级靠字号/字重/间距，而非大量色块。
- 红色只用于「主行动 / 强调 / 风险」，蓝色用于「链接 / 次级操作 / 信息」。
- 卡片圆角 8px，阴影极轻（`0 1px 2px rgba(0,0,0,.06)`）。
- 不使用渐变背景、不用大面积插画、不用 emoji 当图标。

### 13.2 配色（建议）

| 用途 | 色值 | 说明 |
|---|---|---|
| 主色（红） | `#B4232A` | 主按钮、选中态、品牌标识 |
| 主色悬停 | `#8F1B21` | |
| 主色浅底 | `#FBEEEF` | 选中背景、标签底 |
| 辅助色（蓝） | `#1F4E79` | 链接、次级按钮、信息提示 |
| 辅助浅底 | `#EDF3F9` | 信息块背景 |
| 成功 | `#2E7D5B` | 验收通过、已完成 |
| 警告 | `#C77700` | 即将截止、待处理 |
| 危险 | `#C0392B` | 驳回、取消、删除 |
| 正文 | `#1F2329` | |
| 次要文字 | `#5C6670` | |
| 边框 | `#E5E8EB` | |
| 页面背景 | `#F7F8FA` | |
| 卡片背景 | `#FFFFFF` | |

> 参考 `fsxx.shanghaitech.edu.cn` 的「大面积留白 + 顶部导航 + 栏目化卡片」结构，但不照搬其青绿/橙色系，按校方要求改为红蓝主色。
>
> **Element Plus 主题落地**：通过覆盖 CSS 变量实现，不引 SCSS 全量编译：`--el-color-primary: #B4232A`、`--el-color-primary-light-3/5/7/8/9` 由主色生成、`--el-color-success: #2E7D5B`、`--el-color-warning: #C77700`、`--el-color-danger: #C0392B`、`--el-border-radius-base: 8px`、`--el-font-size-base: 14px`。悬停色用 `--el-color-primary-dark-2: #8F1B21`。

### 13.3 字体与排版

- 字体：`-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`
- 字号：标题 24/20/16，正文 14，辅助 12
- 行高：1.6
- 数字（积分、金额）用等宽数字 `font-variant-numeric: tabular-nums`

### 13.4 组件规范

**组件库映射（Element Plus）：** 表单 `el-form` / `el-form-item`、表格 `el-table` + `el-table-column`、弹窗 `el-dialog`、抽屉 `el-drawer`、标签 `el-tag`、分页 `el-pagination`、上传 `el-upload`、日期时间 `el-date-picker`、下拉 `el-select`、消息提示 `ElMessage`、确认框 `ElMessageBox`、加载 `v-loading`。

- 按钮：主按钮实心红，次按钮描边蓝，危险按钮描边红；禁用态降透明度 40%。
- 状态标签：待定价=紫、招募中=蓝、已满=灰、待验收=橙、已完成=绿、已取消=灰、已下架=深灰、违约=红。
- 表格：斑马纹关闭（`:stripe="false"`），行高 52px，操作列右对齐。
- 表单：标签在上方（`label-position="top"`）；必填星号红色；错误文案在输入框下方。
- 空状态：`el-empty` + 一句说明 + 一个主行动按钮。
- 移动端：卡片列表，底部固定 CTA，筛选用 `el-drawer`。
- 按需引入：用 `unplugin-vue-components` + `unplugin-auto-import`，禁止全量注册。

### 13.5 文案基调

- 用「任务」而不是「悬赏」作为界面主词，降低交易感。
- 用「验收」而不是「确认收货」。
- 用「积分」而不是「赏金」（管理端定价弹窗可显示「赏金（积分）」）。
- 教师端发布页不出现赏金字样，改为提示「赏金由管理员设定，定价后任务才会出现在大厅」。
- 错误提示说人话，例如：「名额刚被抢完了，看看其他任务吧」而不是「3002」。

---

## 14. 里程碑与排期（个人业余，按 7–8 周估）

| 阶段 | 内容 | 产出 | 预估 |
|---|---|---|---|
| M0 准备 | 原型 + ER 图；monorepo 脚手架（`apps/web` `apps/api` `packages/shared` `deploy`）；Docker Compose（`web/api/mysql/backup`）；CI（lint + typecheck + test）；Prisma schema/migrations/seed；`tokens.css` 主题 | 本地 `pnpm dev` 可起、`/healthz` 通、DB 建表并 seed 6 个分类 + 30 项 `system_configs`、CI 绿 | 4–5 天 |
| M1 账号 | 登录、改密、RBAC、Excel 导入、用户管理、分类与最小配置 | 三类角色可登录、教师可提交待定价任务 | 1 周 |
| M2 任务 | 教师提交（`PENDING_REWARD`）、管理员定价（托管）、大厅、详情、接单、我的任务、编辑 | 任务主流程 | 1.5 周 |
| M3 交付 | 提交（文件）、验收/驳回（3 次上限）、重交窗口、通知、定时任务（含 14 天收敛） | 闭环可跑 | 1.5 周 |
| M4 账务 | 双分录账本、结算/再分配、**改价与补差**、对账、审计 | 积分可追溯 | 1 周 |
| M5 管理 | 提现（**默认关闭，配置汇率 > 0 后交付验收**）、仲裁、举报、统计、公告、完整配置 | 管理闭环 | 1.5 周 |
| M6 联调 | E2E、压测、修复、部署、培训文档 | 可上线 | 1 周 |

**M0 交付清单（按 §12.1 逐项验收）**

- [ ] pnpm workspace 可用，根 `package.json` 锁定 `engines.node >=24 <25`，含 `.nvmrc`。
- [ ] `apps/web` 空壳：Vue 3.5 + Vite 8 + Element Plus + Pinia + Vue Router，`main.ts` 挂 `tokens.css`，主色 `#B4232A` 生效。
- [ ] `apps/api` 空壳：NestJS 12 + Prisma 7.10，`GET /healthz` 返回 `{ ok, db, version, buildTime }`。
- [ ] `packages/shared`：错误码枚举（含 `3012`–`3015`）、任务/接单状态枚举、通用 DTO 类型。
- [ ] `.env.example` 覆盖 §12.1 全部变量；缺 `JWT_SECRET`/`DATABASE_URL` 时启动直接失败。
- [ ] Prisma migrations 可空库跑到最新；seed 写入 6 个分类（§18.2）、30 项 `system_configs`（`docs/parameter-decisions.md §8`）、`SYS_ISSUE` 系统账户；**不**预建任何提现/优惠类数据。
- [ ] `docker compose up` 起 `web/api/mysql/backup`，仅暴露 `web:80`；卷 `db-data`/`uploads`/`backup` 就位。
- [ ] CI 跑 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`prisma migrate deploy`（统一 `pnpm install --frozen-lockfile`，流水线内禁 `pnpm add`/`pnpm update`）。
- [ ] 原型图：大厅、任务详情、发布、定价弹窗、我的任务、管理端任务列表 6 屏；ER 图与 §9.2 一致。

**范围口径：**

- **P0 内部试运行** = M0–M4 + 用户管理 + 分类/最小配置 + 审计（全量记录）；包含教师提交、管理员定价、改价补差。
- **P1 正式上线** = P0 + M5（提现、仲裁、举报、统计导出、公告、完整配置）。提现功能代码交付但**默认关闭**，校方确认现金规则并配置汇率 > 0 后才对外启用。
- 提现、仲裁、统计是访谈中管理员后台的「必须有」，因此 **P1 不是可选**，只是排在核心闭环之后。

---

## 15. 验收标准

### 15.1 P0 核心验收脚本（必须全部通过）

> 前置：管理员已初始化 6 个分类与默认配置。

1. 管理员用 Excel 导入 1 名教师、3 名学生，账号首次登录强制改密。
2. 管理员给积分池充值 1000。`POOL.balance = 1000`，`SYS_ISSUE.balance = -1000`。
3. 管理员给学生 C 调整 100 积分（原因：测试奖励）。`POOL.balance = 900`，C 余额 100。
4. 教师提交任务：名额 3，截止 3 天后（**不填赏金**）。任务状态 `PENDING_REWARD`，`reward_per_person = NULL`、`total_amount = 0`，托管未创建，池仍为 900。学生访问大厅与详情均看不到该任务。
5. 管理员定价 100：`POOL → TASK_ESCROW` 划转 300，池可用 600，`TASK_ESCROW.balance = 300`，`total_amount = 300`，状态 `RECRUITING`，教师收到「定价完成」通知。
6. 3 名学生分别接单，任务变为「已满」，教师收到 3 条通知。
7. 学生 A 提交文字 + 图片，教师驳回并填写理由，A 收到通知并重新提交，教师通过，A 余额 +100，`TASK_PAYOUT` 流水存在。
8. 学生 B 提交并通过，余额 +100。此时托管剩余 100。
9. 管理员在 B 通过后把赏金调高到 120：新预算 360，托管先补入 60（`POOL 600 → 540`，`total_amount 360`），再向已通过的 A、B 各补 20（`TASK_REPRICE_TOPUP`，共 40）；最终 `paid_base_amount = 240`、`TASK_ESCROW.balance = 120`。A、B 各收到改价通知。
10. 管理员尝试把赏金调低到 100（低于已发放），被拒绝，返回 `3014`。
11. 学生 C 逾期未提交，系统判 `OVERDUE` 违约，按当前赏金 120 计算扣 `floor(120 × 20%) = 24`，C 余额 76，`POOL.balance = 564`，`VIOLATION_DEDUCT` 流水存在。
12. 截止后任务关闭；不存在 `CLAIMED/SUBMITTED/REJECTED` 的接单后结算，C 的 120 由 A、B 平分，各 +60。任务 `SETTLED`，`paid_base_amount = 240`、`paid_bonus_amount = 120`、`refunded_amount = 0`、`TASK_ESCROW.balance = 0`、`total_amount = 360`。
13. 校验总量：`POOL 564 + A 180 + B 180 + C 76 = 1000`，与发行总量一致。
14. 管理员强制下架一个违规任务：已提交者按通过发放基础分，其余置 `CANCELLED_BY_TEACHER`，托管剩余退回池并累加 `refunded_amount`，无学生被计违约。
15. 管理员在审计日志中逐条核对以下动作各至少 1 条，字段含操作人/时间/IP/原因：充值、调整、任务提交、定价、改价补差、验收、驳回、违约扣分、结算、下架、导入。
16. 对账接口返回 §9.3 的 13 条不变式全部通过，异常条数为 0。
17. 教师编辑任务描述后，`task_edit_history` 有前后值记录；教师尝试修改赏金，接口直接拒绝（无该字段权限）；管理员在无人通过前可改价，有人通过后只能维持或调高。

### 15.2 P1 管理闭环验收脚本（正式上线前必须通过）

> **前置**：管理员先在系统配置中把 `POINT_TO_CASH_RATE` 从 `0.0000` 改为 `1.0000`（默认值为 0，提现关闭），并确认不存在 `PENDING/APPROVED` 提现；门槛为 50 分、每月 1 次。

1. 学生 A 余额 250（由管理员 `ADMIN_GRANT` 发放并有流水），申请提现 100（≥ 门槛 50），余额变 150、冻结 100，`WITHDRAW_FREEZE` 流水存在，`cash_amount = 100.00`、`rate = 1.0000` 快照。
2. 学生 A 在 1 未审批时再次申请，被拒绝（当月额度已占用，`3010`）。
3. 管理员驳回，冻结退回可用，余额 250，`WITHDRAW_REFUND` 流水存在；当月额度释放。
4. 学生 A 再次申请 100，管理员通过并线下发放，标记已发放；状态 `PAID`，冻结 0，余额 150，`SYS_CASHOUT.balance = 100`（记积分口径，`cash_amount` 才是金额）。
5. 学生 A 当月第三次申请提现，被拒绝（`PAID` 仍占当月额度，`3010`；此时余额充足，确保拒绝原因不是余额不足）。
6. 教师对一次 `SUBMITTED` 发起仲裁，管理员裁定「部分发放 50」：从 `TASK_ESCROW` 出账记 `TASK_ARBITRATION`，`assignment.base_paid += 50`、`passed = 0`、`status = SETTLED`（不参与再分配），任务 `paid_base_amount += 50`，托管余额与总量守恒。
7. 任务已结算后，管理员裁定「补偿 30」：从 `POOL → 学生`，不修改任务 `paid_base_amount / paid_bonus_amount`，`ARBITRATION_PAY` 流水存在。
8. 管理员导出用户/任务/积分/提现四张表，字段与页面一致。
9. 管理员发布公告，学生首页可见；关闭 SMTP 时站内信正常，开启后关键事件邮件发出（仅教师/管理员事件）。
10. 学生举报一条红线任务，管理员在举报列表处理并强制下架，双方收到通知。
11. 管理员把 `POINT_TO_CASH_RATE` 改回 `0.0000`：学生端提现入口消失，`POST /withdrawals` 返回 `3012`；已 `PAID` 记录仍可查看。

### 15.3 边界用例

| 用例 | 期望 |
|---|---|
| 积分池余额不足时定价 | 拒绝，提示余额不足，不产生托管，任务保持 `PENDING_REWARD` |
| 教师提交任务时尝试传赏金字段 | 忽略/拒绝，赏金只能由管理员定价 |
| 学生访问 `PENDING_REWARD` 任务详情 | 返回 `3005`，不暴露任务存在性 |
| 待定价任务已过 `deadline_at` 后管理员定价 | 拒绝（`3007`），需先延期 |
| 管理员定价 `R = 501` | 拒绝（`3015`，超单人上限） |
| 管理员定价 `R = 500, N = 20` | 允许，总额 10,000 |
| 管理员定价 `R = 500, N = 21` | 拒绝（`3015`，超单任务总额上限） |
| 管理员定价 `R = 200, N = 50` | 允许，总额 10,000 |
| 管理员定价 `R = 201, N = 50` | 拒绝（`3015`，10,001 > 10,000） |
| 管理员定价 `R = 0` 或负数 | 拒绝（`2001`） |
| 管理员定价 `R = 1, N = 1` | 允许（不设最低赏金） |
| 两个学生同时抢最后 1 个名额 | 只有 1 人成功，另一人收到「名额已满」 |
| 学生同时接第 6 个任务（上限 5） | 拒绝并提示上限 |
| 教师在截止后验收 | 允许（`SUBMITTED` 状态） |
| 截止时学生仍 `CLAIMED` | `OVERDUE`，计违约 |
| 截止时学生 `SUBMITTED` 未被验收 | 保持 `SUBMITTED`，**不计违约**，任务不结算 |
| 截止前 1 小时被驳回 | `resubmit_deadline = 驳回时间 + 24h`，学生仍可重交 |
| 到 `resubmit_deadline` 仍未重交 | `FAILED`，计违约 |
| 同一笔接单第 4 次被驳回 | 拒绝，只能通过或转管理员仲裁 |
| 截止后第 15 天教师仍想驳回 | 拒绝，只能通过 / 管理员代验收 / 仲裁 |
| 学生在截止前主动取消接单 | `WITHDRAWN`，不计违约 |
| 有 `SUBMITTED` 时教师取消 | 拒绝，提示先验收或联系管理员 |
| `PENDING_REWARD` 任务教师取消 | 直接 `CANCELLED` + `settlement_status = DONE`，无资金变动 |
| 管理员强制取消 | 已提交者按通过发基础分，其余不计违约 |
| 管理员强制关闭 | 停止招募、不判违约、`SUBMITTED` 保留待验收、已通过者照发，剩余退回池 |
| 有人 `passed=1` 后管理员调低赏金 | 拒绝（`3014`） |
| 无人通过时管理员调低赏金 | 允许，差额退回池并累加 `refunded_amount` |
| 管理员调高赏金且已有 2 人通过 | 对 2 人各补差额（`TASK_REPRICE_TOPUP`），托管补足，`paid_base_amount` 增加 |
| 同一任务多次改价（先降后升） | 补差按 `max(0, newR - reward_paid_rate)`，不重复补发 |
| `settlement_status = SETTLING` 时改价 | 拒绝（`3008`） |
| 赏金 1 分任务违约 | `floor(1 × 20%) = 0`，扣 0（已接受风险） |
| 赏金 5 分任务违约 | 扣 1 分 |
| 赏金 120 分任务违约 | 扣 24 分 |
| 学生提交 21MB 文件 | 拒绝并提示大小限制 |
| 学生上传 `.exe` | 拒绝 |
| 教师驳回但不填理由 | 拒绝提交 |
| 管理员代验收不填理由 | 拒绝提交 |
| 学生余额 0 时违约 20 | 扣 0，记 `penalty_debt = 20`，余额不变负；后续获得 100 时实得 80 |
| 学生有 50 余额 + 100 待审批提现时违约 20 | 自动驳回提现，解冻后扣 20，余额 130 |
| 提现金额为 0 / 超过余额 / 低于 50 | 分别拒绝并给出对应提示 |
| 汇率为 0 时申请提现 | 拒绝（`3012`），学生端无入口 |
| 被禁用账号已登录 | 下一次请求即失效 |
| 非归属教师访问任务管理页 | 403 |
| 学生访问 `/admin/*` | 403 |
| 重复点击「验收通过」 | 只发一次积分，第二次返回幂等结果 |
| 定时任务重复执行 | 关闭/结算/提醒均不重复生效 |
| 结算后再验收 | 拒绝 |
| 结算后改价 | 拒绝，只能走「池 → 学生」仲裁补偿 |
| 截止后才驳回 | 允许（未超 3 次且未超 14 天），`resubmit_deadline = 驳回时间 + 24h`，任务保持 `CLOSED` 等待 |
| 任务 `CLOSED` 后学生重交 | 允许，仅限 `REJECTED` 且未过 `resubmit_deadline` |
| 违约时存在 `APPROVED` 未发放提现 | 先置 `REJECTED` 并解冻，再扣违约金 |
| 结算前仲裁部分发放 | 从 `TASK_ESCROW` 出账，`assignment` 置 `SETTLED` 且 `passed=0`，不参与再分配 |
| 结算前仲裁全额发放 | 从 `TASK_ESCROW` 出账，`assignment` 置 `ACCEPTED` 且 `passed=1`，参与再分配 |
| 结算后仲裁补偿 | 从 `POOL` 出账，不改任务 `paid_base_amount / paid_bonus_amount` |
| 对账时 `SYS_ISSUE.balance < 0` | 合法；其他账户为负则对账失败 |

### 15.4 质量门槛

- 后端账务逻辑单元测试覆盖 ≥ 80%，§9.3 每条不变式至少 1 个测试。
- E2E 覆盖 §15.1 全流程；§15.2 在正式上线前覆盖。
- 无 P0 缺陷；P1 缺陷在正式上线前清零。
- 通过一次 100 并发只读压测，错误率 < 0.1%。

---

## 16. 风险与对策

| # | 风险 | 影响 | 对策 |
|---|---|---|---|
| 1 | 现金提现涉及未成年人 | 合规/舆情 | **提现默认关闭（汇率 0）**；启用前由校方出书面规则；限制单次/月度上限；通知班主任或监护人；保留发放凭证 |
| 2 | 汇率配置失误 | 提现金额错误 | 系统配置项 + 申请时汇率快照；修改汇率前必须无 `PENDING/APPROVED` 提现；**默认 0 且入口隐藏** |
| 3 | 教师长期不验收 | 学生积分卡住、任务不结算 | 3 天/7 天提醒 + 管理员代验收 + 仪表盘待办 + 强制裁定 + 截止后 14 天硬收敛 |
| 4 | 积分池超发/错账 | 账实不符 | 双分录 + 托管账户 + 13 条不变式 + 对账接口 + 审计 |
| 5 | 管理员误定价/乱定价 | 积分浪费或托管被大额占用 | 单人 500 + 单任务总额 10,000 硬上限 + 定价前池余额校验 + 全量审计 |
| 6 | 学生刷单/占坑不干 | 任务无法完成 | 并发上限 5 + 违约金 + 欠分抵扣 + 违约次数展示 |
| 7 | 教师恶意驳回 | 学生投诉、任务永不结算 | 驳回理由必填 + 最多 3 次 + 截止后 14 天硬时限 + 仲裁入口 |
| 8 | 教师绕过违约金（一律选取消） | 规则失效 | 有 `SUBMITTED` 时禁止取消；取消必填理由；管理员可审计 |
| 9 | 学生提现逃罚 | 违约金收不到 | 扣分前自动驳回待审批提现 + `penalty_debt` 未来抵扣 |
| 10 | 文件存储占满磁盘 | 服务不可用 | 大小/数量限制 + 定期清理 + 磁盘告警 |
| 11 | 校内服务器无公网/证书 | 无法 HTTPS | 校内 CA 或自签证书 + 内网 DNS |
| 12 | 单点故障 | 停机 | 每日备份（30 天）+ 月度归档（36 个月）+ 一键恢复脚本 + 部署文档 |
| 13 | 需求蔓延（评价、聊天、学生发单） | 延期 | 明确非目标，V2 再评估 |
| 14 | 改价调高需给已通过者补差 | 账务复杂度、可能重复发放 | `TASK_REPRICE_TOPUP` 幂等键 + 补差计入 `paid_base_amount` + 对账断言 |
| 15 | 有人通过后调低赏金导致剩余名额无钱可发 | 账本缺钱 | **硬约束：有人 `passed=1` 后只能维持或调高**（`3014`） |
| 16 | 待定价任务堆积 | 教师看不到上架、学生无任务 | 24h/72h 提醒 + 管理端待办 + 定价超时提醒；不自动取消 |
| 17 | 违约金 20% 无下限 | 赏金 1–4 分时违约零成本 | 已接受；由管理员定价时避免小额任务；后续可加最低赏金 |

---

## 17. 参数决策与待定项

### 17.1 已定参数（v0.4 起生效，详见 `docs/parameter-decisions.md`）

| # | 参数 | 决策值 |
|---|---|---|
| 1 | 积分兑现金汇率 | 配置项 `POINT_TO_CASH_RATE`，默认 **0**（1 积分 = 0 元），提现未开放 |
| 2 | 提现入口 | 汇率为 0 时**隐藏**；改为 > 0 后自动出现，无需发版 |
| 3 | 最低提现额度 | **50 积分** |
| 4 | 提现频率 | 每人**每月 1 次**，按申请月占额，`PENDING/APPROVED/PAID` 均占额 |
| 5 | 违约金比例 | **20%**，**无下限、无上限**（`floor(R × 20%)`） |
| 6 | 最低赏金 | **1 分**（不设下限） |
| 7 | 单人赏金上限 | **500 分** |
| 8 | 单任务总额上限 | **10,000 分（硬上限）** |
| 9 | 学生并发接单上限 | **5 个**（`CLAIMED + SUBMITTED + REJECTED`） |
| 10 | 教师发布是否需要审批 | **不需要**；由管理员逐单定价 |
| 11 | 赏金由谁决定 | **管理员逐单定价**，教师不可设置/修改 |
| 12 | 上架后改价 | 管理员可在**结算完成前**任意阶段改价；有人 `passed=1` 后**只能维持或调高** |
| 13 | 改价生效方式 | 统一生效：已通过者补差、已发放不追回；未验收者按新价 |
| 14 | 年级/班级可见 | **MVP 全校可见**，P1 启用 `target_grades` |
| 15 | 驳回次数上限 | **3 次/每笔接单** |
| 16 | 截止后处理时限 | **14 天**内必须处理完，否则只能通过/代验收/仲裁 |
| 17 | 教师取消审批 | 不需要，必填理由；存在 `SUBMITTED` 时禁止 |
| 18 | 强制关闭语义 | 停止招募 + `REFUND_ONLY`，不判违约，`SUBMITTED` 保留待验收，已通过者照发 |
| 19 | 编辑后通知接单学生 | 通知 |
| 20 | 邮件通知 | **默认关闭**；配置 SMTP 后仅对教师/管理员事件发送 |
| 21 | 教师离职任务归属 | P1 加管理员转移接口；MVP 由管理员代验收兜底 |

> 上表是**产品参数**；落地到 `system_configs` 的 30 个 key、类型与默认值见 `docs/parameter-decisions.md §8`，`pnpm db:seed` 按该表写入，PRD 不重复维护列表（避免两处不一致）。

### 17.2 仍需校方确认（不阻塞开发，上线前闭环）

| # | 事项 | 开发期默认 | 决策人 |
|---|---|---|---|
| 1 | 服务器与域名、证书 | 校内服务器 + 内网域名 + 校内 CA（无 CA 则自签） | 校方 IT |
| 2 | 备份存放位置 | 校内 NAS + 每周离线一份 | 运维 |
| 3 | 未成年人提现的监护人告知方式 | 首次弹窗勾选 + 班主任知会 + 现金签收单 | 校方（法务/德育） |
| 4 | 提现现金单次/月度上限 | 单次 500 元、每月 500 元（提现启用前确认） | 校方财务 |
| 5 | 累计发行预警线 | 累计发行 100,000 分（仅提示，不阻塞） | 校方财务 |
| 6 | 学生毕业积分处理 | 账号冻结、保留流水，给最后一学期提现窗口 | 校方 |
| 7 | 是否对接 SSO | 教师/管理员全量 SSO（Keycloak 只认证 + 站点 `sso_access` 名单授权 + JIT 建号）；学生保留本地登录 | 已决策（项目侧） |
| 8 | 邮件 SMTP 账号 | 未配置则只发站内信 | 校方 IT |

---

## 18. 附录

### 18.1 需求访谈结论速查

| 议题 | 结论 |
|---|---|
| sasu 含义 | 上海科技大学附属学校 |
| 形态 | Web 网站 |
| 业务 | 校园任务委托（与「人物」无关） |
| 角色 | 学生 / 教师 / 管理员 |
| 账号 | 学生由管理员分配；教师/管理员由 Keycloak 角色准入后 JIT 建号；不开放站点注册 |
| 任务来源 | 仅教师提交；赏金由管理员逐单定价后上架 |
| 积分 | 学校统一池，管理员发行；管理员定价时划入托管 |
| 结算 | 验收即发基础分，任务关闭后统一结算剩余 |
| 提现 | 积分换现金，线下发放，系统审批留痕；**默认关闭（汇率 0）** |
| 验收 | 提交凭证 + 教师确认，不自动 |
| 纠纷 | 管理员人工仲裁 |
| 沟通 | 任务留言 + 线下联系 |
| 评价 | 不做 |
| 技术 | Vue 3 + TS + Node 24 LTS + MySQL 8 + Docker Compose（详见 §12） |
| 部署 | 校内服务器，PC 为主、手机兼容 |
| 界面 | Element Plus，红蓝配色，简约清爽 |
| 成功标准 | 核心流程跑通 |

### 18.2 分类初始值（P0 必须 seed）

| 分类 | 说明 |
|---|---|
| 教学辅助 | 会场布置、器材整理、实验协助、资料录入 |
| 校园服务 | 搬运、引导、图书整理、迎新 |
| 学习辅导 | 学科互助、竞赛陪练、经验分享 |
| 技能外包 | 设计、剪辑、PPT、文案、摄影 |
| 信息征集 | 问卷、作品征集、组队招募 |
| 其他 | 兜底 |

### 18.3 定时任务清单

| 任务 | 频率 | 说明 | 幂等键 |
|---|---|---|---|
| 待定价提醒 | 每日 09:00 | `PENDING_REWARD` 超 24h / 72h 未定价，通知全体管理员；不自动取消 | `remind:price:{task_id}:{date}` |
| 关闭到期任务 | 每 5 分钟 | 置 `CLOSED`；`CLAIMED → OVERDUE`；到达 `resubmit_deadline` 的 `REJECTED → FAILED`（按 `resubmit_deadline`，不是 `task.deadline_at`） | `job_run:close:{task_id}` |
| 驳回收敛 | 每日 09:00 | 截止后超 14 天的 `SUBMITTED` 通知管理员；此后系统拒绝教师驳回（只能通过/代验收/仲裁） | `remind:post-deadline:{assignment_id}` |
| 结算任务 | 每 10 分钟 | 无 `CLAIMED/SUBMITTED/REJECTED` 的 `CLOSED/OFFLINE` 任务 → `settlement_status = SETTLING → DONE`，任务 `CLOSED/OFFLINE → SETTLED`；排除 `CANCELLED` 与 `PENDING_REWARD` | `settlement_batches.task_id` 唯一 |
| 截止前提醒 | 每日 09:00 | 24h 内截止且有名额，通知教师 | `remind:deadline:{task_id}:{date}` |
| 验收超时提醒 | 每日 09:00 | 3 天未验收提醒教师，7 天通知管理员 | `remind:review:{assignment_id}:{date}` |
| 提现长期未发放提醒 | 每日 09:00 | `APPROVED` 超 3 天提醒管理员（汇率为 0 时不执行） | `remind:withdraw:{id}:{date}` |
| 通知清理 | 每日 03:00 | 删除 180 天前**已读**通知 | 按日期 |
| SSO 过期数据清理 | 每日 04:00 | 删除到期/撤销超 7 天的 `sso_sessions` 与已到期 `sso_logout_jtis`；`NODE_ENV=test` 不自动注册 | 按日期 |
| 数据库备份 | 每日 02:00 | 保留 30 天 | 按日期 |
| 月度归档 | 每月 1 日 03:30 | 全量归档，保留 36 个月 | 按月份 |
| 对账巡检 | 每日 02:30 | 跑 §9.3，异常告警管理员 | 按日期 |
| outbox 重试 | 每 1 分钟 | 邮件/通知失败重试 | `outbox.id` |

> 所有定时任务使用 `GET_LOCK('job:xxx', 0)` 防并发；任务级操作按 `task_id` 加锁并复查状态；重复执行不得重复发放或重复扣减。

### 18.4 开放问题（留给下一轮评审）

1. 学生毕业后历史积分如何处理？是否清零？（当前：账号冻结、保留流水，给最后一学期提现窗口）
2. 是否需要「学期」维度，统计按学期归档？（当前数据模型无学期字段）
3. 是否需要家长端只读视图？
4. 教师之间能否互相查看任务？（当前：不能，仅管理员可见全部）
5. 是否需要与企业/社团合作任务？若需要，发布主体如何扩展？
6. 附件是否需要病毒扫描？（当前仅 MIME/扩展名校验）
7. ~~是否需要与学校统一身份认证（SSO）对接？~~ 已决策：教师/管理员全量 SSO
   （JIT + 站点本地 `sso_access` 名单授权，Keycloak 只认证不授权），学生保留本地登录；
   不再设人工 `sasu_person_id` 绑定审批，也不在 Keycloak 分配站点 client roles（见 §17.2 第 7 条）。
8. 管理员大额调池是否需要双人复核？
9. 是否需要「任务模板」以降低教师提交成本？
10. 管理员定价是否需要按分类给「建议赏金」以减少定价工作量？
11. 提现启用后，现金发放是否需要对接财务系统或保留纸质签收单？

---

**文档结束。**
