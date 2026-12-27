// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {PonsBotBridgedBuybackExecutor} from "../src/PonsBotBridgedBuybackExecutor.sol";
import {PonsBotPairedBuybackExecutor, IV3RouterPairedBuybackExecutor} from "../src/PonsBotPairedBuybackExecutor.sol";
import {MockToken, MockPairedWeth, MockPairedPermit2, MockPairedControl, MockPairedFactory, MockPairedHook} from "./AutomatedFees.t.sol";

interface VmBridge {
    function deal(address, uint256) external;
    function prank(address) external;
    function expectRevert() external;
    function expectRevert(bytes4) external;
    function etch(address, bytes calldata) external;
}
contract BridgeUsd is MockToken { constructor() { decimals = 6; } }
contract BridgeV3Router {
    address public immutable usd;
    address public immutable weth;
    bool public lie;
    bool public underspend;
    constructor(address u, address w) { usd = u; weth = w; }
    function setFault(bool l, bool s) external { lie = l; underspend = s; }
    function exactInputSingle(IV3RouterPairedBuybackExecutor.ExactInputSingleParams calldata p) external returns (uint256 out) {
        require(p.recipient == msg.sender);
        MockToken(p.tokenIn).transferFrom(msg.sender, address(this), underspend ? p.amountIn - 1 : p.amountIn);
        if (p.tokenOut == usd) {
            require(p.tokenIn != weth);
            out = p.amountIn * 2;
            MockToken(usd).mint(msg.sender, out);
        } else {
            require(p.tokenIn == usd && p.tokenOut == weth && p.fee == 100);
            out = p.amountIn * 10;
            MockPairedWeth(payable(weth)).mint(msg.sender, out);
        }
        require(out >= p.amountOutMinimum);
        if (lie) out++;
    }
}
contract BridgeUniversalRouter {
    MockPairedPermit2 public immutable permit2;
    address public immutable usd;
    address public immutable pons;
    constructor(MockPairedPermit2 p, address u, address b) { permit2 = p; usd = u; pons = b; }
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable {
        require(keccak256(commands) == keccak256(hex"10") && deadline >= block.timestamp);
        (bytes memory actions, bytes[] memory params) = abi.decode(inputs[0], (bytes, bytes[]));
        require(keccak256(actions) == keccak256(hex"060f0c"));
        PonsBotPairedBuybackExecutor.ExactInputSingleParams memory p = abi.decode(params[0], (PonsBotPairedBuybackExecutor.ExactInputSingleParams));
        require(p.poolKey.currency0 < p.poolKey.currency1);
        address input = p.zeroForOne ? p.poolKey.currency0 : p.poolKey.currency1;
        address output = p.zeroForOne ? p.poolKey.currency1 : p.poolKey.currency0;
        (address settle, uint256 amount) = abi.decode(params[2], (address, uint256));
        (address take, uint256 minimum) = abi.decode(params[1], (address, uint256));
        require(settle == input && amount == p.amountIn && take == output && minimum == p.amountOutMinimum);
        if (msg.value == 0) {
            require(output == usd && p.poolKey.hooks == address(0));
            permit2.pull(input, msg.sender, address(this), p.amountIn);
        } else require(input == address(0) && msg.value == p.amountIn && output == pons);
        uint256 out = uint256(p.amountIn) * 2;
        require(out >= p.amountOutMinimum);
        MockToken(output).mint(msg.sender, out);
    }
}
contract BridgedBuybackExecutorTest {
    VmBridge constant vm = VmBridge(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    MockToken asset;
    BridgeUsd usd;
    MockToken pons;
    MockPairedWeth weth;
    MockPairedControl control;
    MockPairedPermit2 permit2;
    BridgeV3Router v3;
    BridgeUniversalRouter router;
    PonsBotBridgedBuybackExecutor executor;
    function setUp() public {
        asset = new MockToken(); usd = new BridgeUsd(); pons = new MockToken(); weth = new MockPairedWeth();
        control = new MockPairedControl(address(this)); permit2 = new MockPairedPermit2();
        v3 = new BridgeV3Router(address(usd), address(weth));
        router = new BridgeUniversalRouter(permit2, address(usd), address(pons));
        MockPairedFactory factory = new MockPairedFactory(address(new MockPairedHook()));
        factory.setGraduatedNativeLaunch(address(pons), 0, 200);
        address[9] memory wiring = [address(this), address(factory), address(router), address(permit2), address(v3), address(weth), address(control), address(pons), address(usd)];
        executor = new PonsBotBridgedBuybackExecutor(wiring);
        asset.mint(address(this), 1000); asset.approve(address(executor), 1000);
        vm.deal(address(weth), 10 ether);
    }
    function route(bool v4) internal {
        executor.configureBridgeRoute(address(asset), v4 ? PonsBotPairedBuybackExecutor.PairRouteKind.V4Direct : PonsBotPairedBuybackExecutor.PairRouteKind.V3Direct, v4 ? 500 : 3000, v4 ? int24(5) : int24(0));
    }
    function execute(uint256 nativeMin, uint256 ponsMin) internal returns (uint256) {
        return executor.executeBuyback(address(asset), 100, address(pons), DEAD, ponsMin, block.timestamp + 60, abi.encode(nativeMin));
    }
    function checkSuccess(bool v4) internal {
        route(v4);
        asset.mint(address(executor), 7); usd.mint(address(executor), 9); pons.mint(address(executor), 5); weth.mint(address(executor), 11);
        vm.deal(address(executor), 17);
        require(execute(1500, 3000) == 4000);
        require(pons.balanceOf(DEAD) == 4000 && pons.balanceOf(address(executor)) == 5);
        require(asset.balanceOf(address(executor)) == 7 && usd.balanceOf(address(executor)) == 9);
        require(weth.balanceOf(address(executor)) == 11 && address(executor).balance == 17);
        require(asset.allowance(address(executor), address(v3)) == 0);
        require(asset.allowance(address(executor), address(permit2)) == 0);
        require(usd.allowance(address(executor), address(v3)) == 0);
    }
    function testV3BridgePreservesDonationsAndClearsApprovals() public { checkSuccess(false); }
    function testV4BridgeSortsCurrenciesPreservesDonationsAndClearsApprovals() public { checkSuccess(true); }
    function testOnlyAdapterCanExecute() public { route(false); vm.prank(address(99)); vm.expectRevert(PonsBotPairedBuybackExecutor.Unauthorized.selector); execute(1, 1); }
    function testOnlyAdminCanConfigure() public { vm.prank(address(99)); vm.expectRevert(PonsBotPairedBuybackExecutor.Unauthorized.selector); route(false); }
    function testCannotConfigureWhileProcessing() public { control.setProcessingEnabled(true); vm.expectRevert(PonsBotPairedBuybackExecutor.InvalidConfiguration.selector); route(false); }
    function testUnconfiguredAssetFailsWithoutTakingFunds() public { vm.expectRevert(); execute(1, 1); require(asset.balanceOf(address(this)) == 1000); }
    function testSignedNativeMinimumProtectsBothConversionHops() public { route(false); vm.expectRevert(); execute(2001, 1); require(asset.balanceOf(address(this)) == 1000); }
    function testSignedBurnMinimumProtectsEntireRoute() public { route(false); vm.expectRevert(); execute(1, 4001); require(asset.balanceOf(address(this)) == 1000); }
    function testLyingRouterFailsClosed() public { route(false); v3.setFault(true, false); vm.expectRevert(PonsBotPairedBuybackExecutor.BuybackVerificationFailed.selector); execute(1, 1); }
    function testRouterCannotConsumeDonationOrLeaveInputUnspent() public { route(false); asset.mint(address(executor), 1); v3.setFault(false, true); vm.expectRevert(PonsBotPairedBuybackExecutor.BuybackVerificationFailed.selector); execute(1, 1); }
    function testUsdCodeChangeRejected() public { route(false); vm.etch(address(usd), hex"00"); vm.expectRevert(PonsBotPairedBuybackExecutor.InvalidConfiguration.selector); execute(1, 1); }
    function testExpiredDeadlineRejected() public { route(false); vm.expectRevert(PonsBotPairedBuybackExecutor.InvalidConfiguration.selector); executor.executeBuyback(address(asset), 100, address(pons), DEAD, 1, block.timestamp - 1, abi.encode(uint256(1))); }
    function testClearedRouteCannotExecute() public { route(false); executor.clearBridgeRoute(address(asset)); vm.expectRevert(); execute(1, 1); }
}
