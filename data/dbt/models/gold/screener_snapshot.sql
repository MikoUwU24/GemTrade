with dividends_ttm as (
    select
        t.symbol,
        sum(ca.cash_per_share)::numeric as dividend_ttm_per_share
    from {{ ref('int_technicals') }} t
    inner join {{ source('public', 'corporate_actions') }} ca
        on ca.symbol = t.symbol
       and ca.kind = 'cash_dividend'
       and ca.status <> 'conflict'
       and t.price_date is not null
       and ca.ex_date > (t.price_date - 365)
       and ca.ex_date <= t.price_date
    where t.kind = 'stock'
    group by t.symbol
),

-- corporate_actions starts at the first DNSE sync, not at listing. Until it spans a full
-- year before price_date, a stock with no dividend row is unknown rather than zero (BR-82).
dividend_coverage as (
    select min(ca.ex_date) as coverage_start
    from {{ source('public', 'corporate_actions') }} ca
    inner join {{ vn_instruments() }} i
        on i.symbol = ca.symbol
    where ca.kind = 'cash_dividend'
),

base as (
    select
        t.as_of,
        t.symbol,
        t.exchange,
        t.kind,
        f.company_type,
        f.industry,
        t.price_date,
        t.price,
        t.volume,
        f.issue_shares,
        case
            when t.price is not null
             and f.issue_shares is not null
             and f.issue_shares > 0
                then t.price * f.issue_shares::numeric
        end as market_cap,
        f.latest_fiscal_year,
        f.latest_fiscal_quarter,
        f.net_income_ttm,
        f.revenue_ttm,
        f.gross_profit_ttm,
        case
            when f.net_income_ttm is not null
             and f.issue_shares is not null
             and f.issue_shares > 0
                then f.net_income_ttm / f.issue_shares::numeric
        end as eps_ttm,
        f.equity,
        f.total_assets,
        f.revenue_growth_yoy,
        f.profit_growth_yoy,
        t.rsi14,
        t.sma20,
        t.sma50,
        t.sma200,
        t.bb_upper,
        t.bb_lower,
        t.above_sma200,
        t.golden_cross_5d,
        t.macd_cross_up,
        t.vol_ratio_20d,
        t.close_5d_ago,
        t.close_21d_ago,
        t.close_63d_ago,
        t.high_52w,
        t.low_52w,
        t.avg_traded_value_20d,
        t.macd_cross_up_age,
        t.macd_cross_down_age,
        case
            when t.kind = 'stock'
             and t.price_date is not null
             and dc.coverage_start <= t.price_date - 365
                then coalesce(d.dividend_ttm_per_share, 0::numeric)
        end as dividend_ttm_per_share
    from {{ ref('int_technicals') }} t
    left join {{ ref('int_fundamentals_ttm') }} f
        on f.symbol = t.symbol
       and t.kind = 'stock'
    left join dividends_ttm d
        on d.symbol = t.symbol
       and t.kind = 'stock'
    cross join dividend_coverage dc
)

select
    as_of::date as as_of,
    symbol::text as symbol,
    exchange::text as exchange,
    kind::text as kind,
    company_type::text as company_type,
    industry::text as industry,
    price_date::date as price_date,
    price::numeric as price,
    volume::bigint as volume,
    issue_shares::bigint as issue_shares,
    market_cap::numeric as market_cap,
    latest_fiscal_year::smallint as latest_fiscal_year,
    latest_fiscal_quarter::smallint as latest_fiscal_quarter,
    net_income_ttm::numeric as net_income_ttm,
    revenue_ttm::numeric as revenue_ttm,
    eps_ttm::numeric as eps_ttm,
    equity::numeric as equity,
    total_assets::numeric as total_assets,
    case
        when price is not null and eps_ttm is not null and eps_ttm > 0
            then price / eps_ttm
    end::numeric as pe,
    case
        when market_cap is not null and equity is not null and equity > 0
            then market_cap / equity
    end::numeric as pb,
    case
        when net_income_ttm is not null and equity is not null and equity > 0
            then net_income_ttm / equity
    end::numeric as roe,
    case
        when net_income_ttm is not null and total_assets is not null and total_assets > 0
            then net_income_ttm / total_assets
    end::numeric as roa,
    case
        when net_income_ttm is not null and revenue_ttm is not null and revenue_ttm > 0
            then net_income_ttm / revenue_ttm
    end::numeric as net_margin,
    case
        when company_type = 'normal'
         and gross_profit_ttm is not null
         and revenue_ttm is not null
         and revenue_ttm > 0
            then gross_profit_ttm / revenue_ttm
    end::numeric as gross_margin,
    revenue_growth_yoy::numeric as revenue_growth_yoy,
    profit_growth_yoy::numeric as profit_growth_yoy,
    rsi14::double precision as rsi14,
    sma20::double precision as sma20,
    sma50::double precision as sma50,
    sma200::double precision as sma200,
    bb_upper::double precision as bb_upper,
    bb_lower::double precision as bb_lower,
    above_sma200::boolean as above_sma200,
    golden_cross_5d::boolean as golden_cross_5d,
    macd_cross_up::boolean as macd_cross_up,
    vol_ratio_20d::double precision as vol_ratio_20d,
    close_5d_ago::numeric as close_5d_ago,
    close_21d_ago::numeric as close_21d_ago,
    close_63d_ago::numeric as close_63d_ago,
    high_52w::numeric as high_52w,
    low_52w::numeric as low_52w,
    avg_traded_value_20d::numeric as avg_traded_value_20d,
    macd_cross_up_age::smallint as macd_cross_up_age,
    macd_cross_down_age::smallint as macd_cross_down_age,
    dividend_ttm_per_share::numeric as dividend_ttm_per_share,
    now()::timestamptz as built_at
from base
