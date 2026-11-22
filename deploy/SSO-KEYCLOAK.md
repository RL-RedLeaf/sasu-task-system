# Keycloak 统一认证试点接入说明

> 上级文档：`README.md`  
> 版本：v0.4  
> 日期：2026-11-21

## 1. 范围与边界

- 试点对象：教师（`TEACHER`）与管理员（`ADMIN`）**全部走统一身份认证**。
- 学生继续使用站点本地账号、本地密码登录，本期不参与 SSO。
- 家长在站点没有业务角色，不纳入映射。
- Keycloak 是唯一 IdP 与会话权威，**只认证不授权**；站点只保留最长 30 分钟、可按 `sid` 撤销的应用会话。
- 授权（能否进入站点、站点角色）由站点本地 `sso_access` 名单决定；
  Keycloak 的 `active_persona=staff` 只用于登录时的身份门禁，ID token 中没有站点授权声明。
- 学生本地登录不受影响；教师一律禁止本地密码登录；管理员仅在
  `SASU_SSO_ADMIN_LOCAL_FALLBACK=true` 时保留 30 分钟 break-glass。

## 2. 账号映射与准入（JIT + sso_access）

唯一映射规则：

```text
ID token.sub  ->  sso_access.person_id  ->  users.sasu_person_id
```

- `sub` 是 Keycloak 侧终身不变的 `person_id`；站点先按 `sso_access.person_id`
  判定准入与角色，再按 `users.sasu_person_id` 唯一索引复用/建号。
- **首次 SSO 登录自动建号（JIT）**：名单有效且找不到 `sasu_person_id` 时由站点创建本地用户，
  不要求预先建号，也不提供人工绑定/解绑。
- 禁止按姓名、用户名、工号、手机号、邮箱匹配；不开放站点自助注册。
- 已存在的本地 `STUDENT` 即使 `sub` 相同也不会被自动提升为教师/管理员，直接 403。
- 准入与角色只认站点本地名单 `sso_access`（PRD v0.8）：

| sso_access 行 | 行为 |
|---|---|
| 不存在 | 403「未开通任务平台」，不建号、不签发会话 |
| `status=DISABLED` | 同上 403 |
| `role=TEACHER` + `ACTIVE` | 准入 `TEACHER` |
| `role=ADMIN` + `ACTIVE` | 准入 `ADMIN` |

- 本地 `users.role` 是请求期授权权威；每次 API 请求只读本地角色，**不信任 token 里的任何角色声明**。
- 名单角色与本地不一致（仅限 `ACTIVE` 账号）时，在下一次 SSO 登录的同一事务内同步：
  更新 `users.role`、`tokenVersion + 1`、撤销该用户全部站点会话，并写 `USER_SSO_ROLE_SYNC` 审计。
- **本地 `users.status=DISABLED` 是粘性的**：名单 `ACTIVE` 也不会在登录时自动恢复
  （403 `account_disabled`，不建会话、不 bump）；唯一恢复入口是管理员把 `sso_access`
  改回 `ACTIVE`（同事务恢复本地账号、`tokenVersion+1`、撤销旧站点会话）。
- JIT 并发首登由 `users.sasu_person_id` 唯一约束兜底：唯一冲突时重查复用，
  不返回 500、不产生两条用户。
- **人工绑定 API/UI 已退役；Keycloak client roles（`task-system-teacher` /
  `task-system-admin` 与 `task-system-client-roles` mapper）已于 2026-11-21 从 realm 删除**，
  不要再给任何用户分配站点 client roles，也不要重建该 mapper。

### 2.1 sso_access 名单维护与 JIT 流程

新增教师/管理员：

1. 站点管理员在「统一认证准入名单」页（`/admin/sso-access`）或
   `PUT /api/v1/admin/sso-access` 登记该用户的 `person_id`（= Keycloak `sub`，UUID）、
   角色（`TEACHER`/`ADMIN`）与名单状态，操作原因必填。**不需要在站点建号。**
2. 用户从登录页点击「统一身份认证登录」，完成 Keycloak 登录。
3. 站点校验 ID token（`iss` / `aud` / `nonce` / `exp` / RS256 签名）并确认
   `active_persona=staff`。
4. 站点按 `sub` 查 `sso_access`：不存在或非 `ACTIVE` → 403；存在则按 `role` 继续。
5. 站点按 `sub` 查 `users.sasu_person_id`：找到则复用；找不到则 JIT 建号。
6. 建号字段：

| 字段 | 取值 |
|---|---|
| `sasu_person_id` | ID token `sub` |
| `username` | `sub`（UUID；`users.username` 已扩到 64） |
| `name` | ID token `name`，缺失时用 `sub` 前 8 位 |
| `role` | `sso_access.role` |
| `status` | `ACTIVE` |
| `mustChangePassword` | `false` |
| `passwordHash` | 随机不可用 bcrypt 哈希 |

审计（复用 `audit_logs`，不另建表）：

| 动作 | 触发 | 说明 |
|---|---|---|
| `USER_SSO_ACCESS_CREATE` / `_UPDATE` / `_ROLE` / `_STATUS` / `_DELETE` | 管理员维护名单 | 与业务写入同一事务，审计失败整体回滚；`_STATUS`（含恢复 ACTIVE）是本地账号唯一的恢复入口 |
| `USER_SSO_PROVISION` | JIT 建号 | `source=sso-access` |
| `USER_SSO_ROLE_SYNC` | 登录时名单角色与本地不一致（仅 ACTIVE 账号） | `tokenVersion+1`、撤销站点会话；登录路径不存在状态同步/自动恢复 |

名单变更与本地账号联动（同一事务）：

| 名单操作 | 本地已有同 `person_id` 教师/管理员账号时 |
|---|---|
| 角色变化 | 同步 `users.role`、`tokenVersion+1`、撤销站点会话 |
| `status→DISABLED` | `users.status=DISABLED`（`disabled_reason` = 操作原因）、`tokenVersion+1`、撤销站点会话 |
| `status→ACTIVE` | 重新启用本地账号、`tokenVersion+1`、撤销旧站点会话 |
| 删除名单 | 本地账号禁用 + 撤销站点会话 |
| 本地是 STUDENT | **不动**（不自动提升）；下次 SSO 登录仍 403 |

撤权与回滚：

- 在名单中删除或停用该 `person_id` 后，该用户**下一次 SSO 登录**会被 403；其本地账号被
  禁用、已建立的站点会话立即撤销。需要连 Keycloak 会话一起结束时，在 Keycloak 执行
  Sign out（站点侧残留 ≤1800 秒）。
- 角色填错时改站点名单即可，用户重新登录同步；不得手工改 `users.role` 绕过审计。
- 账号禁用、离职等主入口是名单维护；用户管理页的禁用仍可用，禁用后下一次请求即 401/403。
  **用户管理页禁用是粘性的**：即使名单仍 `ACTIVE`，该账号的 SSO 登录也会被拒
  （`account_disabled`），不会在登录时被自动恢复；恢复必须走名单改回 `ACTIVE`。

存量账号注意：JIT **不会按用户名/工号合并**。上线前已存在但未绑定
`sasu_person_id` 的本地教师账号将无法再登录，也不会被首次 SSO 登录复用；
应在切换前禁用/归档，避免同一人出现新旧两个账号。管理员本地账号仅作为
break-glass 保留。

## 3. Keycloak client

4A 仓库 `keycloak/realm/sasu-realm.json` 中的 confidential client：

| 项 | 值 |
|---|---|
| `client_id` | `sasu-task-system` |
| 流程 | authorization code + PKCE S256 |
| redirect URI | `${SASU_TASK_SYSTEM_ORIGIN}/api/v1/auth/sso/callback` |
| 本机 redirect URI | `http://localhost:5173/api/v1/auth/sso/callback` |
| post logout URI | `${SASU_TASK_SYSTEM_ORIGIN}/login` |
| backchannel logout | `${SASU_TASK_SYSTEM_ORIGIN}/api/v1/auth/backchannel-logout` |
| 默认 scope | 含 `sasu-claims`（ID token 含 `sub` / `active_persona` / `current_student_id` / `tenant_id` 等） |
| client roles | **无**（2026-11-21 删除；Keycloak 只认证，站点授权看 `sso_access`） |
| secret | 仅由 `${SASU_TASK_SYSTEM_CLIENT_SECRET}` 注入 |

`SASU_TASK_SYSTEM_ORIGIN` 只写 scheme + host + 可选端口，不带末尾 `/`。真实 origin、client secret
只能写入部署环境，不得提交到 Git。

## 4. 站点环境变量

| 变量 | 说明 |
|---|---|
| `SASU_SSO_ENABLED` | 总开关，默认 `false`；开启时下列必填项缺失会拒绝启动 |
| `SASU_SSO_ISSUER` | Keycloak realm issuer，例如 `https://sso.example.edu.cn/realms/sasu` |
| `SASU_SSO_CLIENT_ID` | `sasu-task-system` |
| `SASU_SSO_CLIENT_SECRET` | confidential client secret，仅服务端注入 |
| `SASU_SSO_ID_TOKEN_KEY` | 独立于 `JWT_SECRET` 的随机串，至少 32 字节；仅用于加密 `id_token` |
| `SASU_SSO_REDIRECT_URI` | 必须与 realm 登记值逐字符一致 |
| `SASU_SSO_POST_LOGOUT_REDIRECT_URI` | 必须与 realm 的 post logout URI 一致 |
| `SASU_SSO_ADMIN_LOCAL_FALLBACK` | 默认 `false`；仅 `ADMIN` 可用本地密码 break-glass |
| `SASU_SSO_ADMIN_BASE_URL` | 管理员踢人（动作 B）用 Keycloak 根地址（如 `https://sso.example.edu.cn`，与 issuer 同主机）。可选配置，未配置时踢人接口 fail closed |
| `SASU_SSO_ADMIN_CLIENT_ID` | 管理员踢人专用 Admin client，固定 `sasu-task-system-admin`（service account，`view-users` + `manage-users`，与 OIDC 登录 client 分离，见 4A `keycloak/realm/README.md`） |
| `SASU_SSO_ADMIN_CLIENT_SECRET` | 上述 client 的 secret（realm 占位符 `${SASU_SITE_ADMIN_CLIENT_SECRET}`），仅服务端注入 |

### 管理员踢出全部会话（PRD AUTH-09，2026-11-22 新增）

- 端点：`POST /api/v1/admin/users/:id/revoke-sessions`，body `{ reason }`（必填），
  仅 `ADMIN`；响应 `Cache-Control: no-store`。
- 行为：查该用户全部 active `sso_sessions` → **逐 sid 调 Keycloak 动作 B**
  （`DELETE /admin/realms/{realm}/sessions/{sid}`，404 视为已消失计成功）→
  事务内本地撤销全部 `sso_sessions` + `tokenVersion+1` + 审计
  `USER_REVOKE_SESSIONS`（`after.sids` 只存前 8 位脱敏）→
  返回 `{ revoked, failed, partial, tResSeconds }`。
- **为什么不走动作 A**：Keycloak 26.0.7 的 `POST users/{id}/logout`（动作 A）在同一
  用户多会话时 backchannel logout 只投 1 个、其余丢失且无重试，dev/H2 与 prod/MySQL
  均复现（4A `docs/Keycloak联调记录.md` §2.6）；动作 B 逐 sid 定向撤销可靠。
- **partial 语义**：`failed > 0` 时 `partial=true`，前端以 warning 展示；无论 Keycloak
  侧成败，站点本地会话一律全部撤销（下一次请求即 401），Keycloak 侧成败只决定
  其他应用的会话是否同步终止。不谎报全部成功。
- Admin client 凭据缓存至 `exp-30s`；Keycloak 重启/换实例后首个 401 会清缓存重取并
  重试一次（自愈），仍失败才如实报 `failed`。

### 管理员 break-glass（仅故障手册临时开启）

- `SASU_SSO_ADMIN_LOCAL_FALLBACK` 生产默认必须为 `false`。
- 仅在 Keycloak 不可用、按故障手册执行应急登录时临时改为 `true`；恢复后立即改回
  `false` 并重启 API，不得作为常态配置。
- 管理员本地 break-glass 会话固定 **1800 秒**（Cookie `maxAge` 与 JWT `exp` 同步），
  不适用普通本地登录的 `SESSION_DAYS`。
- 学生本地登录不受 break-glass 开关影响，仍按 `SESSION_DAYS` 签发会话。

开启前执行 Prisma 迁移：

```bash
pnpm install --frozen-lockfile
pnpm db:migrate
```

迁移只新增 `users.sasu_person_id`、`sso_sessions`、`sso_logout_jtis`，不改写既有账号。

`SASU_SSO_ID_TOKEN_KEY` 与 `JWT_SECRET` 必须使用不同密钥。轮换后会无法解密轮换前
存入的 `sso_sessions.id_token_encrypted`；此时本地会话仍会撤销，但 Keycloak
end-session 会降级为 `client_id + post_logout_redirect_uri`（无 `id_token_hint`）。
因此轮换不会影响 L1 本地登出，但旧会话的 Keycloak 主动登出提示会退化。

## 5. HTTP 端点

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/v1/auth/sso/status` | 返回 `{ enabled }`，登录页据此显隐按钮 |
| `GET` | `/api/v1/auth/sso/start` | 生成 state / nonce / PKCE，写 5 分钟签名 httpOnly 临时 Cookie，302 到 Keycloak |
| `GET` | `/api/v1/auth/sso/callback` | 校验 state / nonce，code 换 token，验 ID token，按 `sso_access` 名单准入/JIT/同步角色，建 `sso_sessions`，签发含 `sid` 的 30 分钟站点 Cookie |
| `GET` | `/api/v1/admin/sso-access?query=&page=` | 名单列表（仅 ADMIN）；`person_id` 只下发脱敏值（`******` + 后 6 位） |
| `GET` | `/api/v1/admin/sso-access/:personId` | 名单详情，返回全量 `person_id`；入参支持全量 UUID 或列表的脱敏值 |
| `PUT` | `/api/v1/admin/sso-access` | 新增/更新名单 `{ personId, role, status, note?, reason }`；`reason` 必填；与审计同事务，并按 §2.1 联动本地账号 |
| `DELETE` | `/api/v1/admin/sso-access/:personId` | 撤销准入，body `{ reason }` 必填；本地教师/管理员账号同时禁用并撤销会话 |
| `GET` | `/api/v1/admin/users` | 只读展示 `ssoBound` 与 `sasuPersonIdMasked`（person_id 后 6 位）；不提供改绑接口 |
| `POST` | `/api/v1/auth/backchannel-logout` | 接收 `application/x-www-form-urlencoded` 的 `logout_token` |
| `POST` | `/api/v1/auth/logout` | 撤销当前 `sid`、清 Cookie，返回 Keycloak end-session URL |

ID token 使用 Keycloak JWKS + RS256 验签，校验 `iss`、`aud`、`exp`、`iat`、`nonce` 与 `sid`。
JWKS 缓存 10 分钟，未知 `kid` 强制刷新一次后仍未知则拒绝。

## 6. 登出链路

### L1：站点主动登出

1. 前端调用 `POST /api/v1/auth/logout`。
2. 服务端按当前 JWT 的 `sid` 撤销 `sso_sessions` 记录并清 `sasu_token` Cookie。
3. 服务端返回 Keycloak `end_session_endpoint` URL（`id_token_hint` + `post_logout_redirect_uri`）。
4. 前端用 `location.replace()` 跳转，避免把带 `id_token_hint` 的登出 URL 留在浏览器回退历史。

`id_token_hint` 是 OIDC 登出协议要求的 URL 参数，只用于这一次跳转；不得写日志、埋点、Referer 或持久化存储。

### 查询参数日志边界（上线硬要求）

`sasu_ticket`（Keycloak 登录）和 `id_token_hint`（RP 主动登出）属于协议查询参数，
不得为了“消除 URL 参数”修改 OIDC/Keycloak 协议；必须通过日志治理保证不留存。

- 应用侧：`endSessionUrl` 只在 `Cache-Control: no-store` 响应中返回，随后用
  `location.replace()` 跳转；禁止写入 `localStorage` / `sessionStorage`、埋点、错误上报或日志。
- 反向代理：禁止在 access log 使用 `$request`、`$request_uri`、`$args` 或原始 Referer。
  本仓库 `deploy/nginx.conf` 已改用不含 args 的安全格式：

```nginx
log_format sasu_safe '$remote_addr - $remote_user [$time_local] "$host" '
                     '"$request_method $uri $server_protocol" $status $body_bytes_sent '
                     '"$http_user_agent"';
access_log /var/log/nginx/access.log sasu_safe;
```

- Keycloak：生产环境关闭 HTTP access log，或把日志 pattern 中的原始请求行
  `%r` 与 query string `%q` 去掉；不得记录含 `sasu_ticket` 或 `id_token_hint` 的完整 URL。
- 代理与 Keycloak 的上游/下游日志都要执行同一规则；只在应用侧脱敏不算完成。

### L3：Keycloak 后端通道登出

`POST /api/v1/auth/backchannel-logout` 只接受表单字段 `logout_token`，不要求 Cookie 或 CSRF token。

校验项：

- JWKS + RS256 验签；
- `iss` 等于配置的 issuer；
- `aud` 包含 `sasu-task-system`；
- `exp` / `iat` 有效；
- `events` 含 `http://schemas.openid.net/event/backchannel-logout`；
- 拒绝任何带 `nonce` 的 token；
- `sid` / `sub` 至少一个；
- 有 `sid` 时精确撤销该会话，无 `sid` 时按 `sub` 撤销对应用户全部 SSO 会话；
- 同 `jti` 重复请求返回成功，不重复撤销。

### 残留边界

- Keycloak access token TTL：300 秒。
- 站点 SSO 应用 JWT / `sso_sessions` TTL：1800 秒。
- 管理员动作 A/B 若成功投递后端通道登出，站点在下一次受保护请求即拒绝该 `sid`。
- 管理员动作 C（全局 Sign out all active sessions）不投递后端通道登出，站点最长残留为 1800 秒；不得记作“5 秒内登出”。
- 本仓库只有自动化单测，尚未在真实 Keycloak + MySQL + 反向代理 + 浏览器环境实测 `T_res`，不得把测试用例通过写成 L3 实测结论。

## 7. 未覆盖项

- ~~真实浏览器 authorization code 回跳、跨域 Cookie、代理头与 HTTPS 行为未联调~~
  （2026-11-21 真实浏览器已完成：本机 HTTP 链路全矩阵通过，见 §7.3；HTTPS/代理仍属上线前事项）。
- `sso_access` 名单联动、JIT 首登、名单角色变更同步、并发首登唯一约束的
  **真实 MySQL + Keycloak + 浏览器**演练结果见 §7.2；未列出的项仍为未实测。
- ~~Keycloak 后端通道登出的实际投递、5 秒时限与管理员三种踢人动作未实测~~
  （2026-11-21 已实测动作 A + L3 投递 + T_res=0.78 秒，见 §7.3；动作 B/C 仍未实测）。
- 学生端未来若迁移到 Keycloak，需要重新评审 persona、学籍号与未成年人保护边界，不能直接复用本期教师映射。

### 7.1 真实联调发现（2026-11-21）

在临时 Keycloak 26.0.7 + H2（端口 8082）+ 4A PGlite broker 上已跑通：

- 授权码 + PKCE 登录页、教师 persona 选择、token 交换；
- ID token `sub` 等于 broker 的 `person_id`，`active_persona=staff`，`sid` 存在；
- 站点回调在名单无该 `person_id` 时落到 `/login?sso_error=not_provisioned`，未 JIT 建号。

**旧阻塞（已按新方案关闭）**：Keycloak 对联邦用户只读，Admin API 分配
`task-system-teacher` 返回 `unknown_error`
（`SasuUserAdapter$ReadOnlyStorageException`）。2026-11-21 起站点授权改为本地
`sso_access` 名单，不再要求 Keycloak 给联邦用户分配 client roles；realm 已删除
`task-system-teacher` / `task-system-admin` 与对应 mapper（见 4A 仓库
`keycloak/realm/README.md`），`SasuUserAdapter` 保持只读。

### 7.2 真实联调结果（2026-11-21，本轮）

> **同日修订**：本地禁用改为**粘性**（见 §2）——用户管理页禁用后，即使名单仍
> `ACTIVE`，SSO 登录返回 `account_disabled` 且不自动恢复；下表「名单恢复 ACTIVE」行
> （管理接口恢复路径）行为不变，矩阵其余结论不受影响。

环境：便携 MySQL 8.0.45（`sasu_dev`，`prisma migrate deploy` 含 `sso_access`）+ 站点 API
（`nest start`，`SASU_SSO_*` 指向临时 Keycloak）+ Keycloak 26.0.7/H2（8082，导入本轮
清理后的 realm）+ 4A broker（PGlite，18080，播种教师 person）。脚本化跑完整 OIDC
授权码流程（授权码 + PKCE + Cookie 罐），矩阵来自 4A 仓库
`scripts/e2e-task-system-site.ts`（**20/20 PASS**，另含本地登录与踢人项）：

| 用例 | 结果 |
|---|---|
| 站点 SSO 开关 `GET /sso/status` | PASS（enabled=true） |
| 名单无该 person_id → 登录 | PASS：302 `/login?sso_error=not_provisioned`，**未建号** |
| 名单 TEACHER + 首次 SSO 登录 | PASS：JIT 建号（username=sub、role=TEACHER、随机不可用密码），`/auth/me` 返回 TEACHER、`sso=true` |
| 重复登录 | PASS：users 计数不变，首个会话不被撤销 |
| 名单 ADMIN | PASS：JIT 为 ADMIN |
| 名单列表（仅 ADMIN） | PASS：只下发 `personIdMasked`（后 6 位），响应无 person_id 全量字段；教师会话访问返回 403 |
| 名单角色 TEACHER→ADMIN | PASS：本地 role 同步 + tokenVersion+1 + 审计 `USER_SSO_ACCESS_ROLE`；**旧会话下一次请求 401**；下次登录按 ADMIN 进入 |
| 名单停用 DISABLED | PASS：本地账号 DISABLED、站点会话撤销、旧请求 403、登录 302 not_provisioned |
| 名单恢复 ACTIVE | PASS：登录即重新启用并进入（role 随名单） |
| 名单撤销 DELETE | PASS：行删除 + 本地账号禁用 + 登录 403 |
| 学生本地登录 | PASS（stu_pilot） |
| 教师本地密码登录 | PASS：拒绝（422） |
| 管理员本地登录 fallback=false | PASS：422「管理员本地登录未开启」 |
| 管理员本地登录 fallback=true | PASS：200，JWT TTL=1800 秒，首登强制改密（break-glass 语义） |
| 管理员动作 A（Keycloak 全会话终止）→ 站点 | PASS：**T_res ≈ 0.61 秒**（HTTP 下一次请求 401；`sso_sessions.revoked_at` 确认 1.03 秒），≤5 秒达标 |
| L3 backchannel logout | PASS：`sso_logout_jtis` 落 1 行（幂等回执） |
| L1 站点登出 | PASS：撤销 sid、清 Cookie、返回 Keycloak end_session URL |

环境注意事项（复跑必读）：

- realm 的回调 / 登出回跳 / **backchannel logout URL 必须指向站点 API 本体**
  （联调拓扑为 `http://127.0.0.1:3000`）；指向未启动的 Vite dev server 会让 L3
  永远投递不到站点。
- API 进程内缓存了 `__system__` 系统 actor 的 id；联调中途清库（删 users）会让
  JIT 审计 FK 失败（500）。**清库后必须重启 API 再跑**。
- Keycloak `start-dev` 不接受 `--optimized`（`kc build` 后直接 `start-dev` 即可）。

仍未实测（不写为结论）：

- ~~真实浏览器（非脚本 Cookie 罐）下的 UI 流程、跨域 Cookie 与 HTTPS 行为~~
  （UI 流程已于同日下午在真实浏览器补测，见 §7.3；跨域 Cookie 与 HTTPS 仍属上线前事项）。
- 反向代理 Nginx access log 的实际脱敏效果。
- 审计失败整体回滚仅由单测覆盖（真实环境无法在不破坏审计表的前提下注入）。

### 7.3 真实浏览器验收（2026-11-21，本轮）

在 §7.2 同拓扑上补齐真实浏览器（Playwright，按场景隔离上下文）验收，16 场景全过；
动作 A 踢人 **T_res（HTTP）=0.78 秒、T_res（DB）=0.593 秒**（≤5 秒达标），L3 backchannel
实际到达站点并落 `sso_logout_jtis`。完整矩阵、T_res 口径、脚本 e2e 19/20 的唯一 FAIL
（backchannel 偶发延迟 ≈124.5 秒，dev/H2 多会话投递，需 prod 模式复核）与证据清单见
**`docs/Phase1-统一认证试点验收报告.md`**。浏览器端结论摘要：

- break-glass、名单维护（脱敏展示/原因必填/审计）、无名单友好 403、JIT、重复登录、
  角色变更旧会话 401、粘性禁用与唯一恢复入口、学生本地登录、教师本地密码拒绝、
  ADMIN fallback 关/开两态，全部与 §2 契约一致；
- L1 登出后 Keycloak 免密直通消失（重登需密码），证明 end_session 确已终结 Keycloak 会话；
- `sasu_token` 实测 `httpOnly` + `SameSite=Lax`，TTL=1800 秒；HTTP 下无 `Secure` 属预期。
