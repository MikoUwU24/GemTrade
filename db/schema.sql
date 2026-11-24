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
-- Name: continuous_futures; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.continuous_futures AS
 SELECT alias,
    symbol
   FROM public.continuous_futures_on(((now() AT TIME ZONE 'Asia/Ho_Chi_Minh'::text))::date) continuous_futures_on(alias, symbol);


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
-- Name: cw_details cw_details_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cw_details
    ADD CONSTRAINT cw_details_pkey PRIMARY KEY (symbol);


--
-- Name: future_details future_details_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.future_details
    ADD CONSTRAINT future_details_pkey PRIMARY KEY (symbol);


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
-- Name: ohlcv_1d_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ohlcv_1d_date_idx ON public.ohlcv_1d USING btree (date DESC);


--
-- Name: ohlcv_1m_ts_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ohlcv_1m_ts_idx ON public.ohlcv_1m USING btree (ts DESC);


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
    ('20261223000001');
