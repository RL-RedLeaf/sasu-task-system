export type SsoFlowErrorCode =
  | 'invalid_state'
  | 'missing_code'
  | 'token_exchange_failed'
  | 'invalid_id_token'
  | 'invalid_logout_token'
  | 'persona_required'
  | 'missing_sid';

export type SsoAccessErrorCode = 'account_disabled' | 'not_provisioned';

/** 仅供登录回跳映射为 sso_error 的固定错误码，不携带任何 token 或上游原文。 */
export class SsoFlowError extends Error {
  constructor(public readonly code: SsoFlowErrorCode) {
    super('统一认证登录失败');
    this.name = 'SsoFlowError';
  }
}
