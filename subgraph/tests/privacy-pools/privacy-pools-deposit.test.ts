import { Address, BigInt, Bytes } from "@graphprotocol/graph-ts";
import { assert, describe, test, clearStore, beforeAll, afterAll } from "matchstick-as/assembly/index";

import { handleDeposit, handlePoolRegistered } from "../../src/privacy-pools/privacy-pools";

import { createDepositEvent, createPoolRegisteredEvent } from "./privacy-pools-utils";

describe("Deposit event tests", () => {
  beforeAll(() => {
    const pool = Address.fromString("0x0000000000000000000000000000000000000001");
    const asset = Address.fromString("0x0000000000000000000000000000000000000002");
    const depositor = Address.fromString("0x0000000000000000000000000000000000000003");

    const registerEvent = createPoolRegisteredEvent(pool, asset);
    handlePoolRegistered(registerEvent);

    const depositEvent = createDepositEvent(depositor, pool, BigInt.fromI32(1), BigInt.fromI32(100));

    handleDeposit(depositEvent);
  });

  afterAll(() => {
    clearStore();
  });

  test("PrivacyPoolsDeposit created", () => {
    assert.entityCount("PrivacyPoolsDeposit", 1);
  });

  test("Protocol stats updated", () => {
    assert.fieldEquals("PrivacyPoolsProtocolStats", "privacy-pools-protocol-stats", "totalTxCount", "1");
  });

  test("Shield stats updated", () => {
    const id = "privacy-pools-shield-0x0000000000000000000000000000000000000001";

    assert.entityCount("PrivacyPoolsShieldStats", 1);
    assert.fieldEquals("PrivacyPoolsShieldStats", id, "totalValue", "100");
    assert.fieldEquals("PrivacyPoolsShieldStats", id, "totalCount", "1");
    assert.fieldEquals("PrivacyPoolsShieldStats", id, "totalGasUsed", "1");
  });

  test("Operation stats updated (shield)", () => {
    assert.fieldEquals("PrivacyPoolsOperationStats", "privacy-pools-protocol-stats-shield", "totalCount", "1");
    assert.fieldEquals("PrivacyPoolsOperationStats", "privacy-pools-protocol-stats-shield", "totalValue", "100");
  });
});

const mainnetPool = Address.fromString("0xf241d57c6debae225c0f2e6ea1529373c9a9c9fb");
const nativeAsset = Address.fromString("0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
const batchDepositor = Address.fromString("0x0000000000002bdbf1bf3279983603ec279cc6df");
const batchHash = Bytes.fromHexString("0xcce38de3a932ed8f5d4e0a386ee8e3770024ec373653afe259b62425fbb38534");
const batchGas = BigInt.fromI32(20473114);

describe("Mainnet ETH deposit batch", () => {
  beforeAll(() => {
    handlePoolRegistered(createPoolRegisteredEvent(mainnetPool, nativeAsset));

    // Entrypoint Deposited logs are 146, 149, ..., 389 on the same receipt.
    // All amounts are zero. The handler does not read the commitment.
    for (let logIndex = 146; logIndex <= 389; logIndex += 3) {
      const event = createDepositEvent(batchDepositor, mainnetPool, BigInt.zero(), BigInt.zero());
      event.block.number = BigInt.fromI32(22553853);
      event.transaction.hash = batchHash;
      event.logIndex = BigInt.fromI32(logIndex);
      event.receipt!.gasUsed = batchGas;
      handleDeposit(event);
    }
  });

  afterAll(() => {
    clearStore();
  });

  test("charges once for a receipt shared by 82 deposits and again for a distinct transaction", () => {
    const protocolId = "privacy-pools-protocol-stats";
    const shieldId = `${protocolId}-shield`;
    const poolStatsId = `privacy-pools-shield-${mainnetPool.toHexString()}`;

    assert.entityCount("PrivacyPoolsDeposit", 82);
    assert.fieldEquals("PrivacyPoolsProtocolStats", protocolId, "totalGasUsed", "20473114");
    assert.fieldEquals("PrivacyPoolsOperationStats", shieldId, "totalCount", "82");
    assert.fieldEquals("PrivacyPoolsOperationStats", shieldId, "totalGasUsed", "20473114");
    assert.fieldEquals("PrivacyPoolsShieldStats", poolStatsId, "totalCount", "82");
    assert.fieldEquals("PrivacyPoolsShieldStats", poolStatsId, "totalGasUsed", "20473114");
    assert.fieldEquals("PrivacyPoolsDeposit", `${batchHash.toHexString()}-389`, "gasUsed", "20473114");

    const event = createDepositEvent(batchDepositor, mainnetPool, BigInt.zero(), BigInt.fromI32(100));
    event.transaction.hash = Bytes.fromHexString("0x850683b8268f20e0b4fc0fcbe538f4b6eef2e755fffb4a93b18a7add717b461a");
    event.logIndex = BigInt.fromI32(1157);
    event.receipt!.gasUsed = BigInt.fromI32(381540);
    handleDeposit(event);

    assert.entityCount("PrivacyPoolsDeposit", 83);
    assert.fieldEquals("PrivacyPoolsShieldStats", poolStatsId, "totalCount", "83");
    assert.fieldEquals("PrivacyPoolsShieldStats", poolStatsId, "totalGasUsed", "20854654");
  });
});

describe("Deposits in multiple pools in one transaction", () => {
  afterAll(() => {
    clearStore();
  });

  test("counts the receipt once overall and once in each participating pool", () => {
    const tokenPool = Address.fromString("0x0000000000000000000000000000000000000001");
    const tokenAsset = Address.fromString("0x0000000000000000000000000000000000000002");
    const txHash = Bytes.fromHexString("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const gasUsed = BigInt.fromI32(700000);
    handlePoolRegistered(createPoolRegisteredEvent(mainnetPool, nativeAsset));
    handlePoolRegistered(createPoolRegisteredEvent(tokenPool, tokenAsset));

    // Interleave the pools to verify that switching pools does not reset deduplication.
    const pools = [mainnetPool, tokenPool, mainnetPool];
    for (let i = 0; i < pools.length; i++) {
      const event = createDepositEvent(batchDepositor, pools[i], BigInt.zero(), BigInt.fromI32(100));
      event.transaction.hash = txHash;
      event.logIndex = BigInt.fromI32(i);
      event.receipt!.gasUsed = gasUsed;
      handleDeposit(event);
    }

    const protocolId = "privacy-pools-protocol-stats";
    const operationId = `${protocolId}-shield`;
    const ethStatsId = `privacy-pools-shield-${mainnetPool.toHexString()}`;
    const tokenStatsId = `privacy-pools-shield-${tokenPool.toHexString()}`;
    assert.entityCount("PrivacyPoolsDeposit", 3);
    assert.fieldEquals("PrivacyPoolsProtocolStats", protocolId, "totalGasUsed", "700000");
    assert.fieldEquals("PrivacyPoolsOperationStats", operationId, "totalCount", "3");
    assert.fieldEquals("PrivacyPoolsOperationStats", operationId, "totalGasUsed", "700000");
    assert.fieldEquals("PrivacyPoolsShieldStats", ethStatsId, "totalCount", "2");
    assert.fieldEquals("PrivacyPoolsShieldStats", ethStatsId, "totalGasUsed", "700000");
    assert.fieldEquals("PrivacyPoolsShieldStats", tokenStatsId, "totalCount", "1");
    assert.fieldEquals("PrivacyPoolsShieldStats", tokenStatsId, "totalGasUsed", "700000");
  });
});
