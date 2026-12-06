select
    symbol,
    eps_ttm,
    pe
from {{ ref('screener_snapshot') }}
where pe is not null
  and (eps_ttm is null or eps_ttm <= 0)
