// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {PonsBotBridgedBuybackExecutor} from "../src/PonsBotBridgedBuybackExecutor.sol";
import {PonsBotPairedBuybackExecutor, IERC20PairedBuybackExecutor} from "../src/PonsBotPairedBuybackExecutor.sol";
import {MockPairedControl} from "./AutomatedFees.t.sol";
interface VmPortalFork {
    function envOr(string calldata,string calldata) external returns(string memory);
    function createSelectFork(string calldata) external returns(uint256);
    function prank(address) external;
    function skip(bool) external;
    function deal(address,uint256) external;
}
interface IPortalForkFactory { function poolManager() external view returns(address); }
interface IPortalForkV3 { function getPool(address,address,uint24) external view returns(address); }
interface IPortalFundingRouter { function execute(bytes calldata,bytes[] calldata,uint256) external payable; }
interface IPortalFundingQuoter {
    struct Params {address tokenIn;address tokenOut;uint256 amountIn;uint24 fee;uint160 sqrtPriceLimitX96;}
    function quoteExactInputSingle(Params calldata) external returns(uint256,uint160,uint32,uint256);
}

/// Opt-in local fork only. No signing, broadcasting, real launches or live writes.
contract PortalBridgeForkTest {
    VmPortalFork constant vm=VmPortalFork(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant USDG=0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant PONSBOT=0xB1E9b822b81bbbdab375F7f4D86e44fA04d12b07;
    address constant DEAD=0x000000000000000000000000000000000000dEaD;
    bool enabled;
    function setUp() public {
        string memory rpc=vm.envOr("PONS_PORTAL_FORK_RPC",string(""));
        enabled=bytes(rpc).length>0;
        if(enabled)vm.createSelectFork(rpc);
    }
    function check(address asset, bool v4, uint24 fee) internal {
        vm.skip(!enabled);
        MockPairedControl control=new MockPairedControl(address(this));
        address[9] memory wiring=[address(this),0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e,
            0x8876789976dEcBfCbBbe364623C63652db8C0904,0x000000000022D473030F116dDEE9F6B43aC78BA3,
            0xCaf681a66D020601342297493863E78C959E5cb2,0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73,
            address(control),PONSBOT,USDG];
        PonsBotBridgedBuybackExecutor executor=new PonsBotBridgedBuybackExecutor(wiring);
        executor.configureBridgeRoute(asset,v4?PonsBotPairedBuybackExecutor.PairRouteKind.V4Direct:PonsBotPairedBuybackExecutor.PairRouteKind.V3Direct,fee,v4?int24(5):int24(0));
        address source=v4?IPortalForkFactory(0x134216dE473810945cD63d6c874e7a5c42E64ced).poolManager()
            :IPortalForkV3(0x1f7d7550B1b028f7571E69A784071F0205FD2EfA).getPool(asset,USDG,fee);
        require(source!=address(0),"pool missing");
        // On this disposable fork only, seed the test from its canonical pool.
        vm.prank(source);require(IERC20PairedBuybackExecutor(asset).transfer(address(this),10**15));
        require(IERC20PairedBuybackExecutor(asset).approve(address(executor),10**15));
        uint256 beforeBurn=IERC20PairedBuybackExecutor(PONSBOT).balanceOf(DEAD);
        uint256 burned=executor.executeBuyback(asset,10**15,PONSBOT,DEAD,1,block.timestamp+120,abi.encode(uint256(1)));
        require(burned>0 && IERC20PairedBuybackExecutor(PONSBOT).balanceOf(DEAD)==beforeBurn+burned,"burn mismatch");
        require(IERC20PairedBuybackExecutor(asset).balanceOf(address(executor))==0,"input dust");
        require(IERC20PairedBuybackExecutor(USDG).balanceOf(address(executor))==0,"bridge dust");
        require(address(executor).balance==0,"native dust");
    }
    function testForkDKNG() public {check(0x0ef754390Ff70Ee1F2326B3be86f3E51BD0e425c,true,500);}
    function testForkMNST() public {check(0x22D8e3B004288DA6Da60195A17031eba47d537E7,false,3000);}
    function testForkDASH() public {check(0x9cEEd531991D5C04c69A2497056c4b3e984Bca4d,false,3000);}
    function testForkKO() public {check(0xd938E7a9DFC827151815F0caA2Da82dca01De137,false,3000);}
    function testForkHAS() public {check(0x4CB1967BF60DEeb4BE4D3274dC319958EFF2f0AA,true,500);}
    function testForkDPZ() public {check(0x999129F011665F03516186BbF1a61476BC531323,false,3000);}
    function testForkCMG() public {check(0x677406e6d47a78Dd9416Cad79D93f8551282e5f6,false,3000);}
    function testForkSBUX() public {check(0x176CdE2a6ae48dC6aF7C3b6FFf52b3f15CDda6d2,false,3000);}
    function testForkSONY() public {check(0x8B8dAa9d27741528F567221eD724aBB963D9aB26,true,500);}
    function testForkSPOT() public {check(0x94e1c8e6009F4E4717388c02Bed4C08f1Fce7407,true,500);}
    function testForkPEP() public {check(0x9B9C7ef9F0831DD4Af6dE6C525A04A792d577cC4,false,3000);}
    function testForkWsNET() public {check(0x63C12667638f2Ae6fC6ae09B43D98Ec84a8586eA,false,10000);}
    function funding(address asset) internal {
        vm.skip(!enabled);
        vm.deal(address(this),1 ether);
        address weth=0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
        uint256 ethIn=10**13;
        (uint256 usdQuoted,,,)=IPortalFundingQuoter(0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7).quoteExactInputSingle(
            IPortalFundingQuoter.Params(weth,USDG,ethIn,100,0));
        uint256 usdIn=usdQuoted*99/100;
        require(usdIn>0);
        bytes[] memory inputs=new bytes[](4);
        inputs[0]=abi.encode(address(2),ethIn);
        inputs[1]=abi.encode(address(2),ethIn,usdIn,abi.encodePacked(weth,uint24(100),USDG),false,new uint256[](0));
        bytes[] memory params=new bytes[](3);
        bool zeroForOne=USDG<asset;
        PonsBotPairedBuybackExecutor.PoolKey memory key=PonsBotPairedBuybackExecutor.PoolKey(zeroForOne?USDG:asset,zeroForOne?asset:USDG,500,5,address(0));
        params[0]=abi.encode(PonsBotPairedBuybackExecutor.ExactInputSingleParams(key,zeroForOne,uint128(usdIn),1,0,bytes("")));
        params[1]=abi.encode(asset,uint256(1));
        params[2]=abi.encode(USDG,usdIn,false);
        inputs[2]=abi.encode(hex"060f0b",params);
        inputs[3]=abi.encode(USDG,address(this),uint256(0));
        uint256 beforeAsset=IERC20PairedBuybackExecutor(asset).balanceOf(address(this));
        IPortalFundingRouter(0x8876789976dEcBfCbBbe364623C63652db8C0904).execute{value:ethIn}(hex"0b001004",inputs,block.timestamp+120);
        require(IERC20PairedBuybackExecutor(asset).balanceOf(address(this))>beforeAsset,"funding output missing");
    }
    function testForkFundingDKNG() public {funding(0x0ef754390Ff70Ee1F2326B3be86f3E51BD0e425c);}
    function testForkFundingHAS() public {funding(0x4CB1967BF60DEeb4BE4D3274dC319958EFF2f0AA);}
    function testForkFundingSONY() public {funding(0x8B8dAa9d27741528F567221eD724aBB963D9aB26);}
    function testForkFundingSPOT() public {funding(0x94e1c8e6009F4E4717388c02Bed4C08f1Fce7407);}
}
