import { canRunDemoSeed, demoSeedBlockReason } from '../scripts/demo-seed-guard';

describe('demo seed 硬保护', () => {
  it('仅 NODE_ENV=development 且 ALLOW_DEMO_SEED=true 时放行', () => {
    expect(canRunDemoSeed({ NODE_ENV: 'development', ALLOW_DEMO_SEED: 'true' })).toBe(true);
  });

  it('生产 / 测试环境一律拒绝，即使显式 ALLOW_DEMO_SEED=true', () => {
    expect(canRunDemoSeed({ NODE_ENV: 'production', ALLOW_DEMO_SEED: 'true' })).toBe(false);
    expect(canRunDemoSeed({ NODE_ENV: 'test', ALLOW_DEMO_SEED: 'true' })).toBe(false);
    expect(canRunDemoSeed({ NODE_ENV: '', ALLOW_DEMO_SEED: 'true' })).toBe(false);
    expect(canRunDemoSeed({ ALLOW_DEMO_SEED: 'true' })).toBe(false);
  });

  it('未显式 ALLOW_DEMO_SEED=true 时拒绝（防误执行重建 tea_demo）', () => {
    expect(canRunDemoSeed({ NODE_ENV: 'development' })).toBe(false);
    expect(canRunDemoSeed({ NODE_ENV: 'development', ALLOW_DEMO_SEED: '1' })).toBe(false);
    expect(canRunDemoSeed({ NODE_ENV: 'development', ALLOW_DEMO_SEED: 'True' })).toBe(false);
    expect(canRunDemoSeed({ NODE_ENV: 'development', ALLOW_DEMO_SEED: '' })).toBe(false);
    expect(canRunDemoSeed({})).toBe(false);
  });

  it('拒绝原因包含两个开关的实际取值，便于操作者修正', () => {
    const reason = demoSeedBlockReason({ NODE_ENV: 'production' });
    expect(reason).toContain('production');
    expect(reason).toContain('ALLOW_DEMO_SEED=true');
    expect(reason).toContain('tea_demo');
  });
});
