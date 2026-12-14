with source_items as (
    select
        fs.symbol,
        fs.fiscal_year,
        fs.fiscal_quarter,
        (fs.fiscal_year::integer * 4 + fs.fiscal_quarter::integer) as period_index,
        fs.statement,
        fs.item_code,
        fs.value
    from {{ source('public', 'financial_statements') }} fs
    inner join {{ vn_instruments() }} i
        on i.symbol = fs.symbol
    where fs.period_type = 'quarter'
      and fs.item_code in (
          'isa22',
          'isa3',
          'isa5',
          'isb38',
          'isi64',
          'bsa53',
          'bsa78'
      )
)

select
    symbol,
    fiscal_year,
    fiscal_quarter,
    period_index,
    statement,
    item_code,
    value
from source_items
