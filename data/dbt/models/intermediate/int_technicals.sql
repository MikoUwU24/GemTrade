with eligible_instruments as (
    select
        symbol,
        exchange,
        kind,
        price_scale
    from {{ source('public', 'instruments') }}
    where kind in ('stock', 'etf')
      and status in ('listed', 'suspended')
),

as_of_date as (
    select max(o.date) as as_of
    from {{ source('public', 'ohlcv_1d') }} o
    inner join eligible_instruments ei
        on ei.symbol = o.symbol
),

ranked_bars as (
    select
        o.symbol,
        o.date as price_date,
        o.high,
        o.low,
        o.close,
        o.volume,
        ei.price_scale,
        row_number() over (
            partition by o.symbol
            order by o.date desc
        ) as bar_rank
    from {{ source('public', 'ohlcv_1d') }} o
    inner join eligible_instruments ei
        on ei.symbol = o.symbol
    cross join as_of_date a
    where a.as_of is not null
      and o.date <= a.as_of
),

latest_bars as (
    select
        rb.symbol,
        rb.price_date,
        round(rb.close::numeric / power(10::numeric, rb.price_scale), rb.price_scale) as price,
        rb.volume
    from ranked_bars rb
    where rb.bar_rank = 1
),

bar_metrics as (
    select
        symbol,
        max(
            round(close::numeric / power(10::numeric, price_scale), price_scale)
        ) filter (where bar_rank = 6) as close_5d_ago,
        max(
            round(close::numeric / power(10::numeric, price_scale), price_scale)
        ) filter (where bar_rank = 22) as close_21d_ago,
        max(
            round(close::numeric / power(10::numeric, price_scale), price_scale)
        ) filter (where bar_rank = 64) as close_63d_ago,
        max(
            round(high::numeric / power(10::numeric, price_scale), price_scale)
        ) filter (where bar_rank <= 252) as high_52w,
        min(
            round(low::numeric / power(10::numeric, price_scale), price_scale)
        ) filter (where bar_rank <= 252) as low_52w,
        case
            when count(*) filter (where bar_rank <= 20) = 20
                then avg(
                    round(close::numeric / power(10::numeric, price_scale), price_scale)
                    * volume::numeric
                ) filter (where bar_rank <= 20)
        end as avg_traded_value_20d
    from ranked_bars
    where bar_rank <= 252
    group by symbol
),

indicators_with_lag as (
    select
        ind.symbol,
        ind.date,
        ind.sma20,
        ind.sma50,
        ind.sma200,
        ind.rsi14,
        ind.macd,
        ind.macd_signal,
        ind.bb_upper,
        ind.bb_lower,
        ind.volume_ma20,
        lag(ind.sma50) over (
            partition by ind.symbol
            order by ind.date asc
        ) as prev_sma50,
        lag(ind.sma200) over (
            partition by ind.symbol
            order by ind.date asc
        ) as prev_sma200,
        lag(ind.macd) over (
            partition by ind.symbol
            order by ind.date asc
        ) as prev_macd,
        lag(ind.macd_signal) over (
            partition by ind.symbol
            order by ind.date asc
        ) as prev_macd_signal,
        row_number() over (
            partition by ind.symbol
            order by ind.date desc
        ) as session_rank
    from {{ source('public', 'indicators_daily') }} ind
    inner join latest_bars lb
        on lb.symbol = ind.symbol
    where ind.date <= lb.price_date
),

latest_indicators as (
    select
        symbol,
        date,
        sma20,
        sma50,
        sma200,
        rsi14,
        bb_upper,
        bb_lower,
        volume_ma20,
        case
            when macd is not null
             and macd_signal is not null
             and prev_macd is not null
             and prev_macd_signal is not null
                then (macd > macd_signal and prev_macd <= prev_macd_signal)
        end as macd_cross_up
    from indicators_with_lag
    where session_rank = 1
),

golden_cross_window as (
    select
        symbol,
        bool_or(
            case
                when sma50 is not null
                 and sma200 is not null
                 and prev_sma50 is not null
                 and prev_sma200 is not null
                    then (sma50 > sma200 and prev_sma50 <= prev_sma200)
            end
        ) as golden_cross_5d_raw
    from indicators_with_lag
    where session_rank <= 5
    group by symbol
),

macd_cross_window as (
    select
        symbol,
        min(
            case
                when macd is not null
                 and macd_signal is not null
                 and prev_macd is not null
                 and prev_macd_signal is not null
                 and macd > macd_signal
                 and prev_macd <= prev_macd_signal
                    then session_rank - 1
            end
        ) as macd_cross_up_age,
        min(
            case
                when macd is not null
                 and macd_signal is not null
                 and prev_macd is not null
                 and prev_macd_signal is not null
                 and macd < macd_signal
                 and prev_macd >= prev_macd_signal
                    then session_rank - 1
            end
        ) as macd_cross_down_age
    from indicators_with_lag
    -- age = session_rank - 1, so rank 21 keeps a cross exactly 20 sessions ago (ages 0..20).
    where session_rank <= 21
    group by symbol
)

select
    a.as_of,
    ei.symbol,
    ei.exchange,
    ei.kind,
    lb.price_date,
    lb.price,
    lb.volume,
    case when li.date = lb.price_date then li.rsi14 end as rsi14,
    case when li.date = lb.price_date then li.sma20 end as sma20,
    case when li.date = lb.price_date then li.sma50 end as sma50,
    case when li.date = lb.price_date then li.sma200 end as sma200,
    case when li.date = lb.price_date then li.bb_upper end as bb_upper,
    case when li.date = lb.price_date then li.bb_lower end as bb_lower,
    case
        when li.date = lb.price_date
         and lb.price is not null
         and li.sma200 is not null
            then lb.price::double precision > li.sma200
    end as above_sma200,
    case
        when li.date = lb.price_date
         and li.sma50 is not null
         and li.sma200 is not null
            then gc.golden_cross_5d_raw
    end as golden_cross_5d,
    case when li.date = lb.price_date then li.macd_cross_up end as macd_cross_up,
    case
        when li.date = lb.price_date
         and lb.volume is not null
         and li.volume_ma20 is not null
         and li.volume_ma20 > 0
            then lb.volume::double precision / li.volume_ma20
    end as vol_ratio_20d,
    bm.close_5d_ago,
    bm.close_21d_ago,
    bm.close_63d_ago,
    bm.high_52w,
    bm.low_52w,
    bm.avg_traded_value_20d,
    case when li.date = lb.price_date then mc.macd_cross_up_age end as macd_cross_up_age,
    case when li.date = lb.price_date then mc.macd_cross_down_age end as macd_cross_down_age
from eligible_instruments ei
cross join as_of_date a
left join latest_bars lb
    on lb.symbol = ei.symbol
left join bar_metrics bm
    on bm.symbol = ei.symbol
left join latest_indicators li
    on li.symbol = ei.symbol
left join golden_cross_window gc
    on gc.symbol = ei.symbol
left join macd_cross_window mc
    on mc.symbol = ei.symbol
