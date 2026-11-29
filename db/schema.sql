SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: timescaledb; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS timescaledb WITH SCHEMA public;


--
-- Name: EXTENSION timescaledb; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION timescaledb IS 'Enables scalable inserts and complex queries for time-series data (Community Edition)';


--
-- Name: continuous_futures_on(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.continuous_futures_on(as_of date) RETURNS TABLE(alias text, symbol text)
    LANGUAGE sql STABLE
    AS $$
  WITH live AS (
    SELECT f.symbol,
           row_number() OVER (ORDER BY f.last_trading_date, f.symbol) AS position
    FROM future_details f
    WHERE f.underlying_index = 'VN30'
      AND f.last_trading_date >= as_of
  )
  SELECT CASE position WHEN 1 THEN 'VN30F1M' ELSE 'VN30F2M' END, live.symbol
  FROM live
  WHERE position <= 2
$$;


--
-- Name: ledger_assert_posting_account_kind(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ledger_assert_posting_account_kind() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE acct_kind text;
BEGIN
  IF NEW.bucket LIKE 'sys.%' THEN
    RETURN NEW;
  END IF;
  SELECT kind INTO acct_kind FROM paper_accounts WHERE id = NEW.account_id;
  IF NEW.bucket LIKE 'fut.%' AND acct_kind IS DISTINCT FROM 'derivatives' THEN
    RAISE EXCEPTION 'bucket % is only valid on derivatives accounts (account % is %)',
      NEW.bucket, NEW.account_id, acct_kind USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.bucket IN ('cash.available', 'cash.held', 'sec.available', 'sec.held', 'sec.pending')
     AND acct_kind IS DISTINCT FROM 'base' THEN
    RAISE EXCEPTION 'bucket % is only valid on base accounts (account % is %)',
      NEW.bucket, NEW.account_id, acct_kind USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: ledger_assert_journal_balanced(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ledger_assert_journal_balanced() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE offending record;
BEGIN
  SELECT unit, sum(amount) AS total INTO offending FROM ledger_postings
   WHERE journal_id = NEW.journal_id GROUP BY unit HAVING sum(amount) <> 0 LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ledger journal % is unbalanced for unit %: postings sum to %',
      NEW.journal_id, offending.unit, offending.total USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;


--
-- Name: ledger_assert_journal_has_postings(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ledger_assert_journal_has_postings() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ledger_postings WHERE journal_id = NEW.id) THEN
    RAISE EXCEPTION 'ledger journal % (%) has no postings', NEW.id, NEW.idempotency_key USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;


--
-- Name: ledger_forbid_rewrite(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ledger_forbid_rewrite() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('gemtrade.allow_ledger_delete', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'ledger is append-only (% on %); post a reversing journal instead', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: _compressed_hypertable_2; Type: TABLE; Schema: _timescaledb_internal; Owner: -
--

CREATE TABLE _timescaledb_internal._compressed_hypertable_2 (
);


--
-- Name: _compressed_hypertable_5; Type: TABLE; Schema: _timescaledb_internal; Owner: -
--

CREATE TABLE _timescaledb_internal._compressed_hypertable_5 (
);


--
-- Name: ohlcv_1m; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ohlcv_1m (
    symbol text NOT NULL,
    ts timestamp with time zone NOT NULL,
    open bigint NOT NULL,
    high bigint NOT NULL,
    low bigint NOT NULL,
    close bigint NOT NULL,
    volume bigint NOT NULL,
    CONSTRAINT ohlcv_1m_check CHECK (((high >= low) AND (high >= open) AND (high >= close) AND (low <= open) AND (low <= close))),
    CONSTRAINT ohlcv_1m_volume_check CHECK ((volume >= 0))
);


--
-- Name: _direct_view_6; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._direct_view_6 AS
 SELECT symbol,
    public.time_bucket('00:05:00'::interval, ts) AS ts,
    public.first(open, ts) AS open,
    max(high) AS high,
    min(low) AS low,
    public.last(close, ts) AS close,
    (sum(volume))::bigint AS volume
   FROM public.ohlcv_1m
  GROUP BY symbol, (public.time_bucket('00:05:00'::interval, ts));


--
-- Name: _direct_view_7; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._direct_view_7 AS
 SELECT symbol,
    public.time_bucket('00:15:00'::interval, ts) AS ts,
    public.first(open, ts) AS open,
    max(high) AS high,
    min(low) AS low,
    public.last(close, ts) AS close,
    (sum(volume))::bigint AS volume
   FROM public.ohlcv_1m
  GROUP BY symbol, (public.time_bucket('00:15:00'::interval, ts));


--
-- Name: _direct_view_8; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._direct_view_8 AS
 SELECT symbol,
    public.time_bucket('01:00:00'::interval, ts) AS ts,
    public.first(open, ts) AS open,
    max(high) AS high,
    min(low) AS low,
    public.last(close, ts) AS close,
    (sum(volume))::bigint AS volume
   FROM public.ohlcv_1m
  GROUP BY symbol, (public.time_bucket('01:00:00'::interval, ts));


--
-- Name: _materialized_hypertable_6; Type: TABLE; Schema: _timescaledb_internal; Owner: -
--

CREATE TABLE _timescaledb_internal._materialized_hypertable_6 (
    symbol text,
    ts timestamp with time zone NOT NULL,
    open bigint,
    high bigint,
    low bigint,
    close bigint,
    volume bigint
);


--
-- Name: _materialized_hypertable_7; Type: TABLE; Schema: _timescaledb_internal; Owner: -
--

CREATE TABLE _timescaledb_internal._materialized_hypertable_7 (
    symbol text,
    ts timestamp with time zone NOT NULL,
    open bigint,
    high bigint,
    low bigint,
    close bigint,
    volume bigint
);


--
-- Name: _materialized_hypertable_8; Type: TABLE; Schema: _timescaledb_internal; Owner: -
--

CREATE TABLE _timescaledb_internal._materialized_hypertable_8 (
    symbol text,
    ts timestamp with time zone NOT NULL,
    open bigint,
    high bigint,
    low bigint,
    close bigint,
    volume bigint
);


--
-- Name: _partial_view_6; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._partial_view_6 AS
 SELECT symbol,
    public.time_bucket('00:05:00'::interval, ts) AS ts,
    public.first(open, ts) AS open,
    max(high) AS high,
    min(low) AS low,
    public.last(close, ts) AS close,
    (sum(volume))::bigint AS volume
   FROM public.ohlcv_1m
  GROUP BY symbol, (public.time_bucket('00:05:00'::interval, ts));


--
-- Name: _partial_view_7; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._partial_view_7 AS
 SELECT symbol,
    public.time_bucket('00:15:00'::interval, ts) AS ts,
    public.first(open, ts) AS open,
    max(high) AS high,
    min(low) AS low,
    public.last(close, ts) AS close,
    (sum(volume))::bigint AS volume
   FROM public.ohlcv_1m
  GROUP BY symbol, (public.time_bucket('00:15:00'::interval, ts));


--
-- Name: _partial_view_8; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._partial_view_8 AS
 SELECT symbol,
    public.time_bucket('01:00:00'::interval, ts) AS ts,
    public.first(open, ts) AS open,
    max(high) AS high,
    min(low) AS low,
    public.last(close, ts) AS close,
    (sum(volume))::bigint AS volume
   FROM public.ohlcv_1m
  GROUP BY symbol, (public.time_bucket('01:00:00'::interval, ts));


--
-- Name: adjustment_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.adjustment_events (
    symbol text NOT NULL,
    detected_on date NOT NULL,
    ref_date date NOT NULL,
    old_close bigint NOT NULL,
    new_close bigint NOT NULL,
    factor numeric(20,12) NOT NULL,
    source text NOT NULL
);


--
-- Name: auth_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_tokens (
    token_hash text NOT NULL,
    user_id uuid NOT NULL,
    purpose text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    CONSTRAINT auth_tokens_purpose_check CHECK ((purpose = ANY (ARRAY['verify_email'::text, 'reset_password'::text])))
);


--
-- Name: cash_balances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cash_balances (
    account_id uuid NOT NULL,
    available bigint DEFAULT 0 NOT NULL,
    held bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cash_balances_available_check CHECK ((available >= 0)),
    CONSTRAINT cash_balances_held_check CHECK ((held >= 0))
);


--
-- Name: continuous_futures; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.continuous_futures AS
 SELECT alias,
    symbol
   FROM public.continuous_futures_on(((now() AT TIME ZONE 'Asia/Ho_Chi_Minh'::text))::date) continuous_futures_on(alias, symbol);


--
-- Name: corporate_action_observations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.corporate_action_observations (
    id bigint NOT NULL,
    source text NOT NULL,
    symbol text NOT NULL,
    kind text NOT NULL,
    kind_class text GENERATED ALWAYS AS (
CASE
    WHEN (kind = 'cash_dividend'::text) THEN 'cash'::text
    ELSE 'shares'::text
END) STORED,
    ex_date date NOT NULL,
    record_date date,
    payment_date date,
    cash_per_share bigint,
    ratio_numerator integer,
    ratio_denominator integer,
    raw jsonb NOT NULL,
    observed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT corporate_action_observations_cash_per_share_check CHECK ((cash_per_share > 0)),
    CONSTRAINT corporate_action_observations_check CHECK (((kind = 'cash_dividend'::text) = (cash_per_share IS NOT NULL))),
    CONSTRAINT corporate_action_observations_check1 CHECK (((kind = 'cash_dividend'::text) = ((ratio_numerator IS NULL) AND (ratio_denominator IS NULL)))),
    CONSTRAINT corporate_action_observations_kind_check CHECK ((kind = ANY (ARRAY['cash_dividend'::text, 'stock_dividend'::text, 'bonus_shares'::text]))),
    CONSTRAINT corporate_action_observations_ratio_denominator_check CHECK ((ratio_denominator > 0)),
    CONSTRAINT corporate_action_observations_ratio_numerator_check CHECK ((ratio_numerator > 0)),
    CONSTRAINT corporate_action_observations_source_check CHECK ((source = ANY (ARRAY['dnse'::text, 'vnstock'::text, 'manual'::text])))
);


--
-- Name: corporate_action_observations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.corporate_action_observations ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.corporate_action_observations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: corporate_actions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.corporate_actions (
    id bigint NOT NULL,
    symbol text NOT NULL,
    kind text NOT NULL,
    kind_class text GENERATED ALWAYS AS (
CASE
    WHEN (kind = 'cash_dividend'::text) THEN 'cash'::text
    ELSE 'shares'::text
END) STORED,
    ex_date date NOT NULL,
    record_date date,
    payment_date date,
    cash_per_share bigint,
    ratio_numerator integer,
    ratio_denominator integer,
    source text NOT NULL,
    status text NOT NULL,
    status_reason text,
    note text,
    reconciled_at timestamp with time zone DEFAULT now() NOT NULL,
    applied_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT corporate_actions_cash_per_share_check CHECK ((cash_per_share > 0)),
    CONSTRAINT corporate_actions_check CHECK (((kind = 'cash_dividend'::text) = (cash_per_share IS NOT NULL))),
    CONSTRAINT corporate_actions_check1 CHECK (((kind = 'cash_dividend'::text) = ((ratio_numerator IS NULL) AND (ratio_denominator IS NULL)))),
    CONSTRAINT corporate_actions_check2 CHECK (((payment_date IS NULL) OR ((kind = 'cash_dividend'::text) AND (payment_date >= ex_date)))),
    CONSTRAINT corporate_actions_check3 CHECK (((record_date IS NULL) OR (record_date >= ex_date))),
    CONSTRAINT corporate_actions_check4 CHECK (((applied_at IS NULL) OR (status <> 'conflict'::text))),
    CONSTRAINT corporate_actions_check5 CHECK (((source = 'manual'::text) = (status = 'manual'::text))),
    CONSTRAINT corporate_actions_kind_check CHECK ((kind = ANY (ARRAY['cash_dividend'::text, 'stock_dividend'::text, 'bonus_shares'::text]))),
    CONSTRAINT corporate_actions_ratio_denominator_check CHECK ((ratio_denominator > 0)),
    CONSTRAINT corporate_actions_ratio_numerator_check CHECK ((ratio_numerator > 0)),
    CONSTRAINT corporate_actions_source_check CHECK ((source = ANY (ARRAY['dnse'::text, 'vnstock'::text, 'manual'::text]))),
    CONSTRAINT corporate_actions_status_check CHECK ((status = ANY (ARRAY['confirmed'::text, 'single_source'::text, 'conflict'::text, 'manual'::text])))
);


--
-- Name: corporate_actions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.corporate_actions ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.corporate_actions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: cw_details; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cw_details (
    symbol text NOT NULL,
    underlying text NOT NULL,
    issuer text NOT NULL,
    exercise_price bigint NOT NULL,
    conversion_ratio numeric(12,4) NOT NULL,
    maturity_date date NOT NULL,
    last_trading_date date NOT NULL,
    CONSTRAINT cw_details_conversion_ratio_check CHECK ((conversion_ratio > (0)::numeric)),
    CONSTRAINT cw_details_exercise_price_check CHECK ((exercise_price > 0))
);


--
-- Name: fills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fills (
    id bigint NOT NULL,
    order_id uuid NOT NULL,
    bar_ts timestamp with time zone NOT NULL,
    qty integer NOT NULL,
    price bigint NOT NULL,
    fee bigint NOT NULL,
    tax bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT fills_fee_check CHECK ((fee >= 0)),
    CONSTRAINT fills_price_check CHECK ((price > 0)),
    CONSTRAINT fills_qty_check CHECK ((qty > 0)),
    CONSTRAINT fills_tax_check CHECK ((tax >= 0))
);


--
-- Name: fills_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.fills ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.fills_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: future_details; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.future_details (
    symbol text NOT NULL,
    underlying_index text NOT NULL,
    contract_month date NOT NULL,
    last_trading_date date NOT NULL,
    multiplier integer NOT NULL,
    CONSTRAINT future_details_multiplier_check CHECK ((multiplier > 0))
);


--
-- Name: futures_balances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.futures_balances (
    account_id uuid NOT NULL,
    cash bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: futures_positions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.futures_positions (
    account_id uuid NOT NULL,
    symbol text NOT NULL,
    net_qty integer DEFAULT 0 NOT NULL,
    avg_price bigint DEFAULT 0 NOT NULL,
    last_settle_price bigint,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT futures_positions_avg_price_check CHECK ((avg_price >= 0)),
    CONSTRAINT futures_positions_last_settle_price_check CHECK ((last_settle_price > 0))
);


--
-- Name: indicators_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.indicators_daily (
    symbol text NOT NULL,
    date date NOT NULL,
    sma20 double precision,
    sma50 double precision,
    sma200 double precision,
    ema12 double precision,
    ema26 double precision,
    rsi14 double precision,
    macd double precision,
    macd_signal double precision,
    macd_hist double precision,
    bb_upper double precision,
    bb_middle double precision,
    bb_lower double precision,
    stoch_k double precision,
    stoch_d double precision,
    atr14 double precision,
    volume_ma20 double precision,
    computed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instrument_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instrument_groups (
    code text NOT NULL,
    symbol text NOT NULL
);


--
-- Name: instrument_settlements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instrument_settlements (
    symbol text NOT NULL,
    settled_on date NOT NULL,
    settlement_price bigint NOT NULL,
    closes_source text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT instrument_settlements_closes_source_check CHECK ((closes_source = ANY (ARRAY['ohlcv_1d_raw'::text, 'ohlcv_1d'::text]))),
    CONSTRAINT instrument_settlements_settlement_price_check CHECK ((settlement_price > 0))
);


--
-- Name: instruments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instruments (
    symbol text NOT NULL,
    exchange text NOT NULL,
    name text,
    kind text NOT NULL,
    price_scale smallint NOT NULL,
    status text DEFAULT 'listed'::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT instruments_exchange_check CHECK ((exchange = ANY (ARRAY['HOSE'::text, 'HNX'::text, 'UPCOM'::text, 'INDEX'::text]))),
    CONSTRAINT instruments_kind_check CHECK ((kind = ANY (ARRAY['stock'::text, 'etf'::text, 'cw'::text, 'future'::text, 'index'::text]))),
    CONSTRAINT instruments_price_scale_check CHECK (((price_scale >= 0) AND (price_scale <= 8))),
    CONSTRAINT instruments_status_check CHECK ((status = ANY (ARRAY['listed'::text, 'suspended'::text, 'delisted'::text, 'expired'::text])))
);


--
-- Name: job_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_runs (
    id bigint NOT NULL,
    job text NOT NULL,
    partition text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    status text NOT NULL,
    rows bigint,
    detail jsonb,
    error text,
    CONSTRAINT job_runs_status_check CHECK ((status = ANY (ARRAY['running'::text, 'success'::text, 'partial'::text, 'failed'::text])))
);


--
-- Name: job_runs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.job_runs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: job_runs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.job_runs_id_seq OWNED BY public.job_runs.id;


--
-- Name: ledger_journals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ledger_journals (
    id bigint NOT NULL,
    account_id uuid NOT NULL,
    kind text NOT NULL,
    ref_type text NOT NULL,
    ref_id text NOT NULL,
    trading_date date NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    idempotency_key text NOT NULL,
    CONSTRAINT ledger_journals_kind_check CHECK ((kind = ANY (ARRAY['account_open'::text, 'order_hold'::text, 'order_fill'::text, 'order_release'::text, 'settlement'::text, 'corporate_action'::text, 'instrument_expiry'::text]))),
    CONSTRAINT ledger_journals_ref_type_check CHECK ((ref_type = ANY (ARRAY['account'::text, 'order'::text, 'corporate_action'::text, 'instrument'::text])))
);


--
-- Name: ledger_journals_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.ledger_journals ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.ledger_journals_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: ledger_postings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ledger_postings (
    id bigint NOT NULL,
    journal_id bigint NOT NULL,
    account_id uuid NOT NULL,
    bucket text NOT NULL,
    unit text NOT NULL,
    amount bigint NOT NULL,
    available_on date,
    CONSTRAINT ledger_postings_amount_check CHECK ((amount <> 0)),
    CONSTRAINT ledger_postings_bucket_check CHECK ((bucket = ANY (ARRAY['cash.available'::text, 'cash.held'::text, 'sec.available'::text, 'sec.held'::text, 'sec.pending'::text, 'fut.cash'::text, 'fut.position'::text, 'sys.capital'::text, 'sys.market'::text, 'sys.fees'::text, 'sys.tax'::text, 'sys.mtm'::text, 'sys.corporate'::text]))),
    CONSTRAINT ledger_postings_check CHECK (((account_id = '00000000-0000-0000-0000-000000000000'::uuid) = (bucket ~~ 'sys.%'::text))),
    CONSTRAINT ledger_postings_check1 CHECK (((bucket = 'sec.pending'::text) = (available_on IS NOT NULL))),
    CONSTRAINT ledger_postings_check2 CHECK (((bucket !~~ 'cash.%'::text) OR (unit = 'VND'::text))),
    CONSTRAINT ledger_postings_check3 CHECK (((bucket <> ALL (ARRAY['sec.available'::text, 'sec.held'::text, 'sec.pending'::text])) OR (unit <> 'VND'::text))),
    CONSTRAINT ledger_postings_fut_cash_unit CHECK (((bucket <> 'fut.cash'::text) OR (unit = 'VND'::text))),
    CONSTRAINT ledger_postings_fut_position_unit CHECK (((bucket <> 'fut.position'::text) OR (unit <> 'VND'::text)))
);


--
-- Name: ledger_postings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.ledger_postings ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.ledger_postings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: market_rule_sets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.market_rule_sets (
    id bigint NOT NULL,
    scope text NOT NULL,
    effective_from date NOT NULL,
    params jsonb NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT market_rule_sets_scope_check CHECK ((scope = ANY (ARRAY['HOSE'::text, 'HNX'::text, 'UPCOM'::text, 'CW'::text, 'VN30F'::text, 'FEES'::text, 'MATCHING'::text, 'CORPORATE'::text])))
);


--
-- Name: market_rule_sets_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.market_rule_sets ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.market_rule_sets_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: ohlcv_15m; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.ohlcv_15m AS
 SELECT _materialized_hypertable_7.symbol,
    _materialized_hypertable_7.ts,
    _materialized_hypertable_7.open,
    _materialized_hypertable_7.high,
    _materialized_hypertable_7.low,
    _materialized_hypertable_7.close,
    _materialized_hypertable_7.volume
   FROM _timescaledb_internal._materialized_hypertable_7
  WHERE (_materialized_hypertable_7.ts < COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(7)), '-infinity'::timestamp with time zone))
UNION ALL
 SELECT ohlcv_1m.symbol,
    public.time_bucket('00:15:00'::interval, ohlcv_1m.ts) AS ts,
    public.first(ohlcv_1m.open, ohlcv_1m.ts) AS open,
    max(ohlcv_1m.high) AS high,
    min(ohlcv_1m.low) AS low,
    public.last(ohlcv_1m.close, ohlcv_1m.ts) AS close,
    (sum(ohlcv_1m.volume))::bigint AS volume
   FROM public.ohlcv_1m
  WHERE (ohlcv_1m.ts >= COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(7)), '-infinity'::timestamp with time zone))
  GROUP BY ohlcv_1m.symbol, (public.time_bucket('00:15:00'::interval, ohlcv_1m.ts));


--
-- Name: ohlcv_1d; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ohlcv_1d (
    symbol text NOT NULL,
    date date NOT NULL,
    open bigint NOT NULL,
    high bigint NOT NULL,
    low bigint NOT NULL,
    close bigint NOT NULL,
    volume bigint NOT NULL,
    source text NOT NULL,
    ingested_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ohlcv_1d_raw; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ohlcv_1d_raw (
    symbol text NOT NULL,
    date date NOT NULL,
    open bigint NOT NULL,
    high bigint NOT NULL,
    low bigint NOT NULL,
    close bigint NOT NULL,
    volume bigint NOT NULL,
    source text NOT NULL,
    captured_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ohlcv_1h; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.ohlcv_1h AS
 SELECT _materialized_hypertable_8.symbol,
    _materialized_hypertable_8.ts,
    _materialized_hypertable_8.open,
    _materialized_hypertable_8.high,
    _materialized_hypertable_8.low,
    _materialized_hypertable_8.close,
    _materialized_hypertable_8.volume
   FROM _timescaledb_internal._materialized_hypertable_8
  WHERE (_materialized_hypertable_8.ts < COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(8)), '-infinity'::timestamp with time zone))
UNION ALL
 SELECT ohlcv_1m.symbol,
    public.time_bucket('01:00:00'::interval, ohlcv_1m.ts) AS ts,
    public.first(ohlcv_1m.open, ohlcv_1m.ts) AS open,
    max(ohlcv_1m.high) AS high,
    min(ohlcv_1m.low) AS low,
    public.last(ohlcv_1m.close, ohlcv_1m.ts) AS close,
    (sum(ohlcv_1m.volume))::bigint AS volume
   FROM public.ohlcv_1m
  WHERE (ohlcv_1m.ts >= COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(8)), '-infinity'::timestamp with time zone))
  GROUP BY ohlcv_1m.symbol, (public.time_bucket('01:00:00'::interval, ohlcv_1m.ts));


--
-- Name: ohlcv_5m; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.ohlcv_5m AS
 SELECT _materialized_hypertable_6.symbol,
    _materialized_hypertable_6.ts,
    _materialized_hypertable_6.open,
    _materialized_hypertable_6.high,
    _materialized_hypertable_6.low,
    _materialized_hypertable_6.close,
    _materialized_hypertable_6.volume
   FROM _timescaledb_internal._materialized_hypertable_6
  WHERE (_materialized_hypertable_6.ts < COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(6)), '-infinity'::timestamp with time zone))
UNION ALL
 SELECT ohlcv_1m.symbol,
    public.time_bucket('00:05:00'::interval, ohlcv_1m.ts) AS ts,
    public.first(ohlcv_1m.open, ohlcv_1m.ts) AS open,
    max(ohlcv_1m.high) AS high,
    min(ohlcv_1m.low) AS low,
    public.last(ohlcv_1m.close, ohlcv_1m.ts) AS close,
    (sum(ohlcv_1m.volume))::bigint AS volume
   FROM public.ohlcv_1m
  WHERE (ohlcv_1m.ts >= COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(6)), '-infinity'::timestamp with time zone))
  GROUP BY ohlcv_1m.symbol, (public.time_bucket('00:05:00'::interval, ohlcv_1m.ts));


--
-- Name: orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    client_order_id text NOT NULL,
    symbol text NOT NULL,
    market text NOT NULL,
    side text NOT NULL,
    type text NOT NULL,
    qty integer NOT NULL,
    limit_price bigint,
    hold_price bigint,
    held_cash_remaining bigint DEFAULT 0 NOT NULL,
    request_fingerprint text NOT NULL,
    filled_qty integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    origin text DEFAULT 'user'::text NOT NULL,
    placed_at timestamp with time zone NOT NULL,
    eligible_from timestamp with time zone NOT NULL,
    trading_date date NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    margin_price bigint,
    requested_symbol text,
    CONSTRAINT orders_check CHECK (((filled_qty >= 0) AND (filled_qty <= qty))),
    CONSTRAINT orders_check1 CHECK (((type = 'LO'::text) = (limit_price IS NOT NULL))),
    CONSTRAINT orders_check3 CHECK (((status <> 'filled'::text) OR (filled_qty = qty))),
    CONSTRAINT orders_client_order_id_check CHECK ((client_order_id ~ '^[A-Za-z0-9_-]{1,64}$'::text)),
    CONSTRAINT orders_derivatives_no_hold_check CHECK (((market <> 'DERIVATIVES'::text) OR ((hold_price IS NULL) AND (held_cash_remaining = 0)))),
    CONSTRAINT orders_held_cash_remaining_check CHECK ((held_cash_remaining >= 0)),
    CONSTRAINT orders_hold_price_check CHECK ((hold_price > 0)),
    CONSTRAINT orders_hold_price_side_check CHECK (((market = 'DERIVATIVES'::text) OR ((side = 'buy'::text) = (hold_price IS NOT NULL)))),
    CONSTRAINT orders_limit_price_check CHECK ((limit_price > 0)),
    CONSTRAINT orders_margin_price_check CHECK ((margin_price > 0)),
    CONSTRAINT orders_margin_price_market_check CHECK (((market = 'DERIVATIVES'::text) = (margin_price IS NOT NULL))),
    CONSTRAINT orders_market_check CHECK ((market = ANY (ARRAY['HOSE'::text, 'HNX'::text, 'UPCOM'::text, 'DERIVATIVES'::text]))),
    CONSTRAINT orders_origin_check CHECK ((origin = ANY (ARRAY['user'::text, 'liquidation'::text]))),
    CONSTRAINT orders_qty_check CHECK ((qty > 0)),
    CONSTRAINT orders_request_fingerprint_check CHECK (((length(request_fingerprint) >= 1) AND (length(request_fingerprint) <= 128))),
    CONSTRAINT orders_requested_symbol_check CHECK (((requested_symbol IS NULL) OR ((market = 'DERIVATIVES'::text) AND (requested_symbol = ANY (ARRAY['VN30F1M'::text, 'VN30F2M'::text]))))),
    CONSTRAINT orders_side_check CHECK ((side = ANY (ARRAY['buy'::text, 'sell'::text]))),
    CONSTRAINT orders_status_check CHECK ((status = ANY (ARRAY['open'::text, 'partially_filled'::text, 'filled'::text, 'cancelled'::text, 'expired'::text]))),
    CONSTRAINT orders_type_check CHECK ((type = ANY (ARRAY['LO'::text, 'MKT'::text, 'ATO'::text, 'ATC'::text])))
);


--
-- Name: paper_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.paper_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    kind text NOT NULL,
    purpose text DEFAULT 'personal'::text NOT NULL,
    period_no integer DEFAULT 1 NOT NULL,
    initial_cash bigint NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    CONSTRAINT paper_accounts_check CHECK (((kind = 'system'::text) = (user_id IS NULL))),
    CONSTRAINT paper_accounts_closed_at_check CHECK (((status = 'closed'::text) = (closed_at IS NOT NULL))),
    CONSTRAINT paper_accounts_initial_cash_check CHECK ((initial_cash >= 0)),
    CONSTRAINT paper_accounts_kind_check CHECK ((kind = ANY (ARRAY['system'::text, 'base'::text, 'derivatives'::text]))),
    CONSTRAINT paper_accounts_period_no_check CHECK ((period_no > 0)),
    CONSTRAINT paper_accounts_purpose_check CHECK ((purpose = ANY (ARRAY['system'::text, 'personal'::text, 'competition'::text]))),
    CONSTRAINT paper_accounts_status_check CHECK ((status = ANY (ARRAY['active'::text, 'frozen'::text, 'closed'::text])))
);


--
-- Name: positions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.positions (
    account_id uuid NOT NULL,
    symbol text NOT NULL,
    qty_available bigint DEFAULT 0 NOT NULL,
    qty_held bigint DEFAULT 0 NOT NULL,
    qty_pending bigint DEFAULT 0 NOT NULL,
    avg_cost bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT positions_avg_cost_check CHECK ((avg_cost >= 0)),
    CONSTRAINT positions_qty_available_check CHECK ((qty_available >= 0)),
    CONSTRAINT positions_qty_held_check CHECK ((qty_held >= 0)),
    CONSTRAINT positions_qty_pending_check CHECK ((qty_pending >= 0))
);


--
-- Name: reference_prices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reference_prices (
    symbol text NOT NULL,
    trading_date date NOT NULL,
    ref bigint NOT NULL,
    ceil bigint NOT NULL,
    floor bigint NOT NULL,
    source text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT reference_prices_check CHECK (((floor <= ref) AND (ref <= ceil))),
    CONSTRAINT reference_prices_ref_check CHECK ((ref > 0))
);


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version character varying NOT NULL
);


--
-- Name: sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    user_agent text,
    ip text
);


--
-- Name: trading_calendar; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trading_calendar (
    date date NOT NULL,
    is_trading_day boolean NOT NULL,
    source text NOT NULL
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    nickname text NOT NULL,
    nickname_changed_at timestamp with time zone,
    role text DEFAULT 'user'::text NOT NULL,
    email_verified_at timestamp with time zone,
    terms_accepted_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT users_role_check CHECK ((role = ANY (ARRAY['user'::text, 'admin'::text])))
);


--
-- Name: watchlist_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.watchlist_items (
    watchlist_id uuid NOT NULL,
    symbol text NOT NULL,
    "position" integer NOT NULL
);


--
-- Name: watchlists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.watchlists (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT watchlists_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 50)))
);


--
-- Name: job_runs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_runs ALTER COLUMN id SET DEFAULT nextval('public.job_runs_id_seq'::regclass);


--
-- Name: adjustment_events adjustment_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.adjustment_events
    ADD CONSTRAINT adjustment_events_pkey PRIMARY KEY (symbol, detected_on);


--
-- Name: auth_tokens auth_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_tokens
    ADD CONSTRAINT auth_tokens_pkey PRIMARY KEY (token_hash);


--
-- Name: cash_balances cash_balances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_balances
    ADD CONSTRAINT cash_balances_pkey PRIMARY KEY (account_id);


--
-- Name: corporate_action_observations corporate_action_observations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.corporate_action_observations
    ADD CONSTRAINT corporate_action_observations_pkey PRIMARY KEY (id);


--
-- Name: corporate_action_observations corporate_action_observations_source_symbol_kind_class_ex_d_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.corporate_action_observations
    ADD CONSTRAINT corporate_action_observations_source_symbol_kind_class_ex_d_key UNIQUE (source, symbol, kind_class, ex_date);


--
-- Name: corporate_actions corporate_actions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.corporate_actions
    ADD CONSTRAINT corporate_actions_pkey PRIMARY KEY (id);


--
-- Name: corporate_actions corporate_actions_symbol_kind_class_ex_date_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.corporate_actions
    ADD CONSTRAINT corporate_actions_symbol_kind_class_ex_date_key UNIQUE (symbol, kind_class, ex_date);


--
-- Name: cw_details cw_details_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cw_details
    ADD CONSTRAINT cw_details_pkey PRIMARY KEY (symbol);


--
-- Name: fills fills_order_id_bar_ts_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fills
    ADD CONSTRAINT fills_order_id_bar_ts_key UNIQUE (order_id, bar_ts);


--
-- Name: fills fills_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fills
    ADD CONSTRAINT fills_pkey PRIMARY KEY (id);


--
-- Name: future_details future_details_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.future_details
    ADD CONSTRAINT future_details_pkey PRIMARY KEY (symbol);


--
-- Name: futures_balances futures_balances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.futures_balances
    ADD CONSTRAINT futures_balances_pkey PRIMARY KEY (account_id);


--
-- Name: futures_positions futures_positions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.futures_positions
    ADD CONSTRAINT futures_positions_pkey PRIMARY KEY (account_id, symbol);


--
-- Name: indicators_daily indicators_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.indicators_daily
    ADD CONSTRAINT indicators_daily_pkey PRIMARY KEY (symbol, date);


--
-- Name: instrument_groups instrument_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instrument_groups
    ADD CONSTRAINT instrument_groups_pkey PRIMARY KEY (code, symbol);


--
-- Name: instrument_settlements instrument_settlements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instrument_settlements
    ADD CONSTRAINT instrument_settlements_pkey PRIMARY KEY (symbol);


--
-- Name: instruments instruments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instruments
    ADD CONSTRAINT instruments_pkey PRIMARY KEY (symbol);


--
-- Name: job_runs job_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_runs
    ADD CONSTRAINT job_runs_pkey PRIMARY KEY (id);


--
-- Name: ledger_journals ledger_journals_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_journals
    ADD CONSTRAINT ledger_journals_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: ledger_journals ledger_journals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_journals
    ADD CONSTRAINT ledger_journals_pkey PRIMARY KEY (id);


--
-- Name: ledger_postings ledger_postings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_postings
    ADD CONSTRAINT ledger_postings_pkey PRIMARY KEY (id);


--
-- Name: market_rule_sets market_rule_sets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_rule_sets
    ADD CONSTRAINT market_rule_sets_pkey PRIMARY KEY (id);


--
-- Name: market_rule_sets market_rule_sets_scope_effective_from_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_rule_sets
    ADD CONSTRAINT market_rule_sets_scope_effective_from_key UNIQUE (scope, effective_from);


--
-- Name: ohlcv_1d ohlcv_1d_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ohlcv_1d
    ADD CONSTRAINT ohlcv_1d_pkey PRIMARY KEY (symbol, date);


--
-- Name: ohlcv_1d_raw ohlcv_1d_raw_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ohlcv_1d_raw
    ADD CONSTRAINT ohlcv_1d_raw_pkey PRIMARY KEY (symbol, date);


--
-- Name: ohlcv_1m ohlcv_1m_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ohlcv_1m
    ADD CONSTRAINT ohlcv_1m_pkey PRIMARY KEY (symbol, ts);


--
-- Name: orders orders_account_id_client_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_account_id_client_order_id_key UNIQUE (account_id, client_order_id);


--
-- Name: orders orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);


--
-- Name: paper_accounts paper_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.paper_accounts
    ADD CONSTRAINT paper_accounts_pkey PRIMARY KEY (id);


--
-- Name: positions positions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_pkey PRIMARY KEY (account_id, symbol);


--
-- Name: reference_prices reference_prices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reference_prices
    ADD CONSTRAINT reference_prices_pkey PRIMARY KEY (symbol, trading_date);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);


--
-- Name: sessions sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_token_hash_key UNIQUE (token_hash);


--
-- Name: trading_calendar trading_calendar_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trading_calendar
    ADD CONSTRAINT trading_calendar_pkey PRIMARY KEY (date);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: watchlist_items watchlist_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watchlist_items
    ADD CONSTRAINT watchlist_items_pkey PRIMARY KEY (watchlist_id, symbol);


--
-- Name: watchlists watchlists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watchlists
    ADD CONSTRAINT watchlists_pkey PRIMARY KEY (id);


--
-- Name: _materialized_hypertable_6_symbol_ts_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_6_symbol_ts_idx ON _timescaledb_internal._materialized_hypertable_6 USING btree (symbol, ts DESC);


--
-- Name: _materialized_hypertable_6_ts_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_6_ts_idx ON _timescaledb_internal._materialized_hypertable_6 USING btree (ts DESC);


--
-- Name: _materialized_hypertable_7_symbol_ts_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_7_symbol_ts_idx ON _timescaledb_internal._materialized_hypertable_7 USING btree (symbol, ts DESC);


--
-- Name: _materialized_hypertable_7_ts_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_7_ts_idx ON _timescaledb_internal._materialized_hypertable_7 USING btree (ts DESC);


--
-- Name: _materialized_hypertable_8_symbol_ts_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_8_symbol_ts_idx ON _timescaledb_internal._materialized_hypertable_8 USING btree (symbol, ts DESC);


--
-- Name: _materialized_hypertable_8_ts_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_8_ts_idx ON _timescaledb_internal._materialized_hypertable_8 USING btree (ts DESC);


--
-- Name: auth_tokens_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX auth_tokens_user_id_idx ON public.auth_tokens USING btree (user_id);


--
-- Name: corporate_actions_unapplied; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX corporate_actions_unapplied ON public.corporate_actions USING btree (ex_date) WHERE (applied_at IS NULL);


--
-- Name: indicators_daily_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX indicators_daily_date_idx ON public.indicators_daily USING btree (date DESC);


--
-- Name: instrument_groups_symbol_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX instrument_groups_symbol_idx ON public.instrument_groups USING btree (symbol);


--
-- Name: job_runs_job_started_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX job_runs_job_started_idx ON public.job_runs USING btree (job, started_at DESC);


--
-- Name: ledger_journals_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ledger_journals_account ON public.ledger_journals USING btree (account_id);


--
-- Name: ledger_journals_ref; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ledger_journals_ref ON public.ledger_journals USING btree (ref_type, ref_id);


--
-- Name: ledger_postings_account_unit; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ledger_postings_account_unit ON public.ledger_postings USING btree (account_id, unit);


--
-- Name: ledger_postings_journal; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ledger_postings_journal ON public.ledger_postings USING btree (journal_id);


--
-- Name: ledger_postings_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ledger_postings_pending ON public.ledger_postings USING btree (account_id, unit, available_on) WHERE (bucket = 'sec.pending'::text);


--
-- Name: ledger_postings_sec_unit; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ledger_postings_sec_unit ON public.ledger_postings USING btree (unit, account_id) WHERE (bucket = ANY (ARRAY['sec.available'::text, 'sec.held'::text, 'sec.pending'::text]));


--
-- Name: ohlcv_1d_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ohlcv_1d_date_idx ON public.ohlcv_1d USING btree (date DESC);


--
-- Name: ohlcv_1m_ts_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ohlcv_1m_ts_idx ON public.ohlcv_1m USING btree (ts DESC);


--
-- Name: orders_account_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_account_date ON public.orders USING btree (account_id, trading_date DESC, placed_at DESC);


--
-- Name: orders_open_by_market; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_open_by_market ON public.orders USING btree (market, trading_date) WHERE (status = ANY (ARRAY['open'::text, 'partially_filled'::text]));


--
-- Name: orders_open_by_symbol; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_open_by_symbol ON public.orders USING btree (symbol, trading_date) WHERE (status = ANY (ARRAY['open'::text, 'partially_filled'::text]));


--
-- Name: paper_accounts_one_active_personal; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX paper_accounts_one_active_personal ON public.paper_accounts USING btree (user_id, kind) WHERE ((status = 'active'::text) AND (purpose = 'personal'::text));


--
-- Name: reference_prices_trading_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reference_prices_trading_date_idx ON public.reference_prices USING btree (trading_date);


--
-- Name: sessions_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_user_id_idx ON public.sessions USING btree (user_id);


--
-- Name: users_deleted_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX users_deleted_at_idx ON public.users USING btree (deleted_at) WHERE (deleted_at IS NOT NULL);


--
-- Name: users_email_lower_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_email_lower_key ON public.users USING btree (lower(email)) WHERE (deleted_at IS NULL);


--
-- Name: watchlists_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX watchlists_user_id_idx ON public.watchlists USING btree (user_id);


--
-- Name: _compressed_hypertable_2 ts_insert_blocker; Type: TRIGGER; Schema: _timescaledb_internal; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON _timescaledb_internal._compressed_hypertable_2 FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: _compressed_hypertable_5 ts_insert_blocker; Type: TRIGGER; Schema: _timescaledb_internal; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON _timescaledb_internal._compressed_hypertable_5 FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: _materialized_hypertable_6 ts_insert_blocker; Type: TRIGGER; Schema: _timescaledb_internal; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON _timescaledb_internal._materialized_hypertable_6 FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: _materialized_hypertable_7 ts_insert_blocker; Type: TRIGGER; Schema: _timescaledb_internal; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON _timescaledb_internal._materialized_hypertable_7 FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: _materialized_hypertable_8 ts_insert_blocker; Type: TRIGGER; Schema: _timescaledb_internal; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON _timescaledb_internal._materialized_hypertable_8 FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: ledger_journals ledger_journals_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ledger_journals_append_only BEFORE DELETE OR UPDATE ON public.ledger_journals FOR EACH ROW EXECUTE FUNCTION public.ledger_forbid_rewrite();


--
-- Name: ledger_journals ledger_journals_not_empty; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ledger_journals_not_empty AFTER INSERT ON public.ledger_journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ledger_assert_journal_has_postings();


--
-- Name: ledger_postings ledger_postings_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ledger_postings_append_only BEFORE DELETE OR UPDATE ON public.ledger_postings FOR EACH ROW EXECUTE FUNCTION public.ledger_forbid_rewrite();


CREATE TRIGGER ledger_postings_account_kind_guard BEFORE INSERT ON public.ledger_postings FOR EACH ROW EXECUTE FUNCTION public.ledger_assert_posting_account_kind();


--
-- Name: ledger_postings ledger_postings_balanced; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ledger_postings_balanced AFTER INSERT ON public.ledger_postings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ledger_assert_journal_balanced();


--
-- Name: ohlcv_1m ts_cagg_invalidation_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ts_cagg_invalidation_trigger AFTER INSERT OR DELETE OR UPDATE ON public.ohlcv_1m FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.continuous_agg_invalidation_trigger('4');


--
-- Name: indicators_daily ts_insert_blocker; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON public.indicators_daily FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: ohlcv_1d ts_insert_blocker; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON public.ohlcv_1d FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: ohlcv_1m ts_insert_blocker; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON public.ohlcv_1m FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: adjustment_events adjustment_events_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.adjustment_events
    ADD CONSTRAINT adjustment_events_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: auth_tokens auth_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_tokens
    ADD CONSTRAINT auth_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: cash_balances cash_balances_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_balances
    ADD CONSTRAINT cash_balances_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.paper_accounts(id) ON DELETE CASCADE;


--
-- Name: corporate_action_observations corporate_action_observations_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.corporate_action_observations
    ADD CONSTRAINT corporate_action_observations_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: corporate_actions corporate_actions_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.corporate_actions
    ADD CONSTRAINT corporate_actions_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: cw_details cw_details_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cw_details
    ADD CONSTRAINT cw_details_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: cw_details cw_details_underlying_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cw_details
    ADD CONSTRAINT cw_details_underlying_fkey FOREIGN KEY (underlying) REFERENCES public.instruments(symbol);


--
-- Name: fills fills_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fills
    ADD CONSTRAINT fills_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;


--
-- Name: future_details future_details_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.future_details
    ADD CONSTRAINT future_details_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: future_details future_details_underlying_index_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.future_details
    ADD CONSTRAINT future_details_underlying_index_fkey FOREIGN KEY (underlying_index) REFERENCES public.instruments(symbol);


--
-- Name: futures_balances futures_balances_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.futures_balances
    ADD CONSTRAINT futures_balances_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.paper_accounts(id) ON DELETE CASCADE;


--
-- Name: futures_positions futures_positions_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.futures_positions
    ADD CONSTRAINT futures_positions_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.paper_accounts(id) ON DELETE CASCADE;


--
-- Name: futures_positions futures_positions_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.futures_positions
    ADD CONSTRAINT futures_positions_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: indicators_daily indicators_daily_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.indicators_daily
    ADD CONSTRAINT indicators_daily_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: instrument_groups instrument_groups_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instrument_groups
    ADD CONSTRAINT instrument_groups_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: instrument_settlements instrument_settlements_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instrument_settlements
    ADD CONSTRAINT instrument_settlements_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: ledger_journals ledger_journals_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_journals
    ADD CONSTRAINT ledger_journals_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.paper_accounts(id) ON DELETE CASCADE;


--
-- Name: ledger_postings ledger_postings_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_postings
    ADD CONSTRAINT ledger_postings_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.paper_accounts(id) ON DELETE CASCADE;


--
-- Name: ledger_postings ledger_postings_journal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_postings
    ADD CONSTRAINT ledger_postings_journal_id_fkey FOREIGN KEY (journal_id) REFERENCES public.ledger_journals(id) ON DELETE CASCADE;


--
-- Name: market_rule_sets market_rule_sets_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_rule_sets
    ADD CONSTRAINT market_rule_sets_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ohlcv_1d_raw ohlcv_1d_raw_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ohlcv_1d_raw
    ADD CONSTRAINT ohlcv_1d_raw_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: ohlcv_1d ohlcv_1d_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ohlcv_1d
    ADD CONSTRAINT ohlcv_1d_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: ohlcv_1m ohlcv_1m_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ohlcv_1m
    ADD CONSTRAINT ohlcv_1m_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: orders orders_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.paper_accounts(id) ON DELETE CASCADE;


--
-- Name: orders orders_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: paper_accounts paper_accounts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.paper_accounts
    ADD CONSTRAINT paper_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: positions positions_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.paper_accounts(id) ON DELETE CASCADE;


--
-- Name: positions positions_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: reference_prices reference_prices_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reference_prices
    ADD CONSTRAINT reference_prices_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: sessions sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: watchlist_items watchlist_items_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watchlist_items
    ADD CONSTRAINT watchlist_items_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


--
-- Name: watchlist_items watchlist_items_watchlist_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watchlist_items
    ADD CONSTRAINT watchlist_items_watchlist_id_fkey FOREIGN KEY (watchlist_id) REFERENCES public.watchlists(id) ON DELETE CASCADE;


--
-- Name: watchlists watchlists_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watchlists
    ADD CONSTRAINT watchlists_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--


--
-- Dbmate schema migrations
--

INSERT INTO public.schema_migrations (version) VALUES
    ('20261120000001'),
    ('20261120000002'),
    ('20261207000001'),
    ('20261207000002'),
    ('20261221000001'),
    ('20261221000002'),
    ('20261221000003'),
    ('20261222000001'),
    ('20261222000002'),
    ('20261222000003'),
    ('20261223000001'),
    ('20270118000001'),
    ('20270118000002'),
    ('20270118000003'),
    ('20270118000004'),
    ('20270118000005'),
    ('20270118000006'),
    ('20270118000007'),
    ('20270118000008'),
    ('20270201000001'),
    ('20270201000002'),
    ('20270201000003'),
    ('20270201000004'),
    ('20270201000005'),
    ('20270201000006');
