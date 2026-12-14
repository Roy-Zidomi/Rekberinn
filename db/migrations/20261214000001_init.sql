-- migrate:up

-- Rekberin initial schema. PostgreSQL 16 + pgvector >= 0.5 (HNSW).
-- Conventions:
--   * uuid primary keys (gen_random_uuid), timestamptz everywhere
--   * addresses as lowercase 0x-hex text, 32-byte hashes as bytea, token amounts as numeric(78,0) base units
--   * the chain is the source of truth for escrow state: deals.status is a projection written only by the
--     indexer, except the off-chain states draft, awaiting_payment, expired and cancelled
--   * async work goes through jobs (FOR UPDATE SKIP LOCKED); outgoing transactions through chain_txs (outbox)

CREATE EXTENSION IF NOT EXISTS vector;

-- Domains --------------------------------------------------------------------------------------------

CREATE DOMAIN eth_address AS text CHECK (VALUE ~ '^0x[0-9a-f]{40}$');
CREATE DOMAIN bytes32 AS bytea CHECK (octet_length(VALUE) = 32);
CREATE DOMAIN uint256 AS numeric(78, 0) CHECK (VALUE >= 0);
CREATE DOMAIN bps AS smallint CHECK (VALUE BETWEEN 0 AND 10000);

-- Enums ----------------------------------------------------------------------------------------------

CREATE TYPE deal_status AS ENUM (
  'draft', 'awaiting_payment', 'funded', 'shipped', 'delivered', 'disputed',
  'ruled', 'panel_review', 'released', 'refunded', 'resolved', 'expired', 'cancelled'
);
CREATE TYPE deal_category AS ENUM ('gadget', 'fashion', 'tiket', 'hobi', 'jasa', 'lainnya');
CREATE TYPE party_role AS ENUM ('buyer', 'seller');
CREATE TYPE user_role AS ENUM ('admin', 'panelist');
CREATE TYPE shipment_status AS ENUM ('registered', 'in_transit', 'delivered', 'invalid');
CREATE TYPE dispute_reason AS ENUM (
  'not_received', 'not_as_described', 'damaged', 'counterfeit', 'wrong_item',
  'invalid_shipment', 'buyer_unresponsive', 'other'
);
CREATE TYPE dispute_status AS ENUM (
  'pending_onchain', 'evidence', 'analyzing', 'ruled', 'panel_review', 'resolved', 'withdrawn'
);
CREATE TYPE evidence_kind AS ENUM ('photo', 'video', 'chat_screenshot', 'chat_export', 'receipt', 'document', 'other');
CREATE TYPE evidence_status AS ENUM ('uploading', 'processing', 'ready', 'rejected');
CREATE TYPE ruling_source AS ENUM ('wasit', 'panel', 'settlement', 'fallback');
CREATE TYPE ruling_status AS ENUM ('draft', 'signed', 'submitted', 'confirmed', 'failed');
CREATE TYPE review_reason AS ENUM ('appeal', 'wasit_referral', 'ruling_timeout');
CREATE TYPE settlement_status AS ENUM ('proposed', 'accepted', 'submitted', 'confirmed', 'rejected', 'expired');
CREATE TYPE risk_level AS ENUM ('low', 'medium', 'high');
CREATE TYPE job_status AS ENUM ('queued', 'running', 'succeeded', 'dead');
CREATE TYPE chain_tx_kind AS ENUM (
  'delivery_attestation', 'ruling', 'settlement', 'finalize_inspection', 'finalize_ruling', 'force_split'
);
CREATE TYPE chain_tx_status AS ENUM ('pending', 'submitted', 'confirmed', 'reverted', 'failed');
CREATE TYPE notification_channel AS ENUM ('in_app', 'email');
CREATE TYPE notification_status AS ENUM ('pending', 'sent', 'failed');
CREATE TYPE wasit_run_status AS ENUM ('running', 'succeeded', 'failed');

-- Helpers --------------------------------------------------------------------------------------------

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END
$$;

-- Identity -------------------------------------------------------------------------------------------

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_address    eth_address NOT NULL UNIQUE,
  display_name      text CHECK (char_length(display_name) BETWEEN 2 AND 40),
  email_enc         bytea,            -- AES-256-GCM: nonce || ciphertext || tag
  email_hmac        bytes32 UNIQUE,   -- HMAC-SHA256 of the lowercase email, for lookup
  email_verified_at timestamptz,
  phone_enc         bytea,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  CHECK ((email_enc IS NULL) = (email_hmac IS NULL))
);

CREATE TABLE user_roles (
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role       user_role NOT NULL,
  granted_by uuid REFERENCES users (id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE auth_nonces (
  nonce          text PRIMARY KEY CHECK (char_length(nonce) >= 16),
  wallet_address eth_address NOT NULL,
  issued_at      timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);
CREATE INDEX auth_nonces_expires_idx ON auth_nonces (expires_at);

CREATE TABLE sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash bytes32 NOT NULL UNIQUE,  -- SHA-256 of the session token; the token is never stored
  ip         inet,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Deals ----------------------------------------------------------------------------------------------

CREATE TABLE deals (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_code           text NOT NULL UNIQUE CHECK (public_code ~ '^[A-Z0-9]{8}$'),
  seller_id             uuid NOT NULL REFERENCES users (id),
  buyer_id              uuid REFERENCES users (id),
  title                 text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 120),
  description           text NOT NULL CHECK (char_length(description) <= 5000),
  category              deal_category NOT NULL,
  -- Offer (EIP-712), signed by the seller
  chain_id              integer NOT NULL,
  escrow_address        eth_address NOT NULL,
  token_address         eth_address NOT NULL,
  token_decimals        smallint NOT NULL CHECK (token_decimals BETWEEN 0 AND 36),
  amount                uint256 NOT NULL CHECK (amount > 0),
  deal_ref              bytes32 NOT NULL UNIQUE,
  onchain_deal_id       bytes32 NOT NULL UNIQUE,  -- keccak256(abi.encode(seller, dealRef))
  offer_buyer_address   eth_address,              -- NULL = open offer
  terms                 jsonb NOT NULL,           -- canonical terms, hashed into terms_hash
  terms_hash            bytes32 NOT NULL,
  ship_window_sec       integer NOT NULL CHECK (ship_window_sec > 0),
  delivery_window_sec   integer NOT NULL CHECK (delivery_window_sec > 0),
  inspection_window_sec integer NOT NULL CHECK (inspection_window_sec > 0),
  offer_expires_at      timestamptz NOT NULL,
  seller_signature      bytea,                    -- NULL while draft
  -- Projection of on-chain state, written by the indexer
  status                deal_status NOT NULL DEFAULT 'draft',
  buyer_address         eth_address,              -- msg.sender of fund()
  fee_bps               bps CHECK (fee_bps <= 500),
  final_buyer_bps       bps,
  funded_at             timestamptz,
  shipped_at            timestamptz,
  delivered_at          timestamptz,
  disputed_at           timestamptz,
  ruled_at              timestamptz,
  panel_at              timestamptz,
  closed_at             timestamptz,
  last_event_id         bigint,                   -- chain_events.id last applied; guards ordering
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deals_live_requires_signature
    CHECK (status IN ('draft', 'cancelled') OR seller_signature IS NOT NULL),
  CONSTRAINT deals_funded_requires_buyer
    CHECK (status IN ('draft', 'awaiting_payment', 'expired', 'cancelled')
           OR (buyer_address IS NOT NULL AND funded_at IS NOT NULL))
);
CREATE INDEX deals_seller_status_idx ON deals (seller_id, status);
CREATE INDEX deals_buyer_status_idx ON deals (buyer_id, status) WHERE buyer_id IS NOT NULL;
CREATE INDEX deals_offer_expiry_idx ON deals (offer_expires_at) WHERE status = 'awaiting_payment';

CREATE TABLE deal_media (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id     uuid NOT NULL REFERENCES deals (id) ON DELETE CASCADE,
  position    smallint NOT NULL CHECK (position BETWEEN 0 AND 9),
  storage_key text NOT NULL UNIQUE,
  mime_type   text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  sha256      bytes32 NOT NULL,  -- listed in terms, so terms_hash binds the photos
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deal_id, position)
);

-- Shipping -------------------------------------------------------------------------------------------

CREATE TABLE shipments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id             uuid NOT NULL UNIQUE REFERENCES deals (id),
  courier_code        text NOT NULL CHECK (courier_code ~ '^[a-z0-9_]{2,20}$'),
  tracking_number_enc bytea NOT NULL,
  tracking_hash       bytes32 NOT NULL UNIQUE,  -- HMAC(courier:resi); mirrors trackingUsed on-chain
  destination_city    text,
  status              shipment_status NOT NULL DEFAULT 'registered',
  next_check_at       timestamptz,
  last_checked_at     timestamptz,
  delivered_at        timestamptz,              -- time reported by the courier
  attested_at         timestamptz,              -- oracle signed the attestation
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shipments_due_idx ON shipments (next_check_at) WHERE status IN ('registered', 'in_transit');

CREATE TABLE shipment_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shipment_id uuid NOT NULL REFERENCES shipments (id) ON DELETE CASCADE,
  occurred_at timestamptz NOT NULL,
  status_text text NOT NULL,
  location    text,
  raw         jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, occurred_at, status_text)
);

-- Chain (indexer and relayer) ------------------------------------------------------------------------

CREATE TABLE chain_cursors (
  chain_id         integer NOT NULL,
  contract_address eth_address NOT NULL,
  last_block       bigint NOT NULL,
  last_block_hash  bytes32 NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_id, contract_address)
);

CREATE TABLE chain_events (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_id         integer NOT NULL,
  contract_address eth_address NOT NULL,
  block_number     bigint NOT NULL,
  block_hash       bytes32 NOT NULL,
  tx_hash          bytes32 NOT NULL,
  log_index        integer NOT NULL,
  event_name       text NOT NULL,
  onchain_deal_id  bytes32,
  args             jsonb NOT NULL,
  removed          boolean NOT NULL DEFAULT false,  -- true once a reorg dropped the block
  applied_at       timestamptz,                     -- projected into deals and related tables
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chain_id, tx_hash, log_index)
);
CREATE INDEX chain_events_deal_idx ON chain_events (onchain_deal_id, block_number, log_index);
CREATE INDEX chain_events_block_idx ON chain_events (chain_id, block_number);
CREATE INDEX chain_events_unapplied_idx ON chain_events (id) WHERE applied_at IS NULL AND NOT removed;

CREATE TABLE chain_txs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id        integer NOT NULL,
  kind            chain_tx_kind NOT NULL,
  deal_id         uuid REFERENCES deals (id),
  idempotency_key text NOT NULL UNIQUE,  -- e.g. 'ruling:<ruling id>', 'finalize_inspection:<deal id>'
  to_address      eth_address NOT NULL,
  function_name   text NOT NULL,
  args            jsonb NOT NULL,        -- decoded arguments; calldata is rebuilt from these
  status          chain_tx_status NOT NULL DEFAULT 'pending',
  from_address    eth_address,
  nonce           bigint,
  tx_hash         bytes32 UNIQUE,
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  submitted_at    timestamptz,
  confirmed_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chain_txs_ready_idx ON chain_txs (next_attempt_at) WHERE status IN ('pending', 'submitted');

-- Disputes -------------------------------------------------------------------------------------------

CREATE TABLE disputes (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id                 uuid NOT NULL UNIQUE REFERENCES deals (id),
  opened_by_user_id       uuid REFERENCES users (id),  -- NULL when the oracle opened it
  opened_by_role          party_role,                  -- NULL when the oracle opened it
  reason                  dispute_reason NOT NULL,
  description             text CHECK (char_length(description) <= 2000),
  reason_hash             bytes32 NOT NULL,
  status                  dispute_status NOT NULL DEFAULT 'pending_onchain',
  opened_at               timestamptz,                 -- from DisputeOpened
  evidence_deadline       timestamptz,
  buyer_evidence_done_at  timestamptz,
  seller_evidence_done_at timestamptz,
  resolved_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'pending_onchain' OR (opened_at IS NOT NULL AND evidence_deadline IS NOT NULL)),
  CHECK ((opened_by_user_id IS NULL) = (opened_by_role IS NULL))
);
CREATE INDEX disputes_evidence_deadline_idx ON disputes (evidence_deadline) WHERE status = 'evidence';

CREATE TABLE evidence (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id           uuid NOT NULL REFERENCES disputes (id),
  submitted_by_user_id uuid NOT NULL REFERENCES users (id),
  submitted_by_role    party_role NOT NULL,
  kind                 evidence_kind NOT NULL,
  status               evidence_status NOT NULL DEFAULT 'uploading',
  storage_key          text NOT NULL UNIQUE,
  mime_type            text NOT NULL,
  size_bytes           bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 52428800),  -- 50 MB
  sha256               bytes32,
  phash                bigint,                        -- 64-bit perceptual hash for images
  exif_stripped        boolean NOT NULL DEFAULT false,
  note                 text CHECK (char_length(note) <= 1000),
  ai_summary           text,
  ai_flags             text[] NOT NULL DEFAULT '{}',  -- e.g. {instruction_text,possible_edit,duplicate}
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'ready' OR sha256 IS NOT NULL)
);
CREATE INDEX evidence_dispute_idx ON evidence (dispute_id, created_at);
CREATE INDEX evidence_sha256_idx ON evidence (sha256);

CREATE TABLE rulings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id     uuid NOT NULL REFERENCES disputes (id),
  source         ruling_source NOT NULL,
  escalate       boolean NOT NULL DEFAULT false,
  buyer_bps      bps,
  confidence     numeric(4, 3) CHECK (confidence BETWEEN 0 AND 1),
  decision       jsonb NOT NULL,         -- findings, reasoning (Bahasa Indonesia), evidence and policy refs
  document_key   text,                   -- object storage key of the canonical JSON
  ruling_hash    bytes32 NOT NULL UNIQUE,
  model_id       text,                   -- e.g. claude-sonnet-5-5 (Wasit only)
  prompt_version text,
  signer_address eth_address,
  signature      bytea,
  status         ruling_status NOT NULL DEFAULT 'draft',
  chain_tx_id    uuid REFERENCES chain_txs (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (escalate OR buyer_bps IS NOT NULL),
  CHECK (source = 'wasit' OR NOT escalate),
  CHECK (source <> 'wasit' OR escalate OR buyer_bps % 2500 = 0),
  CHECK (source <> 'fallback' OR buyer_bps = 5000)
);
CREATE INDEX rulings_dispute_idx ON rulings (dispute_id, created_at DESC);

CREATE TABLE panel_reviews (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id           uuid NOT NULL UNIQUE REFERENCES disputes (id),
  reason               review_reason NOT NULL,
  requested_by_user_id uuid REFERENCES users (id),  -- NULL for wasit_referral
  statement            text CHECK (char_length(statement) <= 2000),
  started_at           timestamptz,                 -- from PanelReviewStarted
  assigned_to_user_id  uuid REFERENCES users (id),
  decided_at           timestamptz,
  ruling_id            uuid REFERENCES rulings (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX panel_reviews_open_idx ON panel_reviews (started_at) WHERE decided_at IS NULL;

CREATE TABLE settlements (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id          uuid NOT NULL REFERENCES deals (id),
  proposed_by_role party_role NOT NULL,
  buyer_bps        bps NOT NULL,
  deadline         timestamptz NOT NULL,
  buyer_signature  bytea,
  seller_signature bytea,
  status           settlement_status NOT NULL DEFAULT 'proposed',
  chain_tx_id      uuid REFERENCES chain_txs (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('accepted', 'submitted', 'confirmed')
         OR (buyer_signature IS NOT NULL AND seller_signature IS NOT NULL))
);
CREATE UNIQUE INDEX settlements_one_open_per_deal ON settlements (deal_id)
  WHERE status IN ('proposed', 'accepted', 'submitted');

-- Risk -----------------------------------------------------------------------------------------------

CREATE TABLE risk_assessments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id       uuid NOT NULL REFERENCES deals (id),
  score         smallint NOT NULL CHECK (score BETWEEN 0 AND 100),
  level         risk_level NOT NULL,
  signals       jsonb NOT NULL,  -- [{"code": "new_seller", "points": 20, "detail": "..."}]
  model_version text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (level = CASE WHEN score >= 60 THEN 'high'::risk_level
                      WHEN score >= 30 THEN 'medium'::risk_level
                      ELSE 'low'::risk_level END)
);
CREATE INDEX risk_assessments_deal_idx ON risk_assessments (deal_id, created_at DESC);

-- Jobs, notifications, audit -------------------------------------------------------------------------

CREATE TABLE jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue           text NOT NULL CHECK (queue ~ '^[a-z]+(\.[a-z_]+)+$'),  -- e.g. wasit.analyze
  payload         jsonb NOT NULL DEFAULT '{}',
  status          job_status NOT NULL DEFAULT 'queued',
  priority        smallint NOT NULL DEFAULT 100,  -- lower runs first
  run_at          timestamptz NOT NULL DEFAULT now(),
  attempts        integer NOT NULL DEFAULT 0,
  max_attempts    integer NOT NULL DEFAULT 8,
  locked_by       text,
  locked_at       timestamptz,
  last_error      text,
  idempotency_key text UNIQUE,
  trace_parent    text,                           -- W3C traceparent, continues the OTel trace
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX jobs_ready_idx ON jobs (queue, priority, run_at) WHERE status = 'queued';
CREATE INDEX jobs_running_idx ON jobs (locked_at) WHERE status = 'running';

CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  deal_id    uuid REFERENCES deals (id),
  channel    notification_channel NOT NULL,
  template   text NOT NULL,  -- e.g. deal.funded
  payload    jsonb NOT NULL DEFAULT '{}',
  status     notification_status NOT NULL DEFAULT 'pending',
  sent_at    timestamptz,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_unread_idx ON notifications (user_id, created_at DESC)
  WHERE read_at IS NULL AND channel = 'in_app';

CREATE TABLE audit_logs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id uuid REFERENCES users (id),
  actor_kind    text NOT NULL CHECK (actor_kind IN ('user', 'admin', 'panelist', 'system', 'wasit', 'oracle')),
  action        text NOT NULL,  -- e.g. evidence.view, role.grant
  entity_type   text NOT NULL,
  entity_id     text NOT NULL,
  data          jsonb NOT NULL DEFAULT '{}',
  ip            inet,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id, created_at);

-- Wasit (AI) -----------------------------------------------------------------------------------------

CREATE TABLE policy_documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug           text NOT NULL,
  version        integer NOT NULL CHECK (version > 0),
  title          text NOT NULL,
  content_md     text NOT NULL,
  effective_from date NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (slug, version)
);

CREATE TABLE policy_chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES policy_documents (id) ON DELETE CASCADE,
  chunk_index integer NOT NULL,
  heading     text,
  content     text NOT NULL,
  embedding   vector(1024) NOT NULL,  -- must match the dimension of EMBEDDING_MODEL
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, chunk_index)
);
CREATE INDEX policy_chunks_embedding_idx ON policy_chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE wasit_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id     uuid NOT NULL REFERENCES disputes (id),
  status         wasit_run_status NOT NULL DEFAULT 'running',
  model_id       text NOT NULL,
  prompt_version text NOT NULL,
  input_tokens   integer,
  output_tokens  integer,
  cost_usd       numeric(10, 4),
  trace_id       text,
  error          text,
  ruling_id      uuid REFERENCES rulings (id),
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz
);
CREATE INDEX wasit_runs_dispute_idx ON wasit_runs (dispute_id, started_at DESC);

-- Triggers -------------------------------------------------------------------------------------------

CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER deals_set_updated_at BEFORE UPDATE ON deals FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER shipments_set_updated_at BEFORE UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER chain_txs_set_updated_at BEFORE UPDATE ON chain_txs FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER disputes_set_updated_at BEFORE UPDATE ON disputes FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER evidence_set_updated_at BEFORE UPDATE ON evidence FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER rulings_set_updated_at BEFORE UPDATE ON rulings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER panel_reviews_set_updated_at BEFORE UPDATE ON panel_reviews FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER settlements_set_updated_at BEFORE UPDATE ON settlements FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- migrate:down

DROP TABLE IF EXISTS
  wasit_runs, policy_chunks, policy_documents, audit_logs, notifications, jobs, risk_assessments,
  settlements, panel_reviews, rulings, evidence, disputes, chain_txs, chain_events, chain_cursors,
  shipment_events, shipments, deal_media, deals, sessions, auth_nonces, user_roles, users;

DROP FUNCTION IF EXISTS set_updated_at(), forbid_mutation();

DROP TYPE IF EXISTS
  deal_status, deal_category, party_role, user_role, shipment_status, dispute_reason, dispute_status,
  evidence_kind, evidence_status, ruling_source, ruling_status, review_reason, settlement_status,
  risk_level, job_status, chain_tx_kind, chain_tx_status, notification_channel, notification_status,
  wasit_run_status;

DROP DOMAIN IF EXISTS eth_address, bytes32, uint256, bps;

DROP EXTENSION IF EXISTS vector;
