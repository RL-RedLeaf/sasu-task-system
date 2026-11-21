import { Module } from '@nestjs/common';
import { SsoAccessController } from './sso-access.controller';
import { SsoAccessService } from './sso-access.service';

@Module({
  controllers: [SsoAccessController],
  providers: [SsoAccessService],
  exports: [SsoAccessService],
})
export class SsoAccessModule {}
