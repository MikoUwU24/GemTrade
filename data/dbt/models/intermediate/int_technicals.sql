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
        o.close,
        o.volume,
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
        round(rb.close::numeric / power(10::numeric, ei.price_scale), ei.price_scale) as price,
        rb.volume
    from ranked_bars rb
    inner join eligible_instruments ei
        on ei.symbol = rb.symbol
    where rb.bar_rank = 1
),

indicators_with_lag as (
    select
        ind.symbol,
        ind.date,
        ind.sma50,
        ind.sma200,
        ind.rsi14,
        ind.macd,
        ind.macd_signal,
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
        sma50,
        sma200,
        rsi14,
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
    case when li.date = lb.price_date then li.sma200 end as sma200,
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
    end as vol_ratio_20d
from eligible_instruments ei
cross join as_of_date a
left join latest_bars lb
    on lb.symbol = ei.symbol
left join latest_indicators li
    on li.symbol = ei.symbol
left join golden_cross_window gc
    on gc.symbol = ei.symbol
