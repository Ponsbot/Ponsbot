import {describe,it,expect} from 'vitest';
import {automatedFeeFundingRequirements} from '../lib/automated-fee-funding';
describe('operational fee-wallet reserves',()=>{
  it('matches the launch-service floor without imposing it on other roles',()=>{
    expect(automatedFeeFundingRequirements(20_004_000n)).toEqual({admin:'3000000000000000',keeper:'110022000000000',guardian:'10000000000000',quoteAuthorizer:'0'});
  });
  it('scales reserves up during a base-fee spike rather than hiding funding risk',()=>{
    const r=automatedFeeFundingRequirements(10_000_000_000n);
    expect(BigInt(r.admin)).toBe(44_000_000_000_000_000n);
    expect(BigInt(r.keeper)).toBe(55_000_000_000_000_000n);
    expect(r.quoteAuthorizer).toBe('0');
  });
  it('refuses unknown or invalid gas prices',()=>{
    expect(()=>automatedFeeFundingRequirements(0n)).toThrow();expect(()=>automatedFeeFundingRequirements(-1n)).toThrow();
  });
});
