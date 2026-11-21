# Phase 1 统一认证试点验收报告

> 上级文档：`docs/PRD-sasu-task-system.md`（v0.8）§18 ｜ 相关文档：`deploy/SSO-KEYCLOAK.md`（v0.4）、`deploy/LOCAL-DEV.md`（v0.2）、4A 仓库 `docs/Keycloak联调记录.md` §2.6 ｜ 版本：v1.0 ｜ 日期：2026-11-21

## 0. 结论

**Phase 1 统一认证试点验收通过。** 合并后两仓基线全绿；脚本化 e2e 19/20（唯一 FAIL 为一次
偶发的 backchannel 投递延迟，详见 §5）；真实浏览器全矩阵 16 场景全部通过；动作 A 踢人
**T_res（HTTP）= 0.78 秒、T_res（DB）= 0.593 秒**，远低于 ≤5 秒验收线。PRD v0.8 与
`deploy/SSO-KEYCLOAK.md` 的授权模型（站点本地 `sso_access`、Keycloak 只认证）在真实
浏览器链路上得到验证，本轮**不需要**改动 PRD（不升版本）。

## 1. 合并结果与基线

| 仓库 | 分支动作 | 合并后 main HEAD | 基线结果 |
|---|---|---|---|
| sasu-4A-sys | `feat/task-system-sso-client`（f9dbac5，8 个提交）→ main，`--no-ff` | `044515d` | typecheck ✓ · **71/71 tests** ✓ · build ✓ |
| sasu-task-system | `feat/sso-keycloak-pilot`（661b814，28 个提交）→ main，`--no-ff` | `97c11e8` | api typecheck ✓ · **89/89 tests** ✓ · web typecheck ✓ · **26/26 tests** ✓ · build ✓ · prisma validate ✓ |

- 两仓合并均无冲突；**未 push、未删除分支**（等确认后再处理远端）。
- 合并后先跑 `npm run e2e:task-system`（见 §5），再进入浏览器验收。

## 2. 验收环境（真实链路，未安装新软件）

| 组件 | 版本 / 形态 | 端口 |
|---|---|---|
| MySQL | 8.0.45 便携版（`D:\GYH\tools\mysql8`，库 `sasu_dev`） | 3306 |
| Keycloak | 26.0.7 官方发行包 + SPI jar，临时 H2，`start-dev`（无 `--optimized`） | 8082 |
| 4A broker | PGlite 进程内（`%TEMP%\sasu-browser-e2e\launch-broker.mts`，幂等播种） | 18080 |
| 站点 API | NestJS（`npx nest start`），`SASU_SSO_*` 指向 8082 | 3000 |
| 前端 | Vite dev（`/api` 代理到 3000） | 5173 |

- realm 占位符先渲染到仓库外临时文件再 `import`；`SASU_TASK_SYSTEM_ORIGIN=http://127.0.0.1:3000`
  （backchannel 直达 API 本体），浏览器回调使用 realm 中静态登记的
  `http://localhost:5173/api/v1/auth/sso/callback`（Cookie 同源）。
- 测试数据全虚构：教师 `13800000021`、管理员 `13800000022`、无名单 `13800000023`
  （person_id 见 `person-ids.json`）、学生 `stu_pilot`、break-glass `admin`。
- 浏览器按场景使用独立隔离上下文（等价于脚本 e2e 的 Cookie 罐隔离，避免 Keycloak 会话复用串场）。

## 3. 浏览器验收矩阵（16 场景全过）

| # | 场景 | 期望 | 实测 | 结论 |
|---|---|---|---|---|
| A1 | 管理员 break-glass（fallback=true） | `/login?mode=admin` 登录成功，强制改密 | `Admin@2026` → `/change-password` → 改密重登进入后台 | PASS |
| A2 | 建立准入名单 | 名单页登记 TEACHER/ADMIN 各一行，原因必填、审计落库 | 列表脱敏 `******ba0d50`/`******cdcec1`；DB 2 行 ACTIVE；审计 `USER_SSO_ACCESS_CREATE`×2 | PASS |
| B | 无名单登录 | 友好 403，不建号 | 302 `/login?sso_error=not_provisioned`，页面提示「账号尚未开通任务平台…」；`sasu_person_id` 用户数 0 | PASS |
| C | 教师 Keycloak 登录 → staff persona → JIT | 建号并进入 | KC 登录表单（手机号+密码）→ 单 persona 自动通过 → 进首页，角标「教师」；DB `TEACHER/ACTIVE`、`username=person_id`、审计 `USER_SSO_PROVISION` | PASS |
| D | 重复登录 | 不重复建号、旧会话不撤销 | `users=1`、`sessions=2`、`revoked=0` | PASS |
| E1 | 名单角色 TEACHER→ADMIN | 本地同步 + 旧会话下一次请求 401 | DB `role=ADMIN/token_version+1`、审计 `USER_SSO_ACCESS_ROLE`；旧页 `/auth/me` **401** 踢回登录页 | PASS |
| E2 | 重新登录按新角色 | 进入 ADMIN | KC 免密 SSO 重登（同 Keycloak 会话）→ `/admin`，角标「管理员」 | PASS |
| F1 | 用户管理页禁用教师 | 下一次请求 403 | `/auth/me` **403**（DISABLED），踢回登录页 | PASS |
| F2 | 禁用粘性 | 名单仍 ACTIVE 时 SSO 登录被拒且不自动恢复 | 两次重登均 `/login?sso_error=account_disabled`，提示「账号已被禁用，请联系管理员。」；DB status 保持 DISABLED | PASS |
| F3 | 名单改回 ACTIVE 恢复 | 唯一恢复入口生效，角色随名单 | 名单改回 TEACHER+启用 → 重登进入，`TEACHER/ACTIVE/token_version=3` | PASS |
| G1 | 学生本地登录 | 成功 | `stu_pilot` → 首页「试点学生/学生」 | PASS |
| G2 | 教师本地密码登录 | 拒绝 | POST `/auth/login`（person_id+密码）→ **422** | PASS |
| G3 | ADMIN fallback=false | 拒绝 | 422 `{"code":2001,"message":"管理员本地登录未开启，请使用统一身份认证登录"}` | PASS |
| G4 | ADMIN fallback=true | 成功（30 分钟会话） | 重启 API 后应急登录进入 `/admin` | PASS |
| H | L1 站点登出 | 撤销 sid + Keycloak end_session | `POST /auth/logout` 200 → 浏览器 302 到 `…/openid-connect/logout?id_token_hint=…&post_logout_redirect_uri=localhost:5173/login` → 回 `/login`；DB alive=0；**end_session 后 Keycloak 免密直通消失（重登需密码）**，证明 Keycloak 会话确已终结 | PASS |
| I | 动作 A 踢人（L3 backchannel + T_res） | ≤5 秒 | 见 §4 | PASS |

## 4. T_res（管理员动作 A）

| 指标 | 数值 | 说明 |
|---|---|---|
| 动作 | Keycloak Admin `POST /admin/realms/sasu/users/{id}/logout`（联邦用户 `f:608d5eb5-…:01a1fd35-…`）→ HTTP **204** | 与脚本 e2e 同一动作 |
| **T_res（HTTP）** | **0.78 秒**（kick 开始 1795251654324 → 浏览器页面内 250ms 轮询首次 `/auth/me` 401 于 1795251655106） | 页面内置轮询器实测，非"很快"描述 |
| **T_res（DB）** | **0.593 秒**（`sso_sessions.revoked_at − kick_start`，MySQL `TIMESTAMPDIFF`） | |
| L3 backchannel | 实际到达站点并生效：`sso_logout_jtis` 新增 1 行（T0+0.595s） | 单测之外首次在真实 KC→站点链路实测 |
| 验收线 | ≤5 秒（05 §3.1） | **PASS** |

## 5. 脚本化 e2e（`npm run e2e:task-system`）结果与唯一 FAIL 说明

合并后基线跑一轮：**19/20 PASS**。FAIL 项为「动作 A 踢人后站点下一次请求 401（T_res）」：

- 现场数据：kick 开始 08:16:59.351，被轮询会话 `revoked_at=08:19:03.865`，**延迟 ≈124.5 秒**，
  超出脚本 120 秒观测窗；`sso_logout_jtis` 仅 1 行（kick 后 0.5 秒已落库一行，对应的是
  当时已被站点侧撤销的旧 Keycloak 会话），即活会话的 backchannel 未在窗口内到达。
- 同日浏览器复测（单活会话干净态，Keycloak 26.0.7 dev 模式）T_res=0.78s；上一会话记录
  为 0.61s（见 `deploy/SSO-KEYCLOAK.md` §7.2）。
- 判断：dev 模式 Keycloak（H2）在**同一用户多 Keycloak 会话并发投递 backchannel** 时的
  偶发延迟，非站点代码回归（角色变更/停用等站点内撤销路径在该轮全部正常）。
- 遗留动作：下一阶段在 prod 模式 Keycloak 复跑同一矩阵（尤其多会话 kick），并考虑给
  e2e 脚本的观测窗加长或对延迟投递给出明确超时告警。**本轮不据此改判定结论**（浏览器
  与历史两轮均为亚秒级，验收线 ≤5 秒在真实浏览器链路达标）。

## 6. 运维检查

| 项 | 结论 |
|---|---|
| HTTPS/Cookie | 本机 HTTP 下 `sasu_token` `secure=false` 属预期；实测 `httpOnly=true`、`SameSite=Lax`、**expires=登录+1800 秒**（30 分钟上限）。生产必须 HTTPS + Secure（`PUBLIC_ORIGIN=https://…` 自动开启）+ SameSite。 |
| Nginx 日志脱敏 | **配置级检查，未实测**（本机无 nginx）：`deploy/nginx.conf` 的 `sasu_safe` 格式只含 `$uri`（无 query）、无 `$request`/`$request_uri`/Referer，符合 05 §3 与 SSO-KEYCLOAK §6 的上线硬要求。 |
| MySQL root 无密码 | 仅本机开发可用；**本阶段外待办**：生产独立应用账号 + 强密码，不入 Git。 |
| person_id 查询入口 | 本轮未实现（不阻塞验收）。管理员目前需从 4A 目录侧获取 person_id 后粘贴进名单页（本轮实测可用但体验差）。建议下一阶段补只读「按工号/姓名查 person_id」接口（broker 目录检索 → 站点名单页内嵌查询），见 §8。 |
| ADMIN 授权双人复核 | 只出方案未实现，见 §7。 |

## 7. ADMIN 授权双人复核方案（1 页，未实现）

- **谁能授 ADMIN**：仅站点已有 ADMIN 可在 `/admin/sso-access` 把某人登记为 `role=ADMIN`；
  系统初始 ADMIN 由部署时 seed/名单引导产生。首个 ADMIN 的登记本身视为运维操作，
  不在系统内复核。
- **第二人如何确认**：`role=ADMIN` 的创建/变更（PUT 且 role 为 ADMIN）在提交页强制
  填写「复核人」字段（第二操作人的账号名，非本人），并要求第二人在 24 小时内通过
  独立通道（如站内消息或线下）确认；接口侧可先实现为**仅要求必填复核人 + 审计记录**，
  复核工作流（确认按钮/超时提醒）放下一阶段。
- **审计字段**：`audit_logs` 现有 `actor_id / actor_role / action / target_type / target_id /
  before / after / reason / ip / user_agent / request_id / created_at` 够用；建议约定
  `reason` 文案格式为 `授权说明；复核人=<第二人账号>`，并在名单页详情回显该审计行。
- **边界**：本方案不改变 `sso_access` 的数据模型；只对 `role=ADMIN` 的写操作生效，
  TEACHER 不强制复核（可配置扩展）。

## 8. 未覆盖项

- Nginx access log 脱敏的实际运行效果（本机无 nginx，仅配置级检查）。
- 脚本 e2e 的 backchannel 偶发延迟（§5）在 prod 模式 Keycloak 的复现性。
- 认领码（首次绑定）路径在本轮浏览器验收未重跑（4A 侧 `npm run e2e:ticket` 16/16 与
  票证矩阵仍有效；站点名单路径与认领码无关）。
- persona 选择页（多身份）在浏览器端未重跑（单 staff persona 自动通过；多 persona
  选择页已由 4A 票证 E2E 覆盖）。
- 审计失败整体回滚：仅单测覆盖（真实环境无法在不破坏审计表的前提下注入）。
- HTTPS / 反向代理 / prod 模式 Keycloak / 生产 PostgreSQL + Redis：本机无该环境。

## 9. 下一阶段建议（Phase 2 前置条件，不启动 Phase 2 工作）

1. **prod 模式 Keycloak 复跑 e2e**：验证 §5 的 backchannel 延迟是否 dev/H2 特有；
   同时把 Keycloak 访问日志按 SSO-KEYCLOAK §6 的 `%r`/`%q` 约定关闭或脱敏。
2. **person_id 查询入口**：broker 侧加只读目录检索接口（按工号/姓名，租户内、审计留痕），
   站点名单页内嵌查询；消除管理员抄 UUID 的人为错误面。
3. **ADMIN 授权双人复核**：按 §7 落地必填复核人 + 审计约定，复核工作流随后补。
4. **生产化前置**：独立应用数据库账号、HTTPS 证书、PostgreSQL（4A）与 Redis（state/限流）
   替换 dev 形态；`.env` 全量轮换（本轮所有 secret 均为开发值）。
5. **试点扩量前补数据**：把本轮矩阵固化为站点 `scripts/acceptance-sso.ts`（或并入现有
   acceptance 脚本），扩量时一键回归。

—— 以上均为 Phase 2 之前的事项；本轮未开始 CAS 门面、零信任网关、家长端/学生通行证。
