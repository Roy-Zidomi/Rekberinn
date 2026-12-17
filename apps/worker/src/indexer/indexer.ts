/**
 * Indexer of the escrow (docs/02-ARSITEKTUR.md, "Worker"). Each tick first checks that the block
 * under the cursor is still on the chain; if a reorg replaced it, events from the fork on are
 * marked `removed` and the deals they touched are projected again from what remains. Then it
 * reads the next confirmed range of logs, at most 2,000 blocks up to `latest - CONFIRMATIONS`,
 * stores them idempotently, moves the cursor, and projects the deals with new events.
 */
import { bytesToHex, hexToBytes, sql, type Db } from '@rekberin/db';
import type { Logger } from 'pino';
import { BlockNotFoundError, type Address, type Hex, type PublicClient } from 'viem';

import { decodeEscrowLog } from './events.js';
import type { DealProjector } from './projector.js';

export interface IndexerConfig {
  chainId: number;
  /** Lowercase, as stored. */
  escrowAddress: Address;
  /** Block the escrow was deployed in: where reading starts when there is no cursor yet. */
  startBlock: bigint;
  /** Blocks to wait on top of a block before reading it (`CONFIRMATIONS`). */
  confirmations: number;
  /** Most blocks per `eth_getLogs` call. Defaults to 2,000. */
  maxBlockRange?: bigint;
}

export interface IndexerTick {
  /** The blocks read in this tick, if any. */
  range?: { from: bigint; to: bigint };
  /** Events stored in this tick (events already stored do not count). */
  stored: number;
  /** Set when the tick handled a reorg instead of reading new blocks. */
  reorg?: { fromBlock: bigint; removed: number };
  /** False while confirmed blocks remain to be read. */
  caughtUp: boolean;
}

interface Cursor {
  lastBlock: bigint;
  lastBlockHash: Hex;
}

interface BlockHeader {
  hash: Hex;
  /** Unix seconds. */
  timestamp: bigint;
}

const DEFAULT_MAX_BLOCK_RANGE = 2_000n;

/** The chain changed between two reads of the same tick; the next tick starts over. */
export class ChainMovedError extends Error {
  override name = 'ChainMovedError';
}

/** Another indexer moved the cursor first; this tick's work is rolled back. */
class CursorMovedError extends Error {
  override name = 'CursorMovedError';
}

function minBigInt(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export class Indexer {
  private readonly maxBlockRange: bigint;

  constructor(
    private readonly db: Db,
    private readonly client: PublicClient,
    private readonly projector: DealProjector,
    private readonly logger: Logger,
    private readonly config: IndexerConfig,
  ) {
    this.maxBlockRange = config.maxBlockRange ?? DEFAULT_MAX_BLOCK_RANGE;
    if (this.maxBlockRange < 1n) throw new Error('maxBlockRange must be at least 1');
    if (!Number.isInteger(config.confirmations) || config.confirmations < 0) {
      throw new Error('confirmations must be a non-negative integer');
    }
  }

  async tick(): Promise<IndexerTick> {
    const latest = await this.client.getBlockNumber({ cacheTime: 0 });
    const safeHead = latest - BigInt(this.config.confirmations);
    const cursor = await this.loadCursor();

    if (cursor !== undefined) {
      const block = await this.headerOrUndefined(cursor.lastBlock);
      if (block?.hash !== cursor.lastBlockHash) {
        try {
          return { stored: 0, reorg: await this.rollBack(cursor), caughtUp: false };
        } catch (error) {
          if (error instanceof CursorMovedError) return { stored: 0, caughtUp: false };
          throw error;
        }
      }
    }

    const from = cursor === undefined ? this.config.startBlock : cursor.lastBlock + 1n;
    if (from > safeHead) {
      // Nothing new is confirmed; retry deals whose projection failed before.
      await this.projector.projectPending();
      return { stored: 0, caughtUp: true };
    }
    const to = minBigInt(safeHead, from + this.maxBlockRange - 1n);

    // The cursor's hash is read before the logs: if the chain reorgs in between, the next tick
    // sees a different hash at `to` and rolls back.
    const toBlock = await this.header(to);
    const logs = await this.client.getLogs({
      address: this.config.escrowAddress,
      fromBlock: from,
      toBlock: to,
    });
    const blocks = new Map<bigint, BlockHeader>([[to, toBlock]]);
    for (const log of logs) {
      let block = blocks.get(log.blockNumber);
      if (block === undefined) {
        block = await this.header(log.blockNumber);
        blocks.set(log.blockNumber, block);
      }
      if (block.hash !== log.blockHash) {
        throw new ChainMovedError(`Block ${String(log.blockNumber)} changed while reading logs`);
      }
    }

    let stored: number;
    try {
      stored = await this.db.transaction().execute(async (trx) => {
        let count = 0;
        for (const log of logs) {
          const decoded = decodeEscrowLog(log);
          if (decoded === undefined) {
            this.logger.warn(
              { txHash: log.transactionHash, logIndex: log.logIndex },
              'skipping a log the escrow ABI does not describe',
            );
            continue;
          }
          const block = blocks.get(log.blockNumber);
          if (block === undefined) throw new Error('Missing block of a log');
          const inserted = await trx
            .insertInto('chain_events')
            .values({
              chain_id: this.config.chainId,
              contract_address: this.config.escrowAddress,
              block_number: log.blockNumber.toString(),
              block_hash: hexToBytes(log.blockHash),
              block_timestamp: new Date(Number(block.timestamp) * 1_000),
              tx_hash: hexToBytes(log.transactionHash),
              log_index: log.logIndex,
              event_name: decoded.eventName,
              onchain_deal_id:
                decoded.onchainDealId === null ? null : hexToBytes(decoded.onchainDealId),
              args: decoded.args,
            })
            .onConflict((conflict) =>
              conflict
                .columns(['chain_id', 'tx_hash', 'log_index'])
                .doUpdateSet((eb) => ({
                  contract_address: eb.ref('excluded.contract_address'),
                  block_number: eb.ref('excluded.block_number'),
                  block_hash: eb.ref('excluded.block_hash'),
                  block_timestamp: eb.ref('excluded.block_timestamp'),
                  event_name: eb.ref('excluded.event_name'),
                  onchain_deal_id: eb.ref('excluded.onchain_deal_id'),
                  args: eb.ref('excluded.args'),
                  removed: false,
                  applied_at: null,
                }))
                // An active row stays as it is; only a row a reorg removed comes back.
                .where('chain_events.removed', '=', true),
            )
            .returning('id')
            .executeTakeFirst();
          if (inserted !== undefined) count += 1;
        }
        if (!(await this.moveCursor(trx, cursor, { lastBlock: to, lastBlockHash: toBlock.hash }))) {
          throw new CursorMovedError();
        }
        return count;
      });
    } catch (error) {
      if (error instanceof CursorMovedError) return { stored: 0, caughtUp: false };
      throw error;
    }

    if (stored > 0) {
      this.logger.info(
        { from: from.toString(), to: to.toString(), stored },
        'stored escrow events',
      );
    }
    await this.projector.projectPending();
    return { range: { from, to }, stored, caughtUp: to === safeHead };
  }

  /**
   * Handles a reorg under the cursor. Walks back over the blocks that hold stored events until one
   * is still on the chain: everything after it may have changed. Those events are marked
   * `removed`, the cursor moves back to that block, and the deals that lost events are projected
   * again, all in one transaction so a crash cannot leave a deal showing events that are gone.
   */
  private async rollBack(cursor: Cursor): Promise<{ fromBlock: bigint; removed: number }> {
    const { chainId, escrowAddress } = this.config;
    const candidates = await this.db
      .selectFrom('chain_events')
      .select(['block_number', 'block_hash'])
      .distinct()
      .where('chain_id', '=', chainId)
      .where('contract_address', '=', escrowAddress)
      .where('removed', '=', false)
      .where('block_number', '<=', cursor.lastBlock.toString())
      .orderBy('block_number', 'desc')
      .execute();

    let safe: Cursor | undefined;
    for (const candidate of candidates) {
      const blockNumber = BigInt(candidate.block_number);
      const block = await this.headerOrUndefined(blockNumber);
      if (block?.hash === bytesToHex(candidate.block_hash)) {
        safe = { lastBlock: blockNumber, lastBlockHash: block.hash };
        break;
      }
    }
    const fromBlock = safe === undefined ? this.config.startBlock : safe.lastBlock + 1n;

    const result = await this.db.transaction().execute(async (trx) => {
      const removed = await trx
        .updateTable('chain_events')
        .set({ removed: true })
        .where('chain_id', '=', chainId)
        .where('contract_address', '=', escrowAddress)
        .where('block_number', '>=', fromBlock.toString())
        .where('removed', '=', false)
        .returning('onchain_deal_id')
        .execute();
      if (!(await this.moveCursor(trx, cursor, safe))) throw new CursorMovedError();

      const deals = new Map<string, Buffer>();
      for (const { onchain_deal_id: dealId } of removed) {
        if (dealId !== null) deals.set(dealId.toString('hex'), dealId);
      }
      let reprojected = 0;
      for (const dealId of deals.values()) {
        if (await this.projector.reprojectIn(trx, dealId)) reprojected += 1;
      }
      return { removed: removed.length, deals: deals.size, reprojected };
    });

    this.logger.warn(
      {
        cursorBlock: cursor.lastBlock.toString(),
        fromBlock: fromBlock.toString(),
        removed: result.removed,
        deals: result.deals,
        reprojected: result.reprojected,
      },
      'chain reorganised under the indexer; events rolled back',
    );
    return { fromBlock, removed: result.removed };
  }

  private async loadCursor(): Promise<Cursor | undefined> {
    const row = await this.db
      .selectFrom('chain_cursors')
      .select(['last_block', 'last_block_hash'])
      .where('chain_id', '=', this.config.chainId)
      .where('contract_address', '=', this.config.escrowAddress)
      .executeTakeFirst();
    return row === undefined
      ? undefined
      : { lastBlock: BigInt(row.last_block), lastBlockHash: bytesToHex(row.last_block_hash) };
  }

  /**
   * Moves the cursor from `previous` to `next` (undefined: no cursor, start over). Fails, without
   * changing anything, when the cursor is no longer `previous` because another indexer moved it.
   */
  private async moveCursor(
    trx: Db,
    previous: Cursor | undefined,
    next: Cursor | undefined,
  ): Promise<boolean> {
    const { chainId, escrowAddress } = this.config;
    if (previous === undefined) {
      if (next === undefined) return true;
      const inserted = await trx
        .insertInto('chain_cursors')
        .values({
          chain_id: chainId,
          contract_address: escrowAddress,
          last_block: next.lastBlock.toString(),
          last_block_hash: hexToBytes(next.lastBlockHash),
        })
        .onConflict((conflict) => conflict.columns(['chain_id', 'contract_address']).doNothing())
        .returning('last_block')
        .executeTakeFirst();
      return inserted !== undefined;
    }

    if (next === undefined) {
      const deleted = await trx
        .deleteFrom('chain_cursors')
        .where('chain_id', '=', chainId)
        .where('contract_address', '=', escrowAddress)
        .where('last_block', '=', previous.lastBlock.toString())
        .where('last_block_hash', '=', hexToBytes(previous.lastBlockHash))
        .executeTakeFirst();
      return deleted.numDeletedRows === 1n;
    }
    const updated = await trx
      .updateTable('chain_cursors')
      .set({
        last_block: next.lastBlock.toString(),
        last_block_hash: hexToBytes(next.lastBlockHash),
        updated_at: sql<Date>`now()`,
      })
      .where('chain_id', '=', chainId)
      .where('contract_address', '=', escrowAddress)
      .where('last_block', '=', previous.lastBlock.toString())
      .where('last_block_hash', '=', hexToBytes(previous.lastBlockHash))
      .executeTakeFirst();
    return updated.numUpdatedRows === 1n;
  }

  private async header(blockNumber: bigint): Promise<BlockHeader> {
    const block = await this.client.getBlock({ blockNumber });
    return { hash: block.hash, timestamp: block.timestamp };
  }

  /** The header of a block, or undefined when the chain does not reach that height. */
  private async headerOrUndefined(blockNumber: bigint): Promise<BlockHeader | undefined> {
    try {
      return await this.header(blockNumber);
    } catch (error) {
      if (error instanceof BlockNotFoundError) return undefined;
      throw error;
    }
  }
}
