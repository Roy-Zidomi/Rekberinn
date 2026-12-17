import { randomUUID } from 'node:crypto';

import { afterAll, describe, expect, inject, it } from 'vitest';

import { enqueueChainTx, type EnqueueChainTxInput } from './chain-txs.js';
import { createDb } from './client.js';

const db = createDb({ connectionString: inject('databaseUrl'), applicationName: 'rekberin-test' });

afterAll(async () => {
  await db.destroy();
});

function input(overrides: Partial<EnqueueChainTxInput> = {}): EnqueueChainTxInput {
  return {
    chainId: 31_337,
    kind: 'finalize_inspection',
    toAddress: '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512',
    functionName: 'finalizeAfterInspection',
    args: { dealId: `0x${'11'.repeat(32)}` },
    idempotencyKey: `finalize_inspection:${randomUUID()}`,
    ...overrides,
  };
}

describe('enqueueChainTx', () => {
  it('adds a pending transaction to the outbox', async () => {
    const request = input();
    const tx = await enqueueChainTx(db, request);

    expect(tx.created).toBe(true);
    const row = await db
      .selectFrom('chain_txs')
      .selectAll()
      .where('id', '=', tx.id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      chain_id: 31_337,
      kind: 'finalize_inspection',
      deal_id: null,
      idempotency_key: request.idempotencyKey,
      to_address: request.toAddress,
      function_name: 'finalizeAfterInspection',
      args: request.args,
      status: 'pending',
      attempts: 0,
      tx_hash: null,
      replaced_tx_hashes: [],
    });
  });

  it('returns the existing row for a repeated idempotency key', async () => {
    const request = input();
    const first = await enqueueChainTx(db, request);
    const second = await enqueueChainTx(db, { ...request, args: { dealId: '0x' } });

    expect(second).toEqual({ id: first.id, created: false });
    const rows = await db
      .selectFrom('chain_txs')
      .select('args')
      .where('idempotency_key', '=', request.idempotencyKey)
      .execute();
    expect(rows).toEqual([{ args: request.args }]);
  });

  it('refuses rows the relayer could not send', async () => {
    await expect(
      enqueueChainTx(db, input({ toAddress: '0xE7F1725E7734CE288F8367E1BB143E90BB3F0512' })),
    ).rejects.toThrow(/lowercase/);
    await expect(enqueueChainTx(db, input({ functionName: 'fund(bytes)' }))).rejects.toThrow(
      /function name/,
    );
    await expect(enqueueChainTx(db, input({ idempotencyKey: '' }))).rejects.toThrow(
      /idempotency key/,
    );
  });
});
