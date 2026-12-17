-- migrate:up

-- Block time of each event. The projection fills deals.funded_at and the other *_at columns from
-- it, so re-projecting a deal after a reorg needs no RPC call. The indexer did not exist before
-- this migration, so the table is still empty and the column can be NOT NULL right away.
ALTER TABLE chain_events ADD COLUMN block_timestamp timestamptz NOT NULL;

-- Earlier hashes of a chain_txs row whose gas the relayer bumped. A replacement reuses the nonce,
-- so whichever of these transactions is mined settles the row.
ALTER TABLE chain_txs ADD COLUMN replaced_tx_hashes bytea[] NOT NULL DEFAULT '{}';

-- migrate:down

ALTER TABLE chain_txs DROP COLUMN replaced_tx_hashes;
ALTER TABLE chain_events DROP COLUMN block_timestamp;
