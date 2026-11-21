# 本地开发环境（便携 MySQL + 临时 Keycloak）

> 适用：本机联调，不用于生产。  
> 版本：v0.2 · 日期：2026-11-21

## 1. 便携 MySQL（已存在，未安装新组件）

| 项 | 值 |
|---|---|
| 版本 | MySQL 8.0.45（发行包目录 `D:\GYH\tools\mysql8\mysql-8.0.45-winx64`，可执行文件在其 `bin\` 子目录） |
| 配置 | `D:\GYH\tools\mysql8\my.ini` |
| 数据目录 | `D:\GYH\tools\mysql8\data` |
| 端口 | `3306` |
| 账号 | `root`，空密码（**仅本机、仅开发**；不得用于生产/共享） |
| 库 | `sasu_dev`（utf8mb4 / utf8mb4_unicode_ci） |
| 备份 | 重建前备份见 §1.1 的 `BACKUP_DIR`；日常备份脚本 `deploy/backup.sh` 仅用于生产 |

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

停止（不删数据）：

```powershell
& 'D:\GYH\tools\mysql8\mysql-8.0.45-winx64\bin\mysqladmin.exe' -h 127.0.0.1 -u root shutdown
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
`prisma db seed` → 仅补 1 个测试学生 `stu_pilot`。**没有**运行 `db:demo`
（2026-11-21 起它有硬保护：需要 `NODE_ENV=development` 且 `ALLOW_DEMO_SEED=true`
才会执行，防止 `tea_demo` 教师被重建）。

重建后账号：

| 账号 | 角色 | 用途 |
|---|---|---|
| `admin` | ADMIN | 本地 break-glass（`sasu_person_id` 为空） |
| `stu_pilot` | STUDENT | 学生本地登录回归 |

本轮（2026-11-21 下午）在**保留**该库的情况下追加迁移
`20261121100000_sso_access`（只新增 `sso_access` 表与唯一索引，不改 `users`），
随后按联调需要插入了两条测试名单（教师/管理员各一，见 §3）。未整库重建、
无存量教师/管理员账号，因此**无需 bump `token_version`**。若保留旧库做清理，则必须执行：

```sql
UPDATE users SET token_version = token_version + 1 WHERE role IN ('TEACHER', 'ADMIN');
```

## 2. 临时 Keycloak（26.0.7 + H2）

解压目录与 JDK 17 见 4A 仓库 `keycloak/realm/README.md`；本机联调使用
`C:\Users\guyuh\AppData\Local\Temp\sasu-kc-run`，端口 `8082`。

Keycloak **不会展开** realm 里的 `${SASU_*}` 占位符：必须先渲染到仓库外临时文件，
再 `import --file <rendered>`。`start-dev` 不要传 `--optimized`（导入命令可以）。

## 3. 授权模型（2026-11-21 起：站点本地 sso_access）

- Keycloak 对 `sasu-task-system` **只认证**：`sub`（= person_id）、`active_persona=staff`、
  会话 `sid`；ID token 中没有站点授权声明。
- 站点准入与角色由本地 `sso_access` 名单决定（`person_id` + `role` + `status`）；
  管理端页面 `/admin/sso-access`，接口 `/api/v1/admin/sso-access`。
- realm 已删除 `task-system-teacher` / `task-system-admin` 与 `task-system-client-roles`
  mapper；**不要再给联邦用户分配站点 client roles**（SPI 的 `SasuUserAdapter` 保持只读，
  这是既定边界，不是待修复项）。
- 本地联调准备名单可用管理 API（管理员登录后 `PUT /api/v1/admin/sso-access`，
  原因必填）或临时 SQL：

```sql
INSERT INTO sso_access (person_id, role, status, note, created_by)
VALUES ('<测试教师 person_id>', 'TEACHER', 'ACTIVE', '本地联调', NULL);
```

历史阻塞记录（已按新方案关闭）：SPI `SasuUserAdapter` 只读导致 client role 无法分配
给联邦用户；解决方案不是改 SPI，而是把授权挪到站点 `sso_access`（见 4A 仓库
`docs/Keycloak联调记录.md` §2.4/§2.5）。

## 4. 未验证项

- ~~真实浏览器（而非脚本 Cookie 罐）完成 JIT、名单变更同步与管理页操作~~
  （2026-11-21 下午已在真实浏览器补测全矩阵并达标，含 T_res=0.78 秒，见
  `docs/Phase1-统一认证试点验收报告.md` 与 `SSO-KEYCLOAK.md` §7.3）。
- 反向代理/Nginx access log 的实际脱敏效果（`deploy/nginx.conf` 已静态核对，未实测）。

### 4.1 本轮联调后的库状态（2026-11-21）

联调在 `sasu_dev` 上产生过 JIT 教师/管理员账号与名单行；收尾已清理，恢复为
`admin` + `stu_pilot`（`stu_pilot` 密码本轮重置为 `StuPassw0rd`，仅供本地回归，
不是真实凭据）。清理口径：

```sql
DELETE FROM sso_sessions; DELETE FROM audit_logs; DELETE FROM sso_access;
DELETE FROM sso_logout_jtis;
DELETE FROM users WHERE sasu_person_id IS NOT NULL OR username='__system__';
```

**清库后必须重启 API**：API 进程内缓存 `__system__` 的 actor id，库被外部清空后
JIT 审计会因 FK 失败而 500。
