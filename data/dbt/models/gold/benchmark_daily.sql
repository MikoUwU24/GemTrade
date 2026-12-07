select
    o.symbol::text as symbol,
    o.date::date as date,
    round(
        o.close::numeric / power(10::numeric, i.price_scale),
        i.price_scale
    )::numeric as close
from {{ source('public', 'ohlcv_1d') }} o
inner join {{ source('public', 'instruments') }} i
    on i.symbol = o.symbol
inner join {{ ref('benchmarks') }} b
    on b.symbol = i.symbol
where i.kind = 'index'
