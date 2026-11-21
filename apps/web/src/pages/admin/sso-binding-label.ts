import type { UserRow } from '@/api/admin';

/** 只读展示：JIT 账号的 person_id 只露后 6 位；管理端不提供改绑。 */
export function ssoBindingLabel(row: Pick<UserRow, 'ssoBound' | 'sasuPersonIdMasked'>): string {
  if (!row.ssoBound) return '未绑定';
  return row.sasuPersonIdMasked ? `已绑定 ${row.sasuPersonIdMasked}` : '已绑定';
}
