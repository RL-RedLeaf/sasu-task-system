import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export type SsoAccessRoleValue = 'TEACHER' | 'ADMIN';
export type SsoAccessStatusValue = 'ACTIVE' | 'DISABLED';

export class UpsertSsoAccessDto {
  /** Keycloak sub = 4A person_id（UUID）；由服务端再做格式校验 */
  @IsString() @IsNotEmpty() @MaxLength(64) personId!: string;
  @IsIn(['TEACHER', 'ADMIN']) role!: SsoAccessRoleValue;
  @IsIn(['ACTIVE', 'DISABLED']) status!: SsoAccessStatusValue;
  @IsOptional() @IsString() @MaxLength(255) note?: string;
  /** 操作原因必填（审计留痕） */
  @IsString() @IsNotEmpty() @MaxLength(255) reason!: string;
}

export class DeleteSsoAccessDto {
  @IsString() @IsNotEmpty() @MaxLength(255) reason!: string;
}
