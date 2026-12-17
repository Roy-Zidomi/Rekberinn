// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";

import {MockIDR} from "../src/MockIDR.sol";
import {RekberinEscrow} from "../src/RekberinEscrow.sol";

/// @notice Deploys MockIDR and RekberinEscrow to Anvil (31337) or Base Sepolia (84532), grants the
///         oracle, Wasit and panel roles to the addresses of their keys, allows mIDR, and writes
///         contracts/deployments/{chainId}.json for the indexer and the apps.
/// @dev    Run from contracts/ with the repository .env exported (forge only reads a .env next to
///         foundry.toml):
///             set -a && . ../.env && set +a
///             forge script script/Deploy.s.sol --rpc-url "$RPC_URL" --broadcast
///         Reads DEPLOYER_PRIVATE_KEY, ORACLE_PRIVATE_KEY, WASIT_PRIVATE_KEY, PANEL_PRIVATE_KEY and
///         DEMO_MODE (default true). The deployer becomes admin, pauser and fee treasury; the admin
///         can hand these on later with grantRole and setTreasury. Keys are never logged or written.
contract Deploy is Script {
    /// @notice Window bounds, fee and dispute windows passed to the escrow constructor.
    struct Params {
        uint32 minWindow;
        uint32 maxWindow;
        uint16 feeBps;
        uint32 rulingTimeout;
        uint32 appealWindow;
        uint32 panelTimeout;
    }

    struct Deployment {
        MockIDR token;
        RekberinEscrow escrow;
        address admin;
        address oracle;
        address wasit;
        address panel;
        bool demoMode;
        /// @dev The block before the first deployment transaction: the indexer starts reading here.
        uint256 startBlock;
        Params params;
    }

    uint256 internal constant ANVIL_CHAIN_ID = 31_337;
    uint256 internal constant BASE_SEPOLIA_CHAIN_ID = 84_532;

    /// @notice MockIDR has no value and must never reach a production chain.
    error UnsupportedChain(uint256 chainId);

    function run() external returns (Deployment memory d) {
        d = deploy(
            vm.envUint("DEPLOYER_PRIVATE_KEY"),
            vm.addr(vm.envUint("ORACLE_PRIVATE_KEY")),
            vm.addr(vm.envUint("WASIT_PRIVATE_KEY")),
            vm.addr(vm.envUint("PANEL_PRIVATE_KEY")),
            vm.envOr("DEMO_MODE", true)
        );
        _write(d);
        _log(d);
    }

    /// @notice Deploys and configures both contracts, broadcasting as the deployer.
    function deploy(uint256 deployerKey, address oracle, address wasit, address panel, bool demoMode)
        public
        returns (Deployment memory d)
    {
        if (block.chainid != ANVIL_CHAIN_ID && block.chainid != BASE_SEPOLIA_CHAIN_ID) {
            revert UnsupportedChain(block.chainid);
        }
        d.admin = vm.addr(deployerKey);
        d.oracle = oracle;
        d.wasit = wasit;
        d.panel = panel;
        d.demoMode = demoMode;
        d.startBlock = block.number;
        d.params = demoMode ? demoParams() : productionParams();

        vm.startBroadcast(deployerKey);
        d.token = new MockIDR();
        d.escrow = new RekberinEscrow(
            d.admin,
            d.admin,
            d.params.minWindow,
            d.params.maxWindow,
            d.params.feeBps,
            d.params.rulingTimeout,
            d.params.appealWindow,
            d.params.panelTimeout
        );
        d.escrow.grantRole(d.escrow.ORACLE_ROLE(), oracle);
        d.escrow.grantRole(d.escrow.WASIT_ROLE(), wasit);
        d.escrow.grantRole(d.escrow.PANEL_ROLE(), panel);
        d.escrow.setTokenAllowed(address(d.token), true);
        vm.stopBroadcast();
    }

    /// @notice Demo deployment (docs/01-PRD.md "Parameter waktu"): windows in minutes.
    function demoParams() public pure returns (Params memory) {
        return Params({
            minWindow: 60,
            maxWindow: 30 days,
            feeBps: 100,
            rulingTimeout: 15 minutes,
            appealWindow: 5 minutes,
            panelTimeout: 15 minutes
        });
    }

    /// @notice Production values, for a rehearsal on testnet with real-length windows.
    function productionParams() public pure returns (Params memory) {
        return Params({
            minWindow: 1 hours,
            maxWindow: 30 days,
            feeBps: 100,
            rulingTimeout: 3 days,
            appealWindow: 2 days,
            panelTimeout: 7 days
        });
    }

    /// @dev contracts/deployments/{chainId}.json. Addresses are lowercase, like everywhere in the API
    ///      and the database.
    function _write(Deployment memory d) internal {
        string memory params = "params";
        vm.serializeUint(params, "minWindow", d.params.minWindow);
        vm.serializeUint(params, "maxWindow", d.params.maxWindow);
        vm.serializeUint(params, "feeBps", d.params.feeBps);
        vm.serializeUint(params, "rulingTimeout", d.params.rulingTimeout);
        vm.serializeUint(params, "appealWindow", d.params.appealWindow);
        string memory paramsJson = vm.serializeUint(params, "panelTimeout", d.params.panelTimeout);

        string memory root = "deployment";
        vm.serializeUint(root, "chainId", block.chainid);
        vm.serializeUint(root, "startBlock", d.startBlock);
        vm.serializeString(root, "escrow", _hex(address(d.escrow)));
        vm.serializeString(root, "midr", _hex(address(d.token)));
        vm.serializeString(root, "admin", _hex(d.admin));
        vm.serializeString(root, "treasury", _hex(d.admin));
        vm.serializeString(root, "oracle", _hex(d.oracle));
        vm.serializeString(root, "wasit", _hex(d.wasit));
        vm.serializeString(root, "panel", _hex(d.panel));
        vm.serializeBool(root, "demoMode", d.demoMode);
        string memory json = vm.serializeString(root, "params", paramsJson);

        string memory dir = string.concat(vm.projectRoot(), "/deployments");
        vm.createDir(dir, true);
        vm.writeJson(json, string.concat(dir, "/", vm.toString(block.chainid), ".json"));
    }

    function _log(Deployment memory d) internal view {
        console.log("chain id      ", block.chainid);
        console.log("start block   ", d.startBlock);
        console.log("MockIDR       ", address(d.token));
        console.log("RekberinEscrow", address(d.escrow));
        console.log("admin/treasury", d.admin);
        console.log("oracle        ", d.oracle);
        console.log("wasit         ", d.wasit);
        console.log("panel         ", d.panel);
    }

    function _hex(address account) internal pure returns (string memory) {
        return vm.toLowercase(vm.toString(account));
    }
}
