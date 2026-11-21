import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../common/guards/auth.guard';
import { CurrentUser, requestMeta, type RequestUser } from '../common/guards/current-user.decorator';
import { parsePage } from '../common/http/pagination';
import { DeleteSsoAccessDto, UpsertSsoAccessDto } from './dto';
import { SsoAccessService } from './sso-access.service';

/** 站点 SSO 授权名单管理（PRD v0.8）：仅 ADMIN；准入与角色都由 sso_access 决定。 */
@Controller('admin/sso-access')
@Roles('ADMIN')
export class SsoAccessController {
  constructor(private readonly access: SsoAccessService) {}

  @Get()
  async list(@Query() query: Record<string, unknown>) {
    const p = parsePage(query);
    return this.access.list({
      query: typeof query.query === 'string' ? query.query : undefined,
      page: p.page,
      pageSize: p.pageSize,
      skip: p.skip,
      take: p.take,
    });
  }

  @Get(':personId')
  detail(@Param('personId') personId: string) {
    return this.access.detail(personId);
  }

  @Put()
  async upsert(
    @CurrentUser() user: RequestUser,
    @Body() dto: UpsertSsoAccessDto,
    @Req() req: Request,
  ) {
    return this.access.upsert({ id: user.id, role: user.role }, dto, {
      ...requestMeta(req),
      userAgent: req.headers['user-agent'] as string | undefined,
    });
  }

  /** 删除（撤销准入）：DELETE 携带 JSON body { reason }，原因必填。 */
  @HttpCode(200)
  @Delete(':personId')
  async remove(
    @CurrentUser() user: RequestUser,
    @Param('personId') personId: string,
    @Body() dto: DeleteSsoAccessDto,
    @Req() req: Request,
  ) {
    await this.access.remove({ id: user.id, role: user.role }, personId, dto, {
      ...requestMeta(req),
      userAgent: req.headers['user-agent'] as string | undefined,
    });
    return {};
  }
}
