/** sso_access 管理页的纯校验逻辑：personId 必须是 UUID、角色/状态枚举、原因必填。 */

export const PERSON_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SsoAccessRoleValue = 'TEACHER' | 'ADMIN';
export type SsoAccessStatusValue = 'ACTIVE' | 'DISABLED';

export const roleOptions: { label: string; value: SsoAccessRoleValue }[] = [
  { label: '教师', value: 'TEACHER' },
  { label: '管理员', value: 'ADMIN' },
];

export const statusOptions: { label: string; value: SsoAccessStatusValue }[] = [
  { label: '启用', value: 'ACTIVE' },
  { label: '停用', value: 'DISABLED' },
];

export const roleLabels: Record<SsoAccessRoleValue, string> = { TEACHER: '教师', ADMIN: '管理员' };
export const statusLabels: Record<SsoAccessStatusValue, string> = {
  ACTIVE: '启用',
  DISABLED: '停用',
};

/** Keycloak sub = 4A person_id（UUID）；不按用户名/工号/手机号/姓名匹配。 */
export function isValidPersonId(value: string): boolean {
  return PERSON_ID_RE.test(value.trim());
}

/** person_id 校验（新增时用；编辑时 person_id 不可改）。 */
export function validatePersonId(personId: string): string | null {
  if (!personId.trim()) return '请输入 person_id（统一身份认证的唯一标识）';
  if (!isValidPersonId(personId)) {
    return 'person_id 必须是 UUID（32 位十六进制、8-4-4-4-12 分段）';
  }
  return null;
}

/** 角色/状态/原因校验（新增与编辑共用）。 */
export function validateAccessFields(input: {
  role: SsoAccessRoleValue | '';
  status: SsoAccessStatusValue | '';
  reason: string;
}): string | null {
  if (input.role !== 'TEACHER' && input.role !== 'ADMIN') return '请选择站点角色';
  if (input.status !== 'ACTIVE' && input.status !== 'DISABLED') return '请选择名单状态';
  if (!input.reason.trim()) return '请填写操作原因（审计留痕必填）';
  if (input.reason.trim().length > 255) return '操作原因不能超过 255 字';
  return null;
}

/** 校验表单并返回错误文案；全部通过时返回 null。 */
export function validateAccessForm(input: {
  personId: string;
  role: SsoAccessRoleValue | '';
  status: SsoAccessStatusValue | '';
  reason: string;
}): string | null {
  return validatePersonId(input.personId) ?? validateAccessFields(input);
}

/** 组装 PUT /admin/sso-access 的请求体；personId 统一小写。 */
export function toUpsertPayload(input: {
  personId: string;
  role: SsoAccessRoleValue;
  status: SsoAccessStatusValue;
  note: string;
  reason: string;
}): { personId: string; role: SsoAccessRoleValue; status: SsoAccessStatusValue; note?: string; reason: string } {
  return {
    personId: input.personId.trim().toLowerCase(),
    role: input.role,
    status: input.status,
    ...(input.note.trim() ? { note: input.note.trim() } : {}),
    reason: input.reason.trim(),
  };
}
