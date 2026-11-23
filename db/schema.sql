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


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: _compressed_hypertable_2; Type: TABLE; Schema: _timescaledb_internal; Owner: -
--

CREATE TABLE _timescaledb_internal._compressed_hypertable_2 (
);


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
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version character varying NOT NULL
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
-- Name: job_runs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_runs ALTER COLUMN id SET DEFAULT nextval('public.job_runs_id_seq'::regclass);


--
-- Name: adjustment_events adjustment_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.adjustment_events
    ADD CONSTRAINT adjustment_events_pkey PRIMARY KEY (symbol, detected_on);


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
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: trading_calendar trading_calendar_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trading_calendar
    ADD CONSTRAINT trading_calendar_pkey PRIMARY KEY (date);


--
-- Name: indicators_daily_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX indicators_daily_date_idx ON public.indicators_daily USING btree (date DESC);


--
-- Name: job_runs_job_started_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX job_runs_job_started_idx ON public.job_runs USING btree (job, started_at DESC);


--
-- Name: ohlcv_1d_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ohlcv_1d_date_idx ON public.ohlcv_1d USING btree (date DESC);


--
-- Name: _compressed_hypertable_2 ts_insert_blocker; Type: TRIGGER; Schema: _timescaledb_internal; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON _timescaledb_internal._compressed_hypertable_2 FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: indicators_daily ts_insert_blocker; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON public.indicators_daily FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: ohlcv_1d ts_insert_blocker; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ts_insert_blocker BEFORE INSERT ON public.ohlcv_1d FOR EACH ROW EXECUTE FUNCTION _timescaledb_functions.insert_blocker();


--
-- Name: adjustment_events adjustment_events_symbol_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.adjustment_events
    ADD CONSTRAINT adjustment_events_symbol_fkey FOREIGN KEY (symbol) REFERENCES public.instruments(symbol);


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
-- PostgreSQL database dump complete
--


--
-- Dbmate schema migrations
--

INSERT INTO public.schema_migrations (version) VALUES
    ('20261120000001'),
    ('20261120000002'),
    ('20261207000001'),
    ('20261207000002');
