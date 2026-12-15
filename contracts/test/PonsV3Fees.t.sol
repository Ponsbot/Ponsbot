// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {PonsBotFeeVaultV3} from "../src/PonsBotFeeVaultV3.sol";
import {PonsBotFeeVault} from "../src/PonsBotFeeVault.sol";
import {PonsBotFeeVaultFactory} from "../src/PonsBotFeeVaultFactory.sol";
import {PonsBotFeeControl} from "../src/PonsBotFeeControl.sol";
import {PonsBotBuybackAdapter} from "../src/PonsBotBuybackAdapter.sol";
import {MockToken,MockEscrow,MockPonsFactory,MockRouter} from "./AutomatedFees.t.sol";
interface VmV3 {function deal(address,uint256) external;function prank(address) external;function addr(uint256) external returns(address);function sign(uint256,bytes32) external returns(uint8,bytes32,bytes32);function expectRevert(bytes4) external;}
contract MockV3Factory is MockPonsFactory {function hookOf(address) external view returns(address){return address(this);}}
contract PonsV3FeesTest {
  VmV3 constant vm=VmV3(address(uint160(uint256(keccak256("hevm cheat code")))));
  address constant KEEPER=address(100);
  address constant OWNER=address(200);
  address constant GUARDIAN=address(300);
  uint256 constant AUTH=12345;
  PonsBotFeeVaultV3 vault;
  PonsBotFeeControl control;
  MockToken token;
  MockToken ponsbot;
  MockEscrow escrow;
  MockRouter router;
  function setUp() public {
    vm.deal(address(this),10 ether);
    token=new MockToken();ponsbot=new MockToken();escrow=new MockEscrow();router=new MockRouter();
    MockV3Factory pons=new MockV3Factory();
    control=new PonsBotFeeControl(address(this),GUARDIAN,KEEPER,vm.addr(AUTH));
    PonsBotFeeVaultFactory factory=new PonsBotFeeVaultFactory(address(new PonsBotFeeVaultV3()),address(control),address(pons),address(escrow),address(ponsbot));
    PonsBotBuybackAdapter adapter=new PonsBotBuybackAdapter(address(factory),address(control),address(ponsbot));
    control.setExecutionAdapter(address(adapter));adapter.setExecutor(address(router),true);control.enableProcessing();
    bytes32 salt=bytes32(uint256(1));address predicted=factory.predictVaultAddress(salt);
    pons.setLaunch(address(token),address(0),predicted,address(0),2);
    vault=PonsBotFeeVaultV3(payable(factory.deployVault(salt,PonsBotFeeVault.Initialization(address(token),address(0),address(0),address(pons),address(escrow),address(ponsbot),OWNER,OWNER,address(control)))));
  }
  function testAcceptsInstantPoolWithNoCurve() public view {require(vault.curve()==address(0));require(vault.active());require(vault.controller()==OWNER);}
  function testDoesNotInvokeLegacySweep() public {
    vm.prank(KEEPER);vm.expectRevert(PonsBotFeeVaultV3.PreGraduationProcessingRequiresSeparateSweep.selector);vault.sweepGraduatedFees(0,0);
  }
  function testProcessesEscrowWithoutCurveSweepAndKeepsSplit() public {
    escrow.creditNative{value:1 ether}(address(vault));
    uint256 deadline=block.timestamp+120;bytes memory route=abi.encode(uint256(500));
    bytes32 digest=vault.executionAuthorizationDigest(0.05 ether,500,0,deadline,address(router),keccak256(route),0);
    (uint8 v,bytes32 r,bytes32 s)=vm.sign(AUTH,digest);
    PonsBotFeeVaultV3.ExecutionAuthorization memory execution=PonsBotFeeVaultV3.ExecutionAuthorization(0.05 ether,500,0,deadline,address(router),route,abi.encodePacked(r,s,v));
    vm.prank(KEEPER);vault.processFees(execution);
    require(vault.claimable(OWNER,address(0))==0.95 ether);
    require(ponsbot.balanceOf(0x000000000000000000000000000000000000dEaD)==500);
    vm.prank(OWNER);vault.withdraw(address(0),OWNER,0.95 ether);require(OWNER.balance==0.95 ether);
  }
  function testRejectsUnsignedProcessing() public {
    escrow.creditNative{value:1 ether}(address(vault));
    PonsBotFeeVaultV3.ExecutionAuthorization memory execution=PonsBotFeeVaultV3.ExecutionAuthorization(0.05 ether,1,0,block.timestamp+60,address(router),abi.encode(uint256(500)),bytes(""));
    vm.prank(KEEPER);vm.expectRevert(PonsBotFeeVaultV3.Unauthorized.selector);vault.processFees(execution);
  }
}
