-- fraymus-spine: PostgreSQL + pgvector bootstrap (runs once, on an empty data dir).
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Hash-chained provenance receipts (Ed25519/HMAC signature, SHA-256 chain).
CREATE TABLE IF NOT EXISTS provenance_ledger (
  id            BIGSERIAL PRIMARY KEY,
  prev_sha256   CHAR(64)    NOT NULL,
  entry_sha256  CHAR(64)    NOT NULL UNIQUE,
  signature     TEXT,
  actor         TEXT        NOT NULL,
  action        TEXT        NOT NULL DEFAULT 'receipt',
  payload_json  JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (prev_sha256 ~ '^[0-9a-f]{64}$' AND entry_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE INDEX IF NOT EXISTS provenance_ledger_actor_idx ON provenance_ledger (actor, created_at);

-- Ouroboros RSI: draft -> test -> verdict history.
CREATE TABLE IF NOT EXISTS ouroboros_runs (
  id             BIGSERIAL PRIMARY KEY,
  run_id         UUID        NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  parent_run_id  UUID        REFERENCES ouroboros_runs (run_id),
  stage          TEXT        NOT NULL CHECK (stage IN ('draft', 'test', 'verdict')),
  draft_sha256   CHAR(64),
  test_report    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  verdict        TEXT        CHECK (verdict IN ('promote', 'reject', 'retry', 'pending')),
  receipt_sha256 CHAR(64),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Local RAG embeddings (768-d, e.g. nomic-embed-text).
CREATE TABLE IF NOT EXISTS rag_chunks (
  id          BIGSERIAL PRIMARY KEY,
  source      TEXT        NOT NULL,
  chunk_index INTEGER     NOT NULL DEFAULT 0,
  content     TEXT        NOT NULL,
  sha256      CHAR(64)    NOT NULL,
  embedding   vector(768),
  metadata    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, chunk_index, sha256)
);
CREATE INDEX IF NOT EXISTS rag_chunks_embedding_idx ON rag_chunks USING hnsw (embedding vector_cosine_ops);

-- Hindsight (fraymus-memory) gets its own role + database "hindsight" from init-hindsight.sh (needs the generated
-- HINDSIGHT_DB_PASSWORD, so it is not in this file).

-- Separate database for LiteLLM's spend/budget tables.
SELECT 'CREATE DATABASE litellm' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'litellm')\gexec
