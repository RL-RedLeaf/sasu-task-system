# Keycloak 统一认证试点接入说明

> 上级文档：`README.md`  
> 版本：v0.1  
> 日期：2026-11-20

## 1. 范围与边界

- 试点对象：教师（`TEACHER`）与管理员（`ADMIN`）。
- 学生继续使用站点本地账号、本地密码登录，本期不参与 SSO。
- 家长在站点没有业务角色，不纳入映射。
- Keycloak 是唯一 IdP 与会话权威；站点只保留最长 30 分钟、可按 `sid` 撤销的应用会话。
- 站点业务角色始终取本地 `users.role`。Keycloak 的 `active_persona=staff` 仅用于准入判断，不写入业务角色。
- 学生本地登录、管理员本地 break-glass 不受 SSO 用户 `sid` 校验影响；普通教师一旦绑定 `sasu_person_id`，本地密码登录立即禁用。

## 2. 账号映射

唯一映射规则：

```text
ID token.sub  ->  users.sasu_person_id
```

- `sub` 是 Keycloak 侧终身不变的 `person_id`，站点只按 `users.sasu_person_id` 唯一索引查找。
- 禁止按姓名、用户名、工号、手机号、邮箱匹配，禁止根据 token 内容自动建号。
- 只接受 `status=ACTIVE` 且本地角色为 `TEACHER` / `ADMIN` 的账号；找不到映射、角色不符或已禁用时返回 403「未开通统一认证」。
- `sasu_person_id` 只能由管理员依据已核准的账号清单人工绑定；上线前需明确绑定责任人与复核流程。
- **禁止给自己绑定或解绑**：操作人必须是目标账号之外的另一名 `ADMIN`。
- 绑定/解绑的审计与业务更新在**同一事务**：审计失败则操作失败，不允许"绑定成功但无记录"。
- 绑定/解绑都会撤销该用户全部 `sso_sessions` 并 `tokenVersion + 1`；该用户下一次请求即 401。

### 2.1 绑定 / 解绑流程（管理端）

入口：`用户管理 → 统一认证 → 绑定/解绑`，仅 `ADMIN` 可见，接口为：

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/v1/admin/users` | 列表返回 `ssoBound` 与 `sasuPersonIdMasked`（只保留 person_id 后 6 位） |
| `PUT` | `/api/v1/admin/users/{id}/sso-binding` | 手工绑定，body `{ personId, reason }` |
| `DELETE` | `/api/v1/admin/users/{id}/sso-binding` | 解除绑定，body `{ reason }` |

绑定规则：

- `personId` 必须是 UUID；服务端 `trim` 后校验，空值与非法格式直接拒绝。
- 目标账号必须 `ACTIVE`；已绑其他 person_id、或该 person_id 已绑其他账号时返回 `409`（`SSO_BINDING_CONFLICT`），不允许静默覆盖。
- 绑定成功后撤销该用户全部 `sso_sessions` 并 `tokenVersion + 1`，旧 `sid` 与旧本地 JWT 下一次请求即失效。
- 解绑同样撤销全部 `sso_sessions` 并 `tokenVersion + 1`；只清除 `sasu_person_id`，不改密码、不自动生成新密码。
- 禁止批量导入绑定、禁止按用户名/姓名/手机号自动匹配。

审计字段（复用 `audit_logs`，不另建表）：

| 字段 | 内容 |
|---|---|
| `actorId` / `actorRole` | 操作管理员 |
| `action` | `USER_SSO_BIND` / `USER_SSO_UNBIND` |
| `targetType` / `targetId` | `USER` / 目标账号 |
| `before` / `after` | 旧/新 `sasuPersonId`、撤销会话数、是否 bump tokenVersion |
| `reason` | 管理员填写的原因（必填） |
| `ip` / `userAgent` / `requestId` | 来源 IP、UA、请求号 |
| `createdAt` | 操作时间 |

操作建议：绑定与解绑至少双人复核——一人按已核准清单发起，另一人核对 person_id 与工号/姓名后确认；
原因字段写明清单批次或工单号。回滚方式：在管理端解绑后重新绑定正确 person_id，或直接按审计记录核对后
重新执行绑定；不得手工改数据库绕过审计。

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
| `GET` | `/api/v1/auth/sso/callback` | 校验 state / nonce，code 换 token，验 ID token，建 `sso_sessions`，签发含 `sid` 的 30 分钟站点 Cookie |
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
- `sasu_person_id` 已有管理端绑定/解绑接口与审计，但尚未在真实 MySQL + 浏览器环境做双人复核演练。
- Keycloak 后端通道登出的实际投递、5 秒时限与管理员三种踢人动作未实测。
- 学生端未来若迁移到 Keycloak，需要重新评审 persona、学籍号与未成年人保护边界，不能直接复用本期教师映射。
