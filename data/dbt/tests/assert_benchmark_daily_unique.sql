select
    symbol,
    date
from {{ ref('benchmark_daily') }}
group by symbol, date
having count(*) > 1
