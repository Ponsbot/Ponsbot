import { describe, expect, it } from 'vitest';
import { XReadError, xSearchCursorRepair, xSnowflakeTime } from '../lib/x-search-cursor';
const now = Date.UTC(2026, 11, 15, 19);
const id = (time: number) => (((BigInt(time) - 1288834974657n) << 22n) + 4194303n).toString();
describe('bounded X recent-search recovery', () => {
  it('does not rewind a healthy cursor or create a first-poll backlog', () => {
    expect(xSearchCursorRepair({newestSeenPostId:id(now-60_000)},now)).toBeUndefined();
    expect(xSearchCursorRepair({},now)).toBeUndefined();
  });
  it('replaces the expired December 6 cursor with only a five-minute lookback', () => {
    const patch=xSearchCursorRepair({newestSeenPostId:'2129501844695068782'},now)!;
    expect(xSnowflakeTime(patch.newestSeenPostId)).toBe(now-300_000);
    expect(patch).toMatchObject({backlogPaginationFailures:0,searchCursorRecoveredAt:now});
    expect(Object.hasOwn(patch,'backlogPaginationToken')).toBe(true);
    expect(patch.backlogPaginationToken).toBeUndefined();
  });
  it.each(['bad',id(now+3600000),id(now-6*86400000)])('repairs unusable cursor %s without replaying old posts', value=>{
    expect(xSnowflakeTime(xSearchCursorRepair({newestSeenPostId:value},now)!.newestSeenPostId)).toBe(now-300000);
  });
  it('can repair an upstream boundary rejection before local expiry',()=>{
    expect(xSearchCursorRepair({newestSeenPostId:id(now-60000)},now,true)?.searchCursorRecoveredAt).toBe(now);
  });
  it('preserves actionable parameter diagnostics',()=>{
    const error=new XReadError(400,'/tweets/search/recent',{detail:'Invalid request',errors:[{message:"'since_id' must be a tweet id created after yesterday",parameters:{since_id:['1']}}]});
    expect(error.expiredSearchCursor).toBe(true);expect(error.message).toContain('HTTP 400');expect(error.message).toContain('created after');
  });
  it.each([401,403,429,500])('never treats HTTP %s as permission to discard the cursor',status=>{
    expect(new XReadError(status,'/tweets/search/recent',{errors:[{message:'created after',parameters:{since_id:['1']}}]}).expiredSearchCursor).toBe(false);
  });
  it('does not reset for an unrelated invalid search parameter',()=>{
    expect(new XReadError(400,'/tweets/search/recent',{errors:[{message:'Invalid query',parameters:{query:['x']}}]}).expiredSearchCursor).toBe(false);
  });
});
