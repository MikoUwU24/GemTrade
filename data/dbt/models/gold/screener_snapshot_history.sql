{{
    config(
        materialized='incremental',
        unique_key=['as_of', 'symbol'],
        incremental_strategy='delete+insert'
    )
}}

select
    as_of,
    symbol,
    exchange,
    kind,
    company_type,
    industry,
    price_date,
    price,
    volume,
    issue_shares,
    market_cap,
    latest_fiscal_year,
    latest_fiscal_quarter,
    net_income_ttm,
    revenue_ttm,
    eps_ttm,
    equity,
    total_assets,
    pe,
    pb,
    roe,
    roa,
    net_margin,
    gross_margin,
    revenue_growth_yoy,
    profit_growth_yoy,
    rsi14,
    sma200,
    above_sma200,
    golden_cross_5d,
    macd_cross_up,
    vol_ratio_20d,
    built_at
from {{ ref('screener_snapshot') }}
where as_of is not null
