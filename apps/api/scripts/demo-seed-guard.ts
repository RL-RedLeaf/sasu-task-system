/**
 * demo seed 硬保护（PRD v0.8）：演示数据会重建 tea_demo 等本地密码教师账号，
 * 与"教师一律走统一认证"的准入规则冲突。只在「本地开发 + 显式允许」时放行：
 *   NODE_ENV=development 且 ALLOW_DEMO_SEED=true
 * 其余情况一律拒绝（生产/CI/误执行都不会再生成 tea_demo）。
 */
export function canRunDemoSeed(env: {
  NODE_ENV?: string | undefined;
  ALLOW_DEMO_SEED?: string | undefined;
}): boolean {
  return env.NODE_ENV === 'development' && env.ALLOW_DEMO_SEED === 'true';
}

/** 拒绝时给操作者的原因提示 */
export function demoSeedBlockReason(env: {
  NODE_ENV?: string | undefined;
  ALLOW_DEMO_SEED?: string | undefined;
}): string {
  return (
    `[demo-seed] 已拒绝执行：演示数据会重建本地密码教师账号（tea_demo），` +
    `仅限本地开发。需要同时满足 NODE_ENV=development（当前 ${
      env.NODE_ENV ? env.NODE_ENV : '未设置'
    }）与 ALLOW_DEMO_SEED=true（当前 ${env.ALLOW_DEMO_SEED ?? '未设置'}）。`
  );
}
