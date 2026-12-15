// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {PonsBotCreatorBurnExecutorV3} from "../src/PonsBotCreatorBurnExecutorV3.sol";
import {CEToken,CEFactory,CERegistry,CEPermit,CERouter} from "./CreatorBurnExecutor.t.sol";

interface V3ExecVm {function deal(address,uint256) external;function prank(address) external;function etch(address,bytes calldata) external;}
contract CEV3Factory is CEFactory {
    address private overrideHook;
    function hookOf(address) external view returns(address){return overrideHook==address(0)?memeHook:overrideHook;}
    function setTokenHook(address h) external {overrideHook=h;}
}
contract CreatorBurnExecutorV3Test {
    V3ExecVm constant vm=V3ExecVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address public upstream=address(this);
    address public token;
    address public asset;
    bool public active=true;
    PonsBotCreatorBurnExecutorV3 executor;
    CEV3Factory factory;
    CEPermit permit;
    CERegistry registry;
    receive() external payable {}
    function setUp() public {
        vm.deal(address(this),10 ether);
        token=address(new CEToken());factory=new CEV3Factory();permit=new CEPermit();
        executor=new PonsBotCreatorBurnExecutorV3(address(this),address(factory),address(new CERouter(permit)),address(permit));
        registry=new CERegistry(address(executor));registry.register(address(this));executor.bindRegistry(address(registry));
        factory.configure(token,address(0),address(0),2);
    }
    function run(uint8 phase,uint256 minimum) external returns(uint256){
        return executor.buyAndBurn{value:asset==address(0)?1 ether:0}(asset,token,1 ether,minimum,abi.encode(phase));
    }
    function paired() private {
        asset=address(new CEToken());CEToken(asset).mint(address(this),2 ether);CEToken(asset).approve(address(executor),1 ether);
        factory.configure(token,address(0),asset,2);
    }
    function fails(uint8 phase,uint256 minimum) private {
        (bool ok,)=address(this).call(abi.encodeCall(this.run,(phase,minimum)));require(!ok,"unexpected success");
        require(CEToken(token).balanceOf(executor.DEAD())==0,"unexpected burn");
    }
    function testNativeInstantPoolBurnsVerifiedOutput() public {
        require(this.run(2,1)==2 ether);require(CEToken(token).balanceOf(executor.DEAD())==2 ether);
    }
    function testPairedInstantPoolClearsAllApprovals() public {
        paired();require(this.run(2,1)==2 ether);
        require(CEToken(asset).allowance(address(executor),address(permit))==0);
        require(permit.amount(asset,executor.router())==0);
        require(CEToken(asset).balanceOf(address(executor))==0);
    }
    function testNativeDonationCannotBeSpent() public {
        vm.deal(address(executor),3 ether);require(this.run(2,1)==2 ether);require(address(executor).balance==3 ether);
    }
    function testPairedDonationCannotBeSpent() public {
        paired();CEToken(asset).mint(address(executor),17);require(this.run(2,1)==2 ether);
        require(CEToken(asset).balanceOf(address(executor))==17);
    }
    function testWrongPerTokenHookRejectsRoute() public {factory.setTokenHook(address(new CEToken()));fails(2,1);}
    function testChangedFactoryCodeRejectsRoute() public {vm.etch(address(factory),hex"00");fails(2,1);}
    function testChangedRouterCodeRejectsRoute() public {vm.etch(executor.router(),hex"00");fails(2,1);}
    function testChangedPermitCodeRejectsRoute() public {vm.etch(address(permit),hex"00");fails(2,1);}
    function testChangedRegistryCodeRejectsRoute() public {vm.etch(address(registry),hex"00");fails(2,1);}
    function testChangedHookCodeRejectsRoute() public {vm.etch(executor.hook(),hex"00");fails(2,1);}
    function testUnregisteredCallerRejected() public {
        vm.prank(address(123));(bool ok,)=address(executor).call(abi.encodeCall(executor.buyAndBurn,(asset,token,1,1,abi.encode(uint8(2)))));require(!ok);
    }
    function testInactiveLayerRejected() public {active=false;fails(2,1);}
    function testWrongTokenRejected() public {factory.configure(address(123),address(0),asset,2);fails(2,1);}
    function testWrongPairRejected() public {factory.configure(token,address(0),address(123),2);fails(2,1);}
    function testStalePhaseRejected() public {fails(0,1);}
    function testMissingCurveCannotConsumeFunds() public {factory.configure(token,address(0),asset,0);fails(0,1);}
    function testMinimumEnforcedOnActualBurn() public {fails(2,3 ether);}
    function testRevertedPairedBurnRollsBackFundingAndApprovals() public {
        paired();fails(2,3 ether);require(CEToken(asset).balanceOf(address(this))==2 ether);
        require(CEToken(asset).balanceOf(address(executor))==0);
        require(CEToken(asset).allowance(address(executor),address(permit))==0);
        require(permit.amount(asset,executor.router())==0);
    }
    function testZeroMinimumRejected() public {fails(2,0);}
    function testMalformedRouteRejected() public {
        (bool ok,)=address(executor).call{value:1 ether}(abi.encodeCall(executor.buyAndBurn,(asset,token,1 ether,1,hex"00")));require(!ok);
    }
    function testRegistryCannotBeRebound() public {
        (bool ok,)=address(executor).call(abi.encodeCall(executor.bindRegistry,(address(registry))));require(!ok);
    }
}
