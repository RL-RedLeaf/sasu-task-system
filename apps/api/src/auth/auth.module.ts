import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SsoConfigService } from './sso.config';
import { SsoService } from './sso.service';
import { SsoTokenVerifierService } from './sso-token-verifier.service';
import { KeycloakAdminClient } from './keycloak-admin.service';

@Module({
  imports: [
    // env 已在 main.ts 顶部 load-env 加载，这里直接读进程环境
    JwtModule.register({
      secret: process.env.JWT_SECRET as string,
      signOptions: {
        expiresIn: 24 * 3600 * (Number.parseInt(process.env.SESSION_DAYS || '7', 10) || 7),
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, SsoConfigService, SsoTokenVerifierService, SsoService, KeycloakAdminClient],
  exports: [AuthService, SsoConfigService, KeycloakAdminClient, JwtModule],
})
export class AuthModule {}
