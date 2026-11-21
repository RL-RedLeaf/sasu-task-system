import { type CanActivate, type ExecutionContext, Injectable, SetMetadata, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { Role } from '@sasu/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SsoConfigService } from '../../auth/sso.config';
import { IS_PUBLIC_KEY } from './public.decorator';

export const ROLES_KEY = 'sasu:roles';
/** 路由角色白名单；不标注 = 仅要求登录 */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

export interface RequestUser {
  id: bigint;
  role: Role;
  name: string;
  username?: string;
  mustChangePassword: boolean;
  /** 来自统一认证的账号（sasu_person_id 非空）；用于前端隐藏本地改密入口。 */
  sso?: boolean;
  sid?: string;
}

export type AuthedRequest = Request & { user?: RequestUser; requestId?: string };

export const COOKIE_NAME = 'sasu_token';
/** lastSeenAt 是观测字段，最多每 5 分钟写一次，避免每个请求都打库。 */
const LAST_SEEN_THROTTLE_MS = 5 * 60_000;

/** JWT(httpOnly Cookie) + DB 校验 token_version/status：禁用与改密后下一次请求即失效（PRD §7.1） */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
    private readonly ssoConfig: SsoConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const token = readCookie(req, COOKIE_NAME) ?? readBearer(req);
    if (!token) throw new UnauthorizedException('未登录');

    let payload: { sub?: string; tv?: number; sid?: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('登录已过期，请重新登录');
    }
    let userId: bigint;
    try {
      userId = BigInt(payload.sub ?? '');
    } catch {
      throw new UnauthorizedException('登录已过期，请重新登录');
    }
    if (userId <= 0n) throw new UnauthorizedException('登录已过期，请重新登录');

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.status !== 'ACTIVE') {
      throw new ForbiddenException('账号已被禁用，请联系管理员');
    }
    if (user.tokenVersion !== (payload.tv ?? -1)) {
      throw new UnauthorizedException('登录已过期，请重新登录');
    }

    const sid = typeof payload.sid === 'string' && payload.sid ? payload.sid : undefined;
    const adminLocalFallback =
      user.role === 'ADMIN' && this.ssoConfig.settings.adminLocalFallback;
    if (!sid) {
      if (user.role === 'TEACHER') {
        throw new UnauthorizedException('教师账号请使用统一身份认证登录');
      }
      if (user.role === 'ADMIN' && !adminLocalFallback) {
        throw new UnauthorizedException('管理员本地登录未开启，请使用统一身份认证登录');
      }
    }
    if (sid) {
      const session = await this.prisma.ssoSession.findUnique({ where: { sid } });
      if (
        !session ||
        session.userId !== user.id ||
        session.revokedAt !== null ||
        session.expiresAt.getTime() <= Date.now()
      ) {
        throw new UnauthorizedException('统一认证会话已失效，请重新登录');
      }
      if (Date.now() - session.lastSeenAt.getTime() >= LAST_SEEN_THROTTLE_MS) {
        try {
          await this.prisma.ssoSession.update({
            where: { id: session.id },
            data: { lastSeenAt: new Date() },
          });
        } catch {
          // lastSeenAt 是观测字段；写失败不能让已通过撤销/过期校验的请求误判登录有效。
        }
      }
    }

    req.user = {
      id: user.id,
      role: user.role,
      name: user.name,
      username: user.username,
      mustChangePassword: sid ? false : user.mustChangePassword,
      sso: Boolean(user.sasuPersonId),
      sid,
    };

    // 首登未改密：仅放行改密/登出/自身信息（PRD AUTH-02）
    const allowedWhileForced = ['/api/v1/auth/change-password', '/api/v1/auth/logout', '/api/v1/auth/me'];
    if (
      user.mustChangePassword &&
      !sid &&
      !allowedWhileForced.some((p) => (req.originalUrl ?? req.url ?? '').split('?')[0] === p)
    ) {
      throw new ForbiddenException('请先修改初始密码');
    }

    const required = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (required && !required.includes(user.role)) {
      throw new ForbiddenException('没有权限执行该操作');
    }
    return true;
  }
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

function readBearer(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  return undefined;
}
