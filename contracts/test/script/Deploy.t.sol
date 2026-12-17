// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {Deploy} from "../../script/Deploy.s.sol";
import {RekberinEscrow} from "../../src/RekberinEscrow.sol";

/// @notice script/Deploy.s.sol: what it deploys, the roles and parameters it sets, and where.
contract DeployTest is Test {
    /// @dev Anvil's first default account (a public test address) and the addresses its first two
    ///      deployments get on a fresh chain, which test/fixtures/eip712.json uses as its domain.
    address internal constant ANVIL_ACCOUNT_0 = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
    address internal constant FIXTURE_TOKEN = 0x5FbDB2315678afecb367f032d93F642f64180aa3;
    address internal constant FIXTURE_ESCROW = 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512;

    Deploy internal script;
    address internal deployer;
    uint256 internal deployerKey;
    address internal oracle = makeAddr("oracle");
    address internal wasit = makeAddr("wasit");
    address internal panel = makeAddr("panel");

    function setUp() public {
        script = new Deploy();
        (deployer, deployerKey) = makeAddrAndKey("deployer");
    }

    function test_deploy_demoConfiguresEverything() public {
        Deploy.Deployment memory d = script.deploy(deployerKey, oracle, wasit, panel, true);
        RekberinEscrow escrow = d.escrow;

        assertEq(address(d.token), vm.computeCreateAddress(deployer, 0), "MockIDR is the first deployment");
        assertEq(address(escrow), vm.computeCreateAddress(deployer, 1), "the escrow is the second");
        assertEq(d.token.symbol(), "mIDR");
        assertTrue(escrow.tokenAllowed(address(d.token)), "mIDR allowed");

        assertTrue(escrow.hasRole(escrow.DEFAULT_ADMIN_ROLE(), deployer));
        assertTrue(escrow.hasRole(escrow.PAUSER_ROLE(), deployer));
        assertTrue(escrow.hasRole(escrow.ORACLE_ROLE(), oracle));
        assertTrue(escrow.hasRole(escrow.WASIT_ROLE(), wasit));
        assertTrue(escrow.hasRole(escrow.PANEL_ROLE(), panel));
        assertFalse(escrow.hasRole(escrow.ORACLE_ROLE(), deployer), "role keys stay separate");
        assertFalse(escrow.hasRole(escrow.DEFAULT_ADMIN_ROLE(), address(script)), "the script holds nothing");
        assertEq(escrow.treasury(), deployer);

        assertEq(escrow.minWindow(), 60);
        assertEq(escrow.maxWindow(), 30 days);
        assertEq(escrow.feeBps(), 100);
        (uint32 rulingTimeout, uint32 appealWindow, uint32 panelTimeout) = escrow.disputeWindows();
        assertEq(rulingTimeout, 15 minutes);
        assertEq(appealWindow, 5 minutes);
        assertEq(panelTimeout, 15 minutes);
        assertEq(d.startBlock, block.number);
        assertTrue(d.demoMode);
    }

    function test_deploy_productionWindows() public {
        Deploy.Deployment memory d = script.deploy(deployerKey, oracle, wasit, panel, false);
        assertEq(d.escrow.minWindow(), 1 hours);
        assertEq(d.escrow.maxWindow(), 30 days);
        assertEq(d.escrow.feeBps(), 100);
        (uint32 rulingTimeout, uint32 appealWindow, uint32 panelTimeout) = d.escrow.disputeWindows();
        assertEq(rulingTimeout, 3 days);
        assertEq(appealWindow, 2 days);
        assertEq(panelTimeout, 7 days);
    }

    function test_deploy_worksOnBaseSepolia() public {
        vm.chainId(84_532);
        Deploy.Deployment memory d = script.deploy(deployerKey, oracle, wasit, panel, true);
        assertTrue(d.escrow.tokenAllowed(address(d.token)));
    }

    function test_deploy_rejectsOtherChains() public {
        uint256[3] memory chains = [uint256(1), 8453, 11_155_111];
        for (uint256 i = 0; i < chains.length; i++) {
            vm.chainId(chains[i]);
            vm.expectRevert(abi.encodeWithSelector(Deploy.UnsupportedChain.selector, chains[i]));
            script.deploy(deployerKey, oracle, wasit, panel, true);
        }
    }

    function test_firstAnvilDeployment_isTheFixtureDomain() public pure {
        assertEq(vm.computeCreateAddress(ANVIL_ACCOUNT_0, 0), FIXTURE_TOKEN);
        assertEq(vm.computeCreateAddress(ANVIL_ACCOUNT_0, 1), FIXTURE_ESCROW);
    }
}
