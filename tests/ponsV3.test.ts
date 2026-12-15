import { describe, expect, it } from "vitest";
import { zeroAddress } from "viem";
import { PONS_V3_FACTORY, isPonsV3Factory, ponsPoolId, ponsV3LaunchValue, ponsV3OpeningMinimum,selectPonsLaunchVersion } from "../lib/pons-v3";

describe("isolated Pons V3 launch primitives",()=>{
  it("pins new X launches without migrating older or prepared requests",()=>{
    const base={source:"x",createdAt:101,enabled:true,cutover:100,hasPrediction:false};
    expect(selectPonsLaunchVersion(base)).toBe(3);
    expect(selectPonsLaunchVersion({...base,createdAt:99})).toBe(2);
    expect(selectPonsLaunchVersion({...base,hasPrediction:true})).toBe(2);
    expect(selectPonsLaunchVersion({...base,source:"terminal"})).toBe(2);
    expect(selectPonsLaunchVersion({...base,enabled:false})).toBe(2);
    expect(selectPonsLaunchVersion({...base,cutover:NaN})).toBe(2);
    expect(selectPonsLaunchVersion({...base,pinned:2})).toBe(2);
    expect(selectPonsLaunchVersion({...base,pinned:3,enabled:false})).toBe(3);
  });
  it("never treats the old factory as V3",()=>{
    expect(isPonsV3Factory("0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e")).toBe(false);
    expect(isPonsV3Factory(PONS_V3_FACTORY.toLowerCase())).toBe(true);
  });
  it("only includes opening purchase in native transaction value",()=>{
    expect(ponsV3LaunchValue(50n,zeroAddress,100n)).toBe(150n);
    expect(ponsV3LaunchValue(50n,PONS_V3_FACTORY,100n)).toBe(50n);
    expect(()=>ponsV3LaunchValue(1n,zeroAddress,-1n)).toThrow();
  });
  it("sorts currencies for the pool identifier",()=>{
    expect(ponsPoolId(PONS_V3_FACTORY,zeroAddress,0,200,PONS_V3_FACTORY))
      .toBe(ponsPoolId(zeroAddress,PONS_V3_FACTORY,0,200,PONS_V3_FACTORY));
    expect(ponsPoolId(PONS_V3_FACTORY,zeroAddress,0,200,PONS_V3_FACTORY))
      .not.toBe(ponsPoolId(PONS_V3_FACTORY,zeroAddress,10000,200,PONS_V3_FACTORY));
  });
  it("derives a positive conservative dev-buy minimum",()=>{
    const minimum=ponsV3OpeningMinimum(10n**27n,-202000,10n**15n);
    expect(minimum).toBeGreaterThan(0n);
    expect(minimum).toBeLessThan(10n**27n);
    expect(ponsV3OpeningMinimum(10n**27n,-202000,0n)).toBe(0n);
    expect(()=>ponsV3OpeningMinimum(0n,-202000,1n)).toThrow();
  });
});
