import type { NormalizedError } from '@/api/http';

export interface SsoBindingFields {
  ssoBound: boolean;
  sasuPersonIdMasked: string | null;
}

const PERSON_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 行内展示：只展示脱敏后的 person_id 后 6 位。 */
export function ssoBindingLabel(row: SsoBindingFields): string {
  if (!row.ssoBound) return '未绑定';
  return row.sasuPersonIdMasked ? `已绑定 ${row.sasuPersonIdMasked}` : '已绑定';
}

/** 绑定入口只对 ADMIN 渲染（模板 v-if 依据）。 */
export function canManageSsoBinding(role: string | null | undefined): boolean {
  return role === 'ADMIN';
}

export function validatePersonId(raw: string): string | null {
  const value = raw.trim();
  if (!value) return '请输入统一身份 person_id';
  if (!PERSON_ID_PATTERN.test(value)) return 'person_id 必须是 UUID 格式';
  return null;
}

/** 409/403 明确提示，其余沿用后端 friendlyMessage，不吞错。 */
export function ssoBindingErrorMessage(error: unknown): string {
  const e = (error ?? {}) as Partial<NormalizedError>;
  const message = e.friendlyMessage ?? '操作失败';
  if (e.httpStatus === 409) return `绑定冲突：${message}`;
  if (e.httpStatus === 403) return `没有权限：${message}`;
  return message;
}

export type SsoActionResult = { ok: true } | { ok: false; error: string };

export interface SsoBindingActionsDeps {
  bindSso(id: string, personId: string, reason: string): Promise<unknown>;
  unbindSso(id: string, reason: string): Promise<unknown>;
  /** 成功后刷新列表；测试可用 spy 断言确实刷新。 */
  refresh(): void | Promise<void>;
}

export function createSsoBindingActions(deps: SsoBindingActionsDeps) {
  return {
    async bind(id: string, rawPersonId: string, rawReason: string): Promise<SsoActionResult> {
      const personId = rawPersonId.trim();
      const reason = rawReason.trim();
      const formatError = validatePersonId(personId);
      if (formatError) return { ok: false, error: formatError };
      if (!reason) return { ok: false, error: '请填写绑定原因' };
      try {
        await deps.bindSso(id, personId, reason);
      } catch (error) {
        return { ok: false, error: ssoBindingErrorMessage(error) };
      }
      await deps.refresh();
      return { ok: true };
    },

    async unbind(id: string, rawReason: string): Promise<SsoActionResult> {
      const reason = rawReason.trim();
      if (!reason) return { ok: false, error: '请填写解绑原因' };
      try {
        await deps.unbindSso(id, reason);
      } catch (error) {
        return { ok: false, error: ssoBindingErrorMessage(error) };
      }
      await deps.refresh();
      return { ok: true };
    },
  };
}
