// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PonsBotPairedBuybackExecutor, IERC20PairedBuybackExecutor, IPermit2PairedBuybackExecutor,
    IWethPairedBuybackExecutor, IV3RouterPairedBuybackExecutor, IPonsBotControlPairedBuybackExecutor,
    IUniversalRouterPairedBuybackExecutor} from "./PonsBotPairedBuybackExecutor.sol";

interface IBridgeDecimals { function decimals() external view returns (uint8); }

/// @notice Separate deployable executor. Never upgrades or changes an existing vault.
/// Canonical asset -> USDG -> WETH/native -> PONSBOT, with exact balance deltas.
/// The existing signed native and PONSBOT minima protect the whole atomic route.
contract PonsBotBridgedBuybackExecutor is PonsBotPairedBuybackExecutor {
    uint24 public constant USDG_WETH_FEE = 100;
    address public immutable usdg;
    bytes32 public immutable usdgCodeHash;
    mapping(address => PairRoute) public bridgeRoutes;

    event BridgeRouteConfigured(address indexed asset, PairRouteKind kind, uint24 fee, int24 tickSpacing);

    // adapter, canonical-PONSBOT factory, universal router, Permit2, V3 router,
    // WETH, this stack's control, canonical PONSBOT, USDG.
    constructor(address[9] memory wiring)
        PonsBotPairedBuybackExecutor(wiring[0], wiring[1], wiring[2], wiring[3], wiring[4], wiring[5], wiring[6], wiring[7])
    {
        if (wiring[8].code.length == 0 || wiring[8] == wiring[5] || wiring[8] == wiring[7]
            || IBridgeDecimals(wiring[8]).decimals() != 6) revert InvalidConfiguration();
        usdg = wiring[8];
        usdgCodeHash = wiring[8].codehash;
    }

    function configureBridgeRoute(address asset, PairRouteKind kind, uint24 fee, int24 spacing) external {
        IPonsBotControlPairedBuybackExecutor control = IPonsBotControlPairedBuybackExecutor(feeControl);
        if (msg.sender != control.admin()) revert Unauthorized();
        if (control.processingEnabled() || asset.code.length == 0 || asset == usdg || asset == weth
            || asset == canonicalPonsbot || fee == 0 || fee >= 1_000_000
            || kind == PairRouteKind.Unset || (kind == PairRouteKind.V3Direct ? spacing != 0 : spacing <= 0))
            revert InvalidConfiguration();
        // Only hookless, explicitly reviewed bridge pools. No arbitrary calldata.
        bridgeRoutes[asset] = PairRoute(kind, fee, spacing, address(0), bytes32(0));
        emit BridgeRouteConfigured(asset, kind, fee, spacing);
    }

    function clearBridgeRoute(address asset) external {
        IPonsBotControlPairedBuybackExecutor control = IPonsBotControlPairedBuybackExecutor(feeControl);
        if (msg.sender != control.admin()) revert Unauthorized();
        if (control.processingEnabled()) revert InvalidConfiguration();
        delete bridgeRoutes[asset];
        emit BridgeRouteConfigured(asset, PairRouteKind.Unset, 0, 0);
    }

    function _pairToNative(address asset, uint256 amountIn, uint256 minimum, uint256 deadline)
        internal override returns (uint256 nativeOut)
    {
        PairRoute memory route = bridgeRoutes[asset];
        if (route.kind == PairRouteKind.Unset) return super._pairToNative(asset, amountIn, minimum, deadline);
        if (usdg.codehash != usdgCodeHash) revert InvalidConfiguration();
        uint256 assetBefore = IERC20PairedBuybackExecutor(asset).balanceOf(address(this));
        uint256 usdBefore = IERC20PairedBuybackExecutor(usdg).balanceOf(address(this));
        uint256 nativeBefore = address(this).balance;
        if (route.kind == PairRouteKind.V3Direct) {
            _v3(asset, usdg, route.fee, amountIn, 1);
        } else {
            _v4ToUsdg(asset, amountIn, route, deadline);
        }
        uint256 usdOut = IERC20PairedBuybackExecutor(usdg).balanceOf(address(this)) - usdBefore;
        if (usdOut == 0 || IERC20PairedBuybackExecutor(asset).balanceOf(address(this)) != assetBefore - amountIn)
            revert BuybackVerificationFailed();
        uint256 wethBefore = IWethPairedBuybackExecutor(weth).balanceOf(address(this));
        uint256 wethOut = _v3(usdg, weth, USDG_WETH_FEE, usdOut, minimum);
        if (IWethPairedBuybackExecutor(weth).balanceOf(address(this)) != wethBefore + wethOut)
            revert BuybackVerificationFailed();
        IWethPairedBuybackExecutor(weth).withdraw(wethOut);
        nativeOut = address(this).balance - nativeBefore;
        if (nativeOut < minimum || IERC20PairedBuybackExecutor(usdg).balanceOf(address(this)) != usdBefore
            || IWethPairedBuybackExecutor(weth).balanceOf(address(this)) != wethBefore)
            revert BuybackVerificationFailed();
    }

    function _v3(address input, address output, uint24 fee, uint256 amountIn, uint256 minimum)
        private returns (uint256 amountOut)
    {
        uint256 beforeOut = IERC20PairedBuybackExecutor(output).balanceOf(address(this));
        _safeApprove(input, v3Router, 0);
        _safeApprove(input, v3Router, amountIn);
        amountOut = IV3RouterPairedBuybackExecutor(v3Router).exactInputSingle(
            IV3RouterPairedBuybackExecutor.ExactInputSingleParams(input, output, fee, address(this), amountIn, minimum, 0)
        );
        _safeApprove(input, v3Router, 0);
        if (amountOut < minimum || IERC20PairedBuybackExecutor(output).balanceOf(address(this)) != beforeOut + amountOut)
            revert BuybackVerificationFailed();
    }

    function _v4ToUsdg(address asset, uint256 amountIn, PairRoute memory route, uint256 deadline) private {
        bool zeroForOne = asset < usdg;
        PoolKey memory key = PoolKey(zeroForOne ? asset : usdg, zeroForOne ? usdg : asset, route.fee, route.tickSpacing, address(0));
        _safeApprove(asset, permit2, 0);
        _safeApprove(asset, permit2, amountIn);
        IPermit2PairedBuybackExecutor(permit2).approve(asset, universalRouter, uint160(amountIn), uint48(deadline));
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(ExactInputSingleParams(key, zeroForOne, uint128(amountIn), 1, 0, bytes("")));
        params[1] = abi.encode(usdg, uint256(1));
        params[2] = abi.encode(asset, amountIn);
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(hex"060f0c", params);
        IUniversalRouterPairedBuybackExecutor(universalRouter).execute(hex"10", inputs, deadline);
        IPermit2PairedBuybackExecutor(permit2).approve(asset, universalRouter, 0, 0);
        _safeApprove(asset, permit2, 0);
    }
}
