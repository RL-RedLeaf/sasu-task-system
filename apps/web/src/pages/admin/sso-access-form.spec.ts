import { describe, expect, it } from 'vitest';
import {
  isValidPersonId,
  toUpsertPayload,
  validateAccessFields,
  validateAccessForm,
  validatePersonId,
} from './sso-access-form';

const UUID = '0193f100-0000-7000-8000-000000000001';

describe('准入名单校验', () => {
  it('person_id 必须是 UUID，大小写均可、首尾空格可容忍', () => {
    expect(isValidPersonId(UUID)).toBe(true);
    expect(isValidPersonId(UUID.toUpperCase())).toBe(true);
    expect(isValidPersonId(` ${UUID} `)).toBe(true);
    expect(isValidPersonId('t1001')).toBe(false);
    expect(isValidPersonId('0193f100-0000-7000-8000-00000000000z')).toBe(false);
    expect(isValidPersonId('')).toBe(false);
  });

  it('person_id 缺失与格式错误分别提示', () => {
    expect(validatePersonId('')).toBe('请输入 person_id（统一身份认证的唯一标识）');
    expect(validatePersonId('工号1001')).toContain('UUID');
    expect(validatePersonId(UUID)).toBeNull();
  });

  it('角色与状态必须是枚举值', () => {
    expect(validateAccessFields({ role: '', status: 'ACTIVE', reason: 'x' })).toBe('请选择站点角色');
    expect(validateAccessFields({ role: 'STUDENT' as never, status: 'ACTIVE', reason: 'x' })).toBe(
      '请选择站点角色',
    );
    expect(validateAccessFields({ role: 'TEACHER', status: '' as never, reason: 'x' })).toBe(
      '请选择名单状态',
    );
    expect(validateAccessFields({ role: 'ADMIN', status: 'DISABLED', reason: 'x' })).toBeNull();
  });

  it('操作原因必填且不超过 255 字', () => {
    expect(validateAccessFields({ role: 'TEACHER', status: 'ACTIVE', reason: '  ' })).toBe(
      '请填写操作原因（审计留痕必填）',
    );
    expect(
      validateAccessFields({ role: 'TEACHER', status: 'ACTIVE', reason: 'r'.repeat(256) }),
    ).toContain('255');
  });

  it('组合校验按顺序返回第一个错误', () => {
    expect(validateAccessForm({ personId: '', role: '', status: '' as never, reason: '' })).toBe(
      '请输入 person_id（统一身份认证的唯一标识）',
    );
    expect(
      validateAccessForm({ personId: 'bad', role: 'TEACHER', status: 'ACTIVE', reason: 'ok' }),
    ).toContain('UUID');
    expect(
      validateAccessForm({ personId: UUID, role: 'TEACHER', status: 'ACTIVE', reason: '开通试点' }),
    ).toBeNull();
  });

  it('组装请求体：person_id 小写化、空备注不下发、原因去首尾空格', () => {
    expect(
      toUpsertPayload({
        personId: ` ${UUID.toUpperCase()} `,
        role: 'TEACHER',
        status: 'ACTIVE',
        note: '  ',
        reason: ' 开通试点 ',
      }),
    ).toEqual({ personId: UUID, role: 'TEACHER', status: 'ACTIVE', reason: '开通试点' });
    expect(
      toUpsertPayload({
        personId: UUID,
        role: 'ADMIN',
        status: 'DISABLED',
        note: '兼任',
        reason: 'r',
      }).note,
    ).toBe('兼任');
  });
});
