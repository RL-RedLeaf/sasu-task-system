# Keycloak 统一认证试点接入说明

> 上级文档：`README.md`  
> 版本：v0.2  
> 日期：2026-11-21

## 1. 范围与边界

- 试点对象：教师（`TEACHER`）与管理员（`ADMIN`）**全部走统一身份认证**。
- 学生继续使用站点本地账号、本地密码登录，本期不参与 SSO。
- 家长在站点没有业务角色，不纳入映射。
- Keycloak 是唯一 IdP 与会话权威；站点只保留最长 30 分钟、可按 `sid` 撤销的应用会话。
- 站点业务角色始终取本地 `users.role`；Keycloak 的 `active_persona=staff` 与 client roles 只用于登录时的准入/映射。
- 学生本地登录不受影响；教师一律禁止本地密码登录；管理员仅在
  `SASU_SSO_ADMIN_LOCAL_FALLBACK=true` 时保留 30 分钟 break-glass。

## 2. 账号映射与准入（JIT）

唯一映射规则：

```text
ID token.sub  ->  users.sasu_person_id
```

- `sub` 是 Keycloak 侧终身不变的 `person_id`，站点只按 `users.sasu_person_id` 唯一索引查找。
- **首次 SSO 登录自动建号（JIT）**：找不到 `sasu_person_id` 时由站点创建本地用户，
  不要求管理员预先建号，也不再提供人工绑定/解绑。
- 禁止按姓名、用户名、工号、手机号、邮箱匹配；不开放站点自助注册。
- 已存在的本地 `STUDENT` 即使 `sub` 相同也不会被自动提升为教师/管理员，直接 403。
- 只接受 `status=ACTIVE` 且本地角色非 `STUDENT` 的账号；禁用账号返回 403。
- 角色准入只认 `sasu-task-system` 的 client roles：

| client role | 本地角色 | 说明 |
|---|---|---|
| `task-system-admin` | `ADMIN` | 管理员；与 teacher 同时存在时管理员优先 |
| `task-system-teacher` | `TEACHER` | 教师 |
| 两者都没有 | — | 403「未开通任务平台」 |

- 本地 `users.role` 是授权权威；每次 API 请求只读本地角色，**不信任 token 里的 roles**。
- Keycloak 角色变化只在下一次 SSO 登录时同步到本地：更新 `users.role`、
  `tokenVersion + 1`，并写 `USER_SSO_ROLE_SYNC` 审计。
- JIT 并发首登由 `users.sasu_person_id` 唯一约束兜底：唯一冲突时重查复用，
  不返回 500、不产生两条用户。
- **人工绑定 API/UI 已退役**。例外只能通过调整 Keycloak client role 解决，
  不允许在站点数据库或管理端改 `sasu_person_id`。

### 2.1 Keycloak 角色分配与 JIT 流程

新增教师/管理员：

1. 在 Keycloak 管理台给该用户分配 `sasu-task-system` 的
   `task-system-teacher` 或 `task-system-admin`。**不需要在站点建号。**
2. 用户从登录页点击「统一身份认证登录」，完成 Keycloak 登录。
3. 站点校验 ID token（`iss` / `aud` / `nonce` / `exp` / RS256 签名）并确认
   `active_persona=staff`。
4. 站点按 `sub` 查 `users.sasu_person_id`：找到则复用；找不到则 JIT 建号。
5. 建号字段：

| 字段 | 取值 |
|---|---|
| `sasu_person_id` | ID token `sub` |
| `username` | `sub`（UUID；`users.username` 已扩到 64） |
| `name` | ID token `name`，缺失时用 `sub` 前 8 位 |
| `role` | client role 映射结果 |
| `status` | `ACTIVE` |
| `mustChangePassword` | `false` |
| `passwordHash` | 随机不可用 bcrypt 哈希 |

审计（复用 `audit_logs`，不另建表）：

| 字段 | JIT | 角色同步 |
|---|---|---|
| `action` | `USER_SSO_PROVISION` | `USER_SSO_ROLE_SYNC` |
| `actor` | 保留系统账号 `__system__`（DISABLED，不可登录） | 同左 |
| `target` | 新建用户 | 已有用户 |
| `after` | `sasuPersonId`、`username`、`role`、`source=keycloak-jit` | 新角色、`source=keycloak` |
| `before` | — | 旧角色 |
| `reason` | 首次统一认证登录自动建号（JIT） | client role 变化 |
| `ip` / `userAgent` / `requestId` | 来源 IP、UA、请求号 | 同左 |

撤权与回滚：

- 撤掉 Keycloak client role 后，该用户**下一次 SSO 登录**会被 403；已建立的站点会话
  最长保留 1800 秒，或被管理员禁用本地账号/结束 Keycloak 会话后立即失效。
- 角色填错时只改 Keycloak 角色，让用户重新登录同步；不得手工改 `users.role` 绕过审计。
- 账号禁用、离职等仍按站点现有用户管理流程处理，禁用后下一次请求即 401/403。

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
| client roles | `task-system-teacher` / `task-system-admin`；由 `task-system-client-roles` mapper 写入 ID token `roles` |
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
| `GET` | `/api/v1/auth/sso/callback` | 校验 state / nonce，code 换 token，验 ID token，按 client role JIT/同步角色，建 `sso_sessions`，签发含 `sid` 的 30 分钟站点 Cookie |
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

- 真实浏览器 authorization code 回跳、跨域 Cookie、代理头与 HTTPS 行为未联调。
- MySQL 未在本机启动，Prisma 迁移只做了 schema / 单测级验证。
- JIT 首登、client role 变更同步、并发首登唯一约束尚未在真实 Keycloak + MySQL + 浏览器环境演练。
- Keycloak 后端通道登出的实际投递、5 秒时限与管理员三种踢人动作未实测。
- 学生端未来若迁移到 Keycloak，需要重新评审 persona、学籍号与未成年人保护边界，不能直接复用本期教师映射。

### 7.1 真实联调发现（2026-11-21）

在临时 Keycloak 26.0.7 + H2（端口 8082）+ 4A PGlite broker 上已跑通：

- 授权码 + PKCE 登录页、教师 persona 选择、token 交换；
- ID token `sub` 等于 broker 的 `person_id`，`active_persona=staff`，`sid` 存在；
- 无 client role 时站点回调落到 `/login?sso_error=not_provisioned`，未 JIT 建号。

**阻塞**：Keycloak 对联邦用户只读。Admin API 分配 `task-system-teacher` 返回
`unknown_error`，Keycloak 日志为
`SasuUserAdapter$ReadOnlyStorageException: SASU federated user storage is read-only`，
因此真实 ID token 的 `roles` 为空。该问题属于 4A SPI / Keycloak 角色映射边界，
修好前不能把“教师 JIT 登录成功”写成实测结论；站点不得为通过联调而放宽 client role 准入。
