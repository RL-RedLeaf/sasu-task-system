import { Injectable } from '@nestjs/common';
import type { Role } from '@sasu/shared';
import { ApiError } from '../common/errors/api.error';
import { AuditService } from '../common/audit/audit.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { maskSasuPersonId } from '../users/users.service';
import type {
  DeleteSsoAccessDto,
  SsoAccessRoleValue,
  SsoAccessStatusValue,
  UpsertSsoAccessDto,
} from './dto';

/** Keycloak sub 是 UUID（4A person_id）；不按用户名/工号/手机号/姓名匹配。 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 列表返回的脱敏值：****** + 后 6 位。详情接口接受它以定位行（管理端小数据量）。 */
const MASKED_RE = /^\*{6}[0-9a-f]{6}$/i;

/** 列表项：person_id 只下发脱敏值（后 6 位），详情接口才返回全量。 */
export interface SsoAccessListItem {
  id: string;
  personIdMasked: string;
  role: SsoAccessRoleValue;
  status: SsoAccessStatusValue;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** 站点本地账号（按 sasu_person_id 关联）；未登录过时为 null */
  localUser: {
    id: string;
    username: string;
    name: string;
    role: Role;
    status: 'ACTIVE' | 'DISABLED';
  } | null;
}

function normalizePersonId(raw: string): string {
  const personId = raw.trim().toLowerCase();
  if (!UUID_RE.test(personId)) {
    throw ApiError.of('VALIDATION_FAILED', 'personId 必须是 UUID（统一身份认证的 person_id）');
  }
  return personId;
}

@Injectable()
export class SsoAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(input: {
    query?: string;
    page: number;
    pageSize: number;
    skip: number;
    take: number;
  }): Promise<{ items: SsoAccessListItem[]; total: number; page: number; pageSize: number }> {
    const keyword = input.query?.trim();
    const where = keyword
      ? { OR: [{ personId: { contains: keyword } }, { note: { contains: keyword } }] }
      : {};
    const [rows, total] = await Promise.all([
      this.prisma.ssoAccess.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip: input.skip,
        take: input.take,
      }),
      this.prisma.ssoAccess.count({ where }),
    ]);
    const items = await this.withLocalUsers(rows);
    return { items, total, page: input.page, pageSize: input.pageSize };
  }

  /**
   * 详情：返回全量 person_id（列表只给脱敏值）。
   * 入参支持完整 UUID，也接受列表下发的脱敏值（******后6位）用于编辑/撤销前定位行；
   * 脱敏后缀撞库歧义时拒绝，要求管理员输入完整 person_id。
   */
  async detail(personIdRaw: string): Promise<SsoAccessListItem & { personId: string }> {
    const raw = personIdRaw.trim().toLowerCase();
    let access;
    if (UUID_RE.test(raw)) {
      access = await this.prisma.ssoAccess.findUnique({ where: { personId: raw } });
    } else if (MASKED_RE.test(raw)) {
      const suffix = raw.slice(-6);
      const matches = await this.prisma.ssoAccess.findMany({
        where: { personId: { endsWith: suffix } },
      });
      if (matches.length > 1) {
        throw ApiError.of('VALIDATION_FAILED', '脱敏值对应多行，请输入完整 person_id 查询');
      }
      access = matches[0] ?? null;
    } else {
      throw ApiError.of('VALIDATION_FAILED', 'personId 必须是 UUID（统一身份认证的 person_id）');
    }
    if (!access) throw ApiError.of('VALIDATION_FAILED', '未找到该 person_id 的授权记录');
    const [item] = await this.withLocalUsers([access]);
    return { ...item, personId: access.personId };
  }

  /**
   * 新增/更新授权名单（upsert）。与审计同一事务：审计失败整体回滚。
   * 本地已有同 sasu_person_id 的非学生账号时，同步 role/status、
   * tokenVersion + 1 并撤销其站点会话；STUDENT 一律不提升、不改动。
   */
  async upsert(
    operator: { id: bigint; role: Role },
    input: UpsertSsoAccessDto,
    meta: { ip?: string; userAgent?: string; requestId?: string },
  ): Promise<{ id: string; personId: string; role: SsoAccessRoleValue; status: SsoAccessStatusValue }> {
    const personId = normalizePersonId(input.personId);
    const now = new Date();

    const { access } = await this.prisma.$transaction(async (tx) => {
      const before = await tx.ssoAccess.findUnique({ where: { personId } });
      const access = await tx.ssoAccess.upsert({
        where: { personId },
        create: {
          personId,
          role: input.role,
          status: input.status,
          note: input.note ?? null,
          createdBy: operator.id,
          updatedBy: operator.id,
        },
        update: {
          role: input.role,
          status: input.status,
          note: input.note ?? null,
          updatedBy: operator.id,
        },
      });

      const roleChanged = before ? before.role !== input.role : false;
      const statusChanged = before ? before.status !== input.status : false;
      const localUser = await tx.user.findUnique({ where: { sasuPersonId: personId } });
      let userSynced: { role: Role; status: SsoAccessStatusValue } | null = null;

      // STUDENT 不自动提升；只有教师/管理员本地账号才跟随名单同步
      if (localUser && localUser.role !== 'STUDENT') {
        const needRole = roleChanged;
        const needDisable = input.status === 'DISABLED' && localUser.status !== 'DISABLED';
        const needEnable = input.status === 'ACTIVE' && localUser.status !== 'ACTIVE';
        if (needRole || needDisable || needEnable) {
          await tx.user.update({
            where: { id: localUser.id },
            data: {
              role: input.role,
              status: input.status,
              disabledReason: input.status === 'DISABLED' ? input.reason : null,
              tokenVersion: { increment: 1 }, // 下一次请求即失效（PRD AUTH-06）
            },
          });
          await tx.ssoSession.updateMany({
            where: { userId: localUser.id, revokedAt: null },
            data: { revokedAt: now },
          });
        }
        userSynced = { role: input.role, status: input.status };
      }

      await this.audit.logTx(tx, {
        actorId: operator.id,
        actorRole: operator.role,
        action: !before
          ? 'USER_SSO_ACCESS_CREATE'
          : roleChanged
            ? 'USER_SSO_ACCESS_ROLE'
            : statusChanged
              ? 'USER_SSO_ACCESS_STATUS'
              : 'USER_SSO_ACCESS_UPDATE',
        targetType: 'SSO_ACCESS',
        targetId: access.id,
        reason: input.reason,
        before: before
          ? {
              role: before.role,
              status: before.status,
              note: before.note,
              userRole: localUser?.role ?? null,
              userStatus: localUser?.status ?? null,
            }
          : null,
        after: {
          personId,
          role: access.role,
          status: access.status,
          note: access.note,
          userRole: localUser ? (userSynced?.role ?? localUser.role) : null,
          userStatus: localUser ? (userSynced?.status ?? localUser.status) : null,
          userSynced: userSynced !== null,
        },
        ...meta,
      });

      return { access };
    });

    return {
      id: access.id.toString(),
      personId,
      role: access.role,
      status: access.status,
    };
  }

  /**
   * 删除授权名单（撤销准入）。同一事务内：本地已有同 sasu_person_id 的
   * 非学生账号 → 禁用 + tokenVersion + 1 + 撤销站点会话；审计失败整体回滚。
   */
  async remove(
    operator: { id: bigint; role: Role },
    personIdRaw: string,
    dto: DeleteSsoAccessDto,
    meta: { ip?: string; userAgent?: string; requestId?: string },
  ): Promise<void> {
    const personId = normalizePersonId(personIdRaw);
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const before = await tx.ssoAccess.findUnique({ where: { personId } });
      if (!before) {
        throw ApiError.of('VALIDATION_FAILED', '未找到该 person_id 的授权记录');
      }
      await tx.ssoAccess.delete({ where: { personId } });

      const localUser = await tx.user.findUnique({ where: { sasuPersonId: personId } });
      let userStatus: string | null = localUser?.status ?? null;
      if (localUser && localUser.role !== 'STUDENT' && localUser.status !== 'DISABLED') {
        await tx.user.update({
          where: { id: localUser.id },
          data: {
            status: 'DISABLED',
            disabledReason: dto.reason,
            tokenVersion: { increment: 1 },
          },
        });
        await tx.ssoSession.updateMany({
          where: { userId: localUser.id, revokedAt: null },
          data: { revokedAt: now },
        });
        userStatus = 'DISABLED';
      }

      await this.audit.logTx(tx, {
        actorId: operator.id,
        actorRole: operator.role,
        action: 'USER_SSO_ACCESS_DELETE',
        targetType: 'SSO_ACCESS',
        targetId: before.id,
        reason: dto.reason,
        before: {
          role: before.role,
          status: before.status,
          note: before.note,
          userRole: localUser?.role ?? null,
          userStatus: localUser?.status ?? null,
        },
        after: {
          personId,
          deleted: true,
          userStatus,
        },
        ...meta,
      });
    });
  }

  /** 按 sasu_person_id 批量补齐本地账号信息；person_id 仍只下发脱敏值。 */
  private async withLocalUsers(
    rows: { id: bigint; personId: string; role: string; status: string; note: string | null; createdAt: Date; updatedAt: Date }[],
  ): Promise<SsoAccessListItem[]> {
    const personIds = rows.map((r) => r.personId);
    const users = personIds.length
      ? await this.prisma.user.findMany({
          where: { sasuPersonId: { in: personIds } },
          select: { id: true, sasuPersonId: true, username: true, name: true, role: true, status: true },
        })
      : [];
    const byPerson = new Map(users.filter((u) => u.sasuPersonId).map((u) => [u.sasuPersonId as string, u]));
    return rows.map((row) => {
      const u = byPerson.get(row.personId);
      return {
        id: row.id.toString(),
        personIdMasked: maskSasuPersonId(row.personId) as string,
        role: row.role as SsoAccessRoleValue,
        status: row.status as SsoAccessStatusValue,
        note: row.note,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        localUser: u
          ? {
              id: u.id.toString(),
              username: u.username,
              name: u.name,
              role: u.role,
              status: u.status,
            }
          : null,
      };
    });
  }
}
