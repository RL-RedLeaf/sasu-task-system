# 本地开发环境（便携 MySQL + 临时 Keycloak）

> 适用：本机联调，不用于生产。  
> 版本：v0.1 · 日期：2026-11-21

## 1. 便携 MySQL（已存在，未安装新组件）

| 项 | 值 |
|---|---|
| 版本 | MySQL 8.0.45（`D:\GYH\tools\mysql8\mysql-8.0.45-winx64`） |
| 配置 | `D:\GYH\tools\mysql8\my.ini` |
| 数据目录 | `D:\GYH\tools\mysql8\data` |
| 端口 | `3306` |
| 账号 | `root`，空密码（仅本机、仅开发） |
| 库 | `sasu_dev`（utf8mb4 / utf8mb4_unicode_ci） |

启动：

```powershell
Start-Process -FilePath 'D:\GYH\tools\mysql8\mysql-8.0.45-winx64\bin\mysqld.exe' `
  -ArgumentList '--defaults-file=D:\GYH\tools\mysql8\my.ini','--console' `
  -WindowStyle Hidden `
  -RedirectStandardOutput "$env:TEMP\sasu-mysql-out.log" `
  -RedirectStandardError "$env:TEMP\sasu-mysql-err.log"
```

验证：

```powershell
& 'D:\GYH\tools\mysql8\mysql-8.0.45-winx64\bin\mysql.exe' -h 127.0.0.1 -u root -e 'SELECT VERSION();'
```

站点 `apps/api/.env` 使用：

```dotenv
DATABASE_URL=mysql://root@127.0.0.1:3306/sasu_dev
```

**不要**把空密码 root 账号用于任何非本机环境；真实部署使用独立应用账号 + 强密码。

### 1.1 本地库重置记录（2026-11-21）

清理旧本地教师前已备份：

```text
BACKUP_DIR=C:\Users\guyuh\AppData\Local\Temp\sasu-db-backup-20261121-083838
BACKUP_FILE=sasu_dev.sql
SHA256=1C4BF0BC85F974AFDE2653D3D55D614FA2B2860DB3D3A619EE10F8EA897511AC
```

处理方式：整库重建（测试库），`DROP/CREATE sasu_dev` → `prisma migrate deploy` →
`prisma db seed` → 仅补 1 个测试学生 `stu_pilot`。**没有**运行 `db:demo`（它会重建
`tea_demo` 教师），因此 `role='TEACHER' AND sasu_person_id IS NULL` 为 0。

重建后账号：

| 账号 | 角色 | 用途 |
|---|---|---|
| `admin` | ADMIN | 本地 break-glass（`sasu_person_id` 为空） |
| `stu_pilot` | STUDENT | 学生本地登录回归 |

整库重建无需再 bump `token_version`。若保留旧库做清理，则必须执行：

```sql
UPDATE users SET token_version = token_version + 1 WHERE role IN ('TEACHER', 'ADMIN');
```

## 2. 临时 Keycloak（26.0.7 + H2）

解压目录与 JDK 17 见 4A 仓库 `keycloak/realm/README.md`；本机联调使用
`C:\Users\guyuh\AppData\Local\Temp\sasu-kc-run`，端口 `8082`。

Keycloak **不会展开** realm 里的 `${SASU_*}` 占位符：必须先渲染到仓库外临时文件，
再 `import --file <rendered>`。`start-dev` 不要传 `--optimized`（导入命令可以）。

## 3. 已知联调阻塞（2026-11-21）

- SPI 的 `SasuUserAdapter` 继承 `AbstractUserAdapter`，其 `grantRole` /
  `deleteRoleMapping` 默认抛 `ReadOnlyException`。用 Admin API 给联邦用户分配
  `task-system-teacher` 时 Keycloak 返回 `unknown_error`，服务端日志为
  `ReadOnlyStorageException: SASU federated user storage is read-only`。
- 因此真实 token 的 `roles` 为空，站点按规则返回 `/login?sso_error=not_provisioned`，
  **未建号、未签发会话**。这是准入规则生效，不是站点缺陷。
- 解决方向只能改 Keycloak/SPI（例如让联邦用户角色映射走本地存储），不能在站点放宽
  client role 校验或按用户名/手机号匹配。

## 4. 未验证项

- 真实浏览器（而非脚本）完成 JIT、角色变更同步、管理员踢人后的 `T_res` 秒数。
- 反向代理/Nginx access log 的实际脱敏效果。
