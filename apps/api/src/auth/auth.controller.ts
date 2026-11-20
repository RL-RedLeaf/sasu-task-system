import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { AuthService } from './auth.service';
import { ChangePasswordDto, LoginDto } from './dto';
import { COOKIE_NAME } from '../common/guards/auth.guard';
import { CurrentUser, requestMeta, type RequestUser } from '../common/guards/current-user.decorator';
import { Public } from '../common/guards/public.decorator';
import { SSO_TX_COOKIE, SSO_TX_TTL_SECONDS } from './sso.config';
import { SsoFlowError } from './sso.errors';
import { SsoService } from './sso.service';

/** 会话 Cookie：httpOnly + SameSite=Lax；PUBLIC_ORIGIN 为 https 时 Secure（PRD §11.2） */
function sessionCookieOptions(maxAgeSeconds: number): CookieOptions {
  const origin = process.env.PUBLIC_ORIGIN?.trim().toLowerCase();
  // 无域名/无证书的临时 HTTP 试用（如 http://IP:8080）必须显式关闭 Secure，否则浏览器不保存 Cookie；
  // 正式环境把 PUBLIC_ORIGIN 配成 https:// 即可恢复 Secure。
  const secure = origin ? origin.startsWith('https://') : process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: maxAgeSeconds * 1000,
    path: '/',
  };
}

function ssoTransactionCookieOptions(secure: boolean): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: SSO_TX_TTL_SECONDS * 1000,
    path: '/api/v1/auth/sso',
  };
}

const ALLOWED_SSO_ERRORS = new Set([
  'access_denied',
  'login_required',
  'invalid_scope',
  'server_error',
  'temporarily_unavailable',
  'invalid_state',
  'missing_code',
  'token_exchange_failed',
  'invalid_id_token',
  'invalid_logout_token',
  'persona_required',
  'missing_sid',
  'not_provisioned',
  'account_disabled',
  'sso_failed',
]);

function loginErrorLocation(code: string): string {
  return `/login?sso_error=${encodeURIComponent(ALLOWED_SSO_ERRORS.has(code) ? code : 'sso_failed')}`;
}

/** 业务准入失败同样回到登录页，避免浏览器直接看到 403 JSON。 */
function forbiddenLoginCode(error: ForbiddenException): string {
  return error.message.includes('禁用') ? 'account_disabled' : 'not_provisioned';
}

interface SsoCallbackQuery {
  code?: string;
  state?: string;
  error?: string;
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sso: SsoService,
  ) {}

  @Public()
  @HttpCode(200)
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(
      dto.username,
      dto.password,
      requestMeta(req).ip ?? 'unknown',
    );
    res.cookie(
      COOKIE_NAME,
      result.token,
      sessionCookieOptions(result.expiresInSeconds),
    );
    return { user: result.user };
  }

  @HttpCode(200)
  @Post('logout')
  async logout(
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    let endSessionUrl: string | null = null;
    if (user.sid) {
      ({ endSessionUrl } = await this.sso.logout(user.id, user.sid));
    } else {
      await this.auth.logout(user.id);
    }
    res.clearCookie(COOKIE_NAME, { path: '/' });
    return { endSessionUrl };
  }

  @Public()
  @Get('sso/status')
  ssoStatus() {
    return { enabled: this.sso.isEnabled };
  }

  @Public()
  @Get('sso/start')
  async ssoStart(@Res() res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    const result = await this.sso.beginLogin();
    res.cookie(
      SSO_TX_COOKIE,
      result.transactionToken,
      ssoTransactionCookieOptions(result.secure),
    );
    return res.redirect(302, result.authorizeUrl);
  }

  @Public()
  @Get('sso/callback')
  async ssoCallback(
    @Query() query: SsoCallbackQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    res.clearCookie(SSO_TX_COOKIE, { path: '/api/v1/auth/sso' });
    if (typeof query.error === 'string' && query.error) {
      return res.redirect(302, loginErrorLocation(query.error));
    }

    const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
    const transactionToken =
      typeof cookies?.[SSO_TX_COOKIE] === 'string'
        ? (cookies[SSO_TX_COOKIE] as string)
        : undefined;

    try {
      const result = await this.sso.completeLogin({
        code: typeof query.code === 'string' ? query.code : undefined,
        state: typeof query.state === 'string' ? query.state : undefined,
        transactionToken,
        ip: requestMeta(req).ip,
      });
      res.cookie(
        COOKIE_NAME,
        result.token,
        sessionCookieOptions(result.expiresInSeconds),
      );
      return res.redirect(302, '/');
    } catch (error) {
      if (error instanceof ForbiddenException) {
        return res.redirect(302, loginErrorLocation(forbiddenLoginCode(error)));
      }
      if (error instanceof SsoFlowError) {
        return res.redirect(302, loginErrorLocation(error.code));
      }
      throw error;
    }
  }

  @Public()
  @HttpCode(200)
  @Post('backchannel-logout')
  async backchannelLogout(
    @Headers('content-type') contentType: string | undefined,
    @Body('logout_token') logoutToken: string | undefined,
  ) {
    if (
      typeof contentType !== 'string' ||
      !contentType.toLowerCase().startsWith('application/x-www-form-urlencoded')
    ) {
      throw new BadRequestException('仅接受 application/x-www-form-urlencoded');
    }
    if (typeof logoutToken !== 'string' || !logoutToken || logoutToken.length > 16_384) {
      throw new BadRequestException('缺少 logout_token');
    }
    await this.sso.backchannelLogout(logoutToken);
    return {};
  }

  @Get('me')
  me(@CurrentUser() user: RequestUser) {
    return {
      id: user.id.toString(),
      username: user.username ?? '',
      name: user.name,
      role: user.role,
      mustChangePassword: user.mustChangePassword,
      sso: user.sso === true,
    };
  }

  @HttpCode(200)
  @Post('change-password')
  async changePassword(
    @CurrentUser() user: RequestUser,
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.changePassword(user.id, dto.oldPassword, dto.newPassword);
    res.clearCookie(COOKIE_NAME, { path: '/' });
    return {};
  }
}
