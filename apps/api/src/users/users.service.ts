import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { AuditService } from '../common/audit/audit.service';
import { ApiError } from '../common/errors/api.error';
import { SYSTEM_ACTOR_USERNAME } from '../common/system-actor';
import { Role } from '@sasu/shared';
import { Prisma } from '../generated/prisma/client';
import * as ExcelJS from 'exceljs';

const PERSON_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 列表只展示脱敏值：保留 person_id 后 6 位，避免把内部身份锚点全量下发。 */
export function maskSasuPersonId(personId: string | null): string | null {
  return personId ? `******${personId.slice(-6)}` : null;
}

function normalizePersonId(raw: string): string {
  const personId = raw.trim();
  if (!personId) throw ApiError.of('VALIDATION_FAILED', '统一身份标识不能为空');
  if (!PERSON_ID_PATTERN.test(personId)) {
    throw ApiError.of('VALIDATION_FAILED', '统一身份标识必须是 UUID 格式');
  }
  return personId;
}

function requireReason(raw: string): string {
  const reason = raw.trim();
  if (!reason) throw ApiError.of('VALIDATION_FAILED', '请填写操作原因');
  return reason;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
  );
}

export interface ImportRowResult {
  row: number;
  username?: string;
  error?: string;
}

export interface ImportSummary {
  batchId: string;
  totalRows: number;
  successRows: number;
  failedRows: number;
  /** 仅本次展示一次：username → 初始密码 */
  initialPasswords: { username: string; password: string }[];
  errors: ImportRowResult[];
}

/** Excel 导入（PRD AD-03）：模板列 姓名* / 学号工号* / 角色* / 班级部门 / 邮箱 */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  async list(query: {
    keyword?: string;
    role?: Role;
    status?: 'ACTIVE' | 'DISABLED';
    page: number;
    pageSize: number;
    skip: number;
    take: number;
  }) {
    const where = {
      username: { not: SYSTEM_ACTOR_USERNAME },
      ...(query.keyword
        ? {
            OR: [
              { username: { contains: query.keyword } },
              { name: { contains: query.keyword } },
              { className: { contains: query.keyword } },
            ],
          }
        : {}),
      ...(query.role ? { role: query.role } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { id: 'asc' },
        skip: query.skip,
        take: query.take,
        select: {
          id: true,
          username: true,
          name: true,
          role: true,
          className: true,
          email: true,
          status: true,
          mustChangePassword: true,
          lastLoginAt: true,
          violationCount: true,
          penaltyDebt: true,
          createdAt: true,
          sasuPersonId: true,
        },
      }),
      this.prisma.user.count({ where }),
    ]);
    const items = rows.map(({ sasuPersonId, ...row }) => ({
      ...row,
      ssoBound: sasuPersonId !== null,
      sasuPersonIdMasked: maskSasuPersonId(sasuPersonId),
    }));
    return { items, total };
  }

  async create(
    operator: { id: bigint; role: Role },
    input: { username: string; name: string; role: Role; className?: string; email?: string },
    meta: { ip?: string; requestId?: string },
  ) {
    const exists = await this.prisma.user.findUnique({ where: { username: input.username } });
    if (exists) throw ApiError.of('VALIDATION_FAILED', `学号/工号 ${input.username} 已存在`);
    const initial = this.auth.generateInitialPassword();
    const user = await this.prisma.user.create({
      data: {
        username: input.username,
        name: input.name,
        role: input.role,
        className: input.className,
        email: input.email,
        passwordHash: this.auth.hashPassword(initial),
        mustChangePassword: true,
      },
    });
    await this.audit.log({
      actorId: operator.id,
      actorRole: operator.role,
      action: 'USER_CREATE',
      targetType: 'USER',
      targetId: user.id,
      after: { username: user.username, role: user.role },
      ...meta,
    });
    return { id: user.id.toString(), initialPassword: initial };
  }

  async update(
    operator: { id: bigint; role: Role },
    targetId: bigint,
    input: { name?: string; className?: string; email?: string; role?: Role },
    meta: { ip?: string; requestId?: string },
  ) {
    const before = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!before) throw ApiError.of('VALIDATION_FAILED', '用户不存在');
    const after = await this.prisma.user.update({
      where: { id: targetId },
      data: {
        name: input.name ?? before.name,
        className: input.className ?? before.className,
        email: input.email ?? before.email,
        role: input.role ?? before.role,
      },
    });
    await this.audit.log({
      actorId: operator.id,
      actorRole: operator.role,
      action: 'USER_UPDATE',
      targetType: 'USER',
      targetId: targetId,
      before: { role: before.role, name: before.name },
      after: { role: after.role, name: after.name },
      ...meta,
    });
    return { id: after.id.toString() };
  }

  async setStatus(
    operator: { id: bigint; role: Role },
    targetId: bigint,
    disabled: boolean,
    reason: string | undefined,
    meta: { ip?: string; requestId?: string; userAgent?: string },
  ) {
    if (disabled && !reason) throw ApiError.of('VALIDATION_FAILED', '禁用账号必须填写原因');
    if (operator.id === targetId) throw ApiError.of('VALIDATION_FAILED', '不能禁用自己的账号');
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw ApiError.of('VALIDATION_FAILED', '用户不存在');
    await this.prisma.user.update({
      where: { id: targetId },
      data: {
        status: disabled ? 'DISABLED' : 'ACTIVE',
        disabledReason: disabled ? reason : null,
        tokenVersion: { increment: 1 }, // 下一次请求即失效（PRD AUTH-06）
      },
    });
    await this.audit.log({
      actorId: operator.id,
      actorRole: operator.role,
      action: disabled ? 'USER_DISABLE' : 'USER_ENABLE',
      targetType: 'USER',
      targetId,
      reason,
      before: { status: target.status },
      after: { status: disabled ? 'DISABLED' : 'ACTIVE' },
      ...meta,
    });
    return {};
  }

  /**
   * 管理员手工绑定 Keycloak person_id（= ID token sub）。
   * 只接受人工指定的单个账号与单个 person_id；不做任何自动匹配或批量绑定。
   */
  async bindSsoPersonId(
    operator: { id: bigint; role: Role },
    targetId: bigint,
    rawPersonId: string,
    rawReason: string,
    meta: { ip?: string; requestId?: string; userAgent?: string } = {},
  ) {
    if (operator.id === targetId) {
      throw ApiError.of(
        'FORBIDDEN',
        '不能给自己绑定统一认证，请由另一名管理员执行并复核',
      );
    }
    const personId = normalizePersonId(rawPersonId);
    const reason = requireReason(rawReason);

    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw ApiError.of('VALIDATION_FAILED', '用户不存在');
    if (target.status !== 'ACTIVE') {
      throw ApiError.of('VALIDATION_FAILED', '只有 ACTIVE 账号可以绑定统一身份');
    }
    if (target.sasuPersonId) {
      throw ApiError.of(
        'SSO_BINDING_CONFLICT',
        '该用户已绑定统一身份；如需变更请先解绑，不允许静默覆盖',
      );
    }
    const occupied = await this.prisma.user.findUnique({ where: { sasuPersonId: personId } });
    if (occupied) {
      throw ApiError.of('SSO_BINDING_CONFLICT', '该统一身份已绑定其他账号，请先核实');
    }

    let revokedSessions = 0;
    try {
      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.user.updateMany({
          where: { id: targetId, status: 'ACTIVE', sasuPersonId: null },
          data: { sasuPersonId: personId, tokenVersion: { increment: 1 } },
        });
        if (updated.count !== 1) {
          throw ApiError.of('SSO_BINDING_CONFLICT', '账号状态已变化，请刷新后重试');
        }
        // 绑定关系变化后，旧 sid 不得继续沿用旧映射。
        const revoked = await tx.ssoSession.updateMany({
          where: { userId: targetId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        revokedSessions = revoked.count;
        await this.audit.logTx(tx, {
          actorId: operator.id,
          actorRole: operator.role,
          action: 'USER_SSO_BIND',
          targetType: 'USER',
          targetId,
          reason,
          before: { sasuPersonId: null },
          after: { sasuPersonId: personId, revokedSessions, tokenVersionBumped: true },
          ...meta,
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw ApiError.of('SSO_BINDING_CONFLICT', '该统一身份已绑定其他账号，请先核实');
      }
      throw error;
    }

    return {
      id: targetId.toString(),
      ssoBound: true,
      sasuPersonIdMasked: maskSasuPersonId(personId),
      revokedSessions,
    };
  }

  /**
   * 解除统一身份绑定：清除映射、撤销全部 SSO 会话并 bump tokenVersion。
   * 不生成新密码；账号回到本地密码登录（依赖已有的 password_hash）。
   */
  async unbindSsoPersonId(
    operator: { id: bigint; role: Role },
    targetId: bigint,
    rawReason: string,
    meta: { ip?: string; requestId?: string; userAgent?: string } = {},
  ) {
    if (operator.id === targetId) {
      throw ApiError.of(
        'FORBIDDEN',
        '不能给自己解除统一认证绑定，请由另一名管理员执行并复核',
      );
    }
    const reason = requireReason(rawReason);
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw ApiError.of('VALIDATION_FAILED', '用户不存在');
    if (!target.sasuPersonId) {
      throw ApiError.of('SSO_BINDING_CONFLICT', '该用户尚未绑定统一身份');
    }

    let revokedSessions = 0;
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id: targetId, sasuPersonId: { not: null } },
        data: { sasuPersonId: null, tokenVersion: { increment: 1 } },
      });
      if (updated.count !== 1) {
        throw ApiError.of('SSO_BINDING_CONFLICT', '绑定状态已变化，请刷新后重试');
      }
      const revoked = await tx.ssoSession.updateMany({
        where: { userId: targetId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      revokedSessions = revoked.count;
      await this.audit.logTx(tx, {
        actorId: operator.id,
        actorRole: operator.role,
        action: 'USER_SSO_UNBIND',
        targetType: 'USER',
        targetId,
        reason,
        before: { sasuPersonId: target.sasuPersonId },
        after: { sasuPersonId: null, revokedSessions, tokenVersionBumped: true },
        ...meta,
      });
    });
    return {
      id: targetId.toString(),
      ssoBound: false,
      sasuPersonIdMasked: null,
      revokedSessions,
    };
  }

  async import(
    operator: { id: bigint; role: Role },
    fileBuffer: Buffer,
    meta: { ip?: string; requestId?: string },
  ): Promise<ImportSummary> {
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(fileBuffer as unknown as ExcelJS.Buffer);
    } catch {
      throw new BadRequestException('无法解析 Excel 文件，请使用下载的模板');
    }
    const sheet = workbook.worksheets[0];
    if (!sheet) throw new BadRequestException('Excel 中没有工作表');

    const roleMap: Record<string, Role> = {
      学生: 'STUDENT',
      教师: 'TEACHER',
      管理员: 'ADMIN',
    };

    const batch = await this.prisma.importBatch.create({
      data: { fileName: 'users.xlsx', createdBy: operator.id },
    });

    const initialPasswords: { username: string; password: string }[] = [];
    const errors: ImportRowResult[] = [];
    let successRows = 0;
    let totalRows = 0;

    // 从第 2 行开始读（第 1 行为表头）
    for (let r = 2; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const name = cellText(row.getCell(1));
      const username = cellText(row.getCell(2));
      const roleText = cellText(row.getCell(3));
      const className = cellText(row.getCell(4));
      const email = cellText(row.getCell(5));
      if (!name && !username && !roleText) continue; // 整行空跳过
      totalRows++;
      const rowNum = r;

      const role = roleMap[roleText];
      const rowError = !name
        ? '姓名为空'
        : !username
          ? '学号/工号为空'
          : !role
            ? `角色必须是：学生 / 教师 / 管理员`
            : null;

      if (rowError) {
        errors.push({ row: rowNum, username: username || undefined, error: rowError });
        await this.prisma.importError.create({
          data: {
            batchId: batch.id,
            rowNum,
            reason: rowError,
            rawData: { name, username, roleText, className, email } as never,
          },
        });
        continue;
      }

      const exists = await this.prisma.user.findUnique({ where: { username } });
      if (exists) {
        const reason = `学号/工号 ${username} 已存在，跳过`;
        errors.push({ row: rowNum, username, error: reason });
        await this.prisma.importError.create({
          data: { batchId: batch.id, rowNum, reason, rawData: { username } as never },
        });
        continue;
      }

      const password = this.auth.generateInitialPassword();
      await this.prisma.user.create({
        data: {
          username,
          name,
          role,
          className: className || null,
          email: email || null,
          passwordHash: this.auth.hashPassword(password),
          mustChangePassword: true,
        },
      });
      initialPasswords.push({ username, password });
      successRows++;
    }

    await this.prisma.importBatch.update({
      where: { id: batch.id },
      data: { totalRows, successRows, failedRows: errors.length, fileName: `users-${batch.id}.xlsx` },
    });
    await this.audit.log({
      actorId: operator.id,
      actorRole: operator.role,
      action: 'USER_IMPORT',
      targetType: 'IMPORT_BATCH',
      targetId: batch.id,
      after: { totalRows, successRows, failedRows: errors.length },
      ...meta,
    });

    return {
      batchId: batch.id.toString(),
      totalRows,
      successRows,
      failedRows: errors.length,
      initialPasswords,
      errors,
    };
  }

  async export(): Promise<Buffer> {
    const users = await this.prisma.user.findMany({
      orderBy: { id: 'asc' },
      select: {
        username: true,
        name: true,
        role: true,
        className: true,
        email: true,
        status: true,
        violationCount: true,
        createdAt: true,
      },
    });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('users');
    ws.columns = [
      { header: '学号/工号', key: 'username', width: 16 },
      { header: '姓名', key: 'name', width: 12 },
      { header: '角色', key: 'role', width: 10 },
      { header: '班级/部门', key: 'className', width: 20 },
      { header: '邮箱', key: 'email', width: 24 },
      { header: '状态', key: 'status', width: 10 },
      { header: '违约次数', key: 'violationCount', width: 10 },
      { header: '创建时间', key: 'createdAt', width: 20 },
    ];
    for (const u of users) ws.addRow(u);
    const buffer = await wb.xlsx.writeBuffer();
    return Buffer.from(buffer as ArrayBuffer);
  }

  /** 导入模板（AD-03：下载模板） */
  templateBuffer(): Buffer {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('users');
    ws.columns = [
      { header: '姓名*', key: 'name', width: 14 },
      { header: '学号/工号*', key: 'username', width: 16 },
      { header: '角色*', key: 'role', width: 10 },
      { header: '班级/部门', key: 'className', width: 20 },
      { header: '邮箱', key: 'email', width: 24 },
    ];
    ws.addRow({ name: '张三', username: '2025001', role: '学生', className: '五年级1班', email: '' });
    return Buffer.from(wb.xlsx.writeBuffer() as unknown as ArrayBuffer);
  }
}

function cellText(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && 'text' in (v as object)) return String((v as { text: unknown }).text).trim();
  if (typeof v === 'object' && 'result' in (v as object)) return String((v as { result: unknown }).result).trim();
  return String(v).trim();
}
